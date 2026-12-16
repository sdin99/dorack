import { Hono } from "hono";
import { isDeepStrictEqual } from "node:util";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { linkedRunbooks, lockTopology, moveReferences, validParent } from "../lib/node-lifecycle.js";
import { publicPostgresTargets } from "../health/adapters/postgresql.js";
import { db } from "../db/index.js";
import { edges, nodes } from "../db/schema.js";
import { getAdapter } from "../health/registry.js";
import { env } from "../lib/env.js";
import { validateNode, ValidationError } from "../lib/validate.js";
import { withMonitored } from "../lib/monitored.js";
import { normalizeIncomingMeta, stripNulls } from "../lib/meta.js";

import { archive, archiveRoutes } from "./archive.js";

export const nodesRoutes = new Hono();
nodesRoutes.route("/archive", archiveRoutes);
const active = (id: string) => and(eq(nodes.id, id), isNull(nodes.archivedAt));

nodesRoutes.get("/", async (c) => {
  const rows = await db.select().from(nodes).where(isNull(nodes.archivedAt));
  return c.json(rows.map(withMonitored));
});

nodesRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  const [row] = await db.select().from(nodes).where(active(id));
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json(withMonitored(row));
});

// Software can only bind incoming, non-containment edges. Hold shared locks
// until the node write commits so a stale editor cannot restore a deleted
// link. All writers lock edges before nodes, in ID order.
async function lockSoftwareLinks(
  tx: Pick<typeof db, "select">, targetId: string, meta?: Record<string, unknown>,
) {
  const settings = meta?.softwareSettings as Record<string, { edgeIds?: string[] } | null> | undefined;
  const ids = new Set(Object.values(settings ?? {}).flatMap(profile => profile?.edgeIds ?? []));
  if (!ids.size) return true;
  const valid = await tx.select({ id: edges.id }).from(edges).where(and(
    inArray(edges.id, [...ids]), eq(edges.targetId, targetId), ne(edges.type, "contains"),
  )).orderBy(edges.id).for("share");
  return valid.length === ids.size;
}

nodesRoutes.post("/", async (c) => {
  // Validate before touching the database. Unvalidated input reached
  // `values(body)` directly, so a malformed request came back as a Postgres
  // error in a 500 — indistinguishable, to a client with retry logic, from
  // the server being briefly unwell.
  let input;
  try {
    input = validateNode(await c.req.json().catch(() => null));
  } catch (e) {
    if (e instanceof ValidationError) return c.json({ error: e.message }, 400);
    throw e;
  }
  // A duplicate id is the caller's problem, not the server's. A sync script
  // deciding between "create" and "update" has to tell "already exists" from
  // "something broke", and a Postgres unique-violation surfacing as a 500
  // looks exactly like the latter — so it retries, forever.
  const existing = await db.select({ id: nodes.id }).from(nodes).where(eq(nodes.id, input.id as string));
  if (existing.length > 0) {
    return c.json({ error: `node "${input.id}" already exists`, id: input.id }, 409);
  }
  // Creation goes through the same meta rules as an update. It did not, and
  // the difference was invisible: a node created with `probeSkipped: null`
  // kept the null key while the same node updated with it lost the key, and
  // both render identically.
  const created = { ...input, meta: normalizeIncomingMeta(input.meta) };
  return db.transaction(async tx => {
    if (!await lockSoftwareLinks(tx, created.id!, created.meta)) {
      return c.json({ error: "edgeIds must reference incoming non-containment edges" }, 400);
    }
    if (created.parentId) {
      const [parent] = await tx.select({ id: nodes.id }).from(nodes)
        .where(active(created.parentId)).for("key share");
      if (!parent) return c.json({ error: "parentId does not exist" }, 400);
    }
    const [row] = await tx.insert(nodes).values(created as never).onConflictDoNothing().returning();
    if (!row) return c.json({ error: "id already exists" }, 409);
    return c.json(withMonitored(row), 201);
  });
});

nodesRoutes.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  // Shape check only. The meta merge below is deliberate and stays as it is;
  // this just refuses obviously wrong input with a 400 that names the field,
  // instead of letting it reach Postgres and come back as a 500.
  let patch;
  try {
    patch = validateNode(body, { partial: true });
  } catch (e) {
    if (e instanceof ValidationError) return c.json({ error: e.message }, 400);
    throw e;
  }
  const { meta, ...rest } = patch;
  return db.transaction(async tx => {
    const newId = rest.id && rest.id !== id ? rest.id : undefined;
    if (newId) {
      await lockTopology(tx);
      const [source] = await tx.select().from(nodes).where(active(id));
      if (!source) return c.json({ error: "not found" }, 404);
      const expected = c.req.header("If-Match");
      if (expected && expected !== `"${source.uid}"`) return c.json({ error: "identity changed" }, 412);
      const [taken] = await tx.select({ id: nodes.id }).from(nodes).where(eq(nodes.id, newId));
      if (taken) return c.json({ error: "id already exists" }, 409);
      if (source.meta.discovered || publicPostgresTargets([{ id }, { id: newId }]).length) {
        return c.json({ error: "managed node id" }, 409);
      }
      if ((await linkedRunbooks(tx, new Set([id, newId]))).length) {
        return c.json({ error: "runbook reference" }, 409);
      }
    } else if (rest.parentId && meta) {
      await lockTopology(tx);
    } else if (rest.parentId) {
      await tx.execute(sql`LOCK TABLE inventory.nodes IN EXCLUSIVE MODE`);
    }
    if (rest.parentId && !await validParent(tx, id, rest.parentId)) {
      return c.json({ error: "invalid parentId or cycle" }, 400);
    }
    let metaUpdate = {};
    if (meta) {
      if (!await lockSoftwareLinks(tx, id, meta)) {
        return c.json({ error: "edgeIds must reference incoming non-containment edges" }, 400);
      }
      // Read under the same lock used by edge cleanup, including when the
      // patch only edits a sibling field such as the icon or manual values.
      const [current] = await tx.select().from(nodes).where(active(id)).for("update");
      if (!current) return c.json({ error: "not found" }, 404);
      metaUpdate = { meta: mergeNodeMeta(current.meta, meta) };
    }
    const [row] = await tx.update(nodes)
      .set({ ...rest, ...metaUpdate, updatedAt: new Date() })
      .where(active(id)).returning();
    if (!row) return c.json({ error: "not found" }, 404);
    if (newId) await moveReferences(tx, id, newId);
    return c.json(withMonitored(row));
  });
});

// Merge partial edits without trusting a stale copy of collector-owned observations.
function mergeNodeMeta(cur: Record<string, unknown>, inc: Record<string, unknown>) {
  const { observed: _ignored, manual: incManual, softwareProbes: incSwProbes, ...incRest } = inc;
  const curManual = (cur.manual ?? {}) as Record<string, unknown>;
  // Merge manual; a null value means "delete this key" (the UI sends null to
  // remove a field) — strip nulls so they don't linger in the bag.
  const mergedManual = { ...curManual, ...((incManual as Record<string, unknown>) ?? {}) };
  for (const key of Object.keys(mergedManual)) {
    if (mergedManual[key] === null) delete mergedManual[key];
  }
  // B-3: software probes partial merge — incoming { [swId]: ProbeConfig | null }
  // is merged into the current bag, with null entries removed (the UI sends
  // null to drop one software's monitoring). Same shape as manual.
  const curSwProbes = (cur.softwareProbes ?? {}) as Record<string, unknown>;
  // Patch one application's settings without replacing its siblings.
  const settings = stripNulls({
    ...(cur.softwareSettings as Record<string, unknown>),
    ...(inc.softwareSettings as Record<string, unknown>),
  });
  const mergedSwProbes = { ...curSwProbes, ...((incSwProbes as Record<string, unknown>) ?? {}) };
  const removedSwIds: string[] = [];
  for (const key of Object.keys(mergedSwProbes)) {
    if (mergedSwProbes[key] === null) {
      delete mergedSwProbes[key];
      removedSwIds.push(key);
    }
  }
  // B-3 cleanup: when meta.software changes, drop probes + observed data
  // for softwares the node no longer runs. Without this a stale software
  // probe (and its collected metrics) lingers forever after the user
  // unchecks that software in the gallery. `software` may be an array of
  // ids, a single string (tolerated), or null (all removed).
  if ("software" in incRest) {
    const raw = incRest.software;
    const activeSet = new Set<string>();
    const list: unknown[] = Array.isArray(raw) ? raw : (typeof raw === "string" ? [raw] : []);
    for (const v of list) if (typeof v === "string" && v) activeSet.add(v);
    for (const sid of Object.keys(settings)) if (!activeSet.has(sid)) delete settings[sid];
    for (const sid of Object.keys(mergedSwProbes)) {
      if (!activeSet.has(sid) && !removedSwIds.includes(sid)) {
        delete mergedSwProbes[sid];
        removedSwIds.push(sid);
      }
    }
  }
  // Removing the probe (probe: null) means "stop monitoring this node" —
  // also clear its collected data so stale health/k8s don't linger on a node
  // the collector no longer touches. BUT preserve observed.software: the
  // infra probe and the per-software probes are independent aspects, and
  // stopping infra monitoring shouldn't wipe the software readings the
  // collector is still updating. (Previously this wiped everything.)
  const removingProbe = "probe" in incRest && incRest.probe == null;
  let mergedObserved: Record<string, unknown> = (cur.observed ?? {}) as Record<string, unknown>;
  if (removingProbe) {
    const sw = mergedObserved.software;
    mergedObserved = sw ? { software: sw } : {};
  }
  // A different target should never inherit the old endpoint's history.
  for (const sid of Object.keys((incSwProbes ?? {}) as object)) {
    const before = curSwProbes[sid] as Record<string, unknown> | undefined;
    const after = mergedSwProbes[sid] as Record<string, unknown> | undefined;
    if (!before || !after) continue;
    const target = ({ intervalMs, failureThreshold, ...rest }: Record<string, unknown>) => rest;
    if (!isDeepStrictEqual(target(before), target(after))) removedSwIds.push(sid);
  }
  // If software probes were just removed, drop their per-software
  // observed bags too so the StatusLine doesn't keep showing a stale
  // reading from a software the operator just unmonitored. Also drop the
  // empty `observed.software` key if no software bag survives.
  if (removedSwIds.length > 0 && mergedObserved.software) {
    const obsSw = { ...(mergedObserved.software as Record<string, unknown>) };
    for (const sid of removedSwIds) delete obsSw[sid];
    if (Object.keys(obsSw).length === 0) {
      mergedObserved = { ...mergedObserved };
      delete mergedObserved.software;
    } else {
      mergedObserved = { ...mergedObserved, software: obsSw };
    }
  }
  const mergedMeta: Record<string, unknown> = {
    ...cur, // carries the fresh observed bag
    ...incRest, // root config keys: probe / iconKind / idAuto / statusPrimary
    manual: mergedManual,
    softwareProbes: mergedSwProbes,
    softwareSettings: Object.keys(settings).length ? settings : null,
    observed: mergedObserved, // collector-owned — never taken from the body
  };
  // softwareProbes: drop empty bag so meta stays tidy on nodes that never
  // had any software probe set.
  if (Object.keys(mergedSwProbes).length === 0) delete mergedMeta.softwareProbes;
  // A null root value means "delete this key" — lets a partial PATCH REMOVE
  // root config (clearing iconKind on a type change, removing the probe),
  // not just add/overwrite it. Shared with POST so the two doors agree.
  return stripNulls(mergedMeta);
}

// Run a probe config once, on demand, WITHOUT persisting — powers the detail
// panel's "test connection" button so the operator can verify a probe before
// saving it. Admin-only (behind requireAuth) by virtue of the /api/* guard.
nodesRoutes.post("/:id/probe/test", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json()) as Record<string, unknown>;
  if (!body || typeof body.type !== "string") {
    return c.json({ error: "probe config with a type is required" }, 400);
  }
  // Now that the type is a string, the body satisfies the ProbeConfig shape
  // (`type: string` + extra adapter-specific keys validated by the adapter).
  const config = body as { type: string; [k: string]: unknown };
  const [node] = await db.select().from(nodes).where(active(id));
  if (!node) return c.json({ error: "not found" }, 404);
  const adapter = getAdapter(config.type);
  if (!adapter) return c.json({ status: "unknown", message: `no adapter for "${config.type}"` });
  const timeoutMs = typeof config.timeoutMs === "number" ? config.timeoutMs : env.HEALTH_TIMEOUT_MS;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await adapter.probe(config, { node, signal: ac.signal, timeoutMs });
    return c.json({
      status: r.status, latencyMs: r.latencyMs, message: r.message,
      observed: config.type === "postgresql" ? r.observed : undefined,
    });
  } catch (e) {
    return c.json({ status: "err", message: e instanceof Error ? e.message : String(e) });
  } finally {
    clearTimeout(t);
  }
});

// Compatible for unreferenced nodes. Relationships require explicit review.
nodesRoutes.delete("/:id", c => archive(c, "single"));
