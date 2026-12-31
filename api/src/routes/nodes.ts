import { endMonitoring } from "../health/incidents.js";
import { awaitRecheck } from "../health/current.js";
import { agentStatus, containerState, isAgentProbe, isContainerProbe, isReported } from "../agents/policy.js";
import { agentOf, stateOf } from "../agents/store.js";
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
import { serviceSoftwareError } from "../lib/service-software.js";
import { editVersion, matchesNode, nodeView, nodeWrite } from "../lib/node-write.js";
import { normalizeIncomingMeta, stripNulls } from "../lib/meta.js";
import { nodeFields, noteNodes } from "../lib/node-notes.js";
import { ADMIN_ONLY, sendsTokenElsewhere } from "../lib/token-checks.js";

import { archive, archiveRoutes } from "./archive.js";

export const nodesRoutes = new Hono();
nodesRoutes.route("/archive", archiveRoutes);
const active = (id: string) => and(eq(nodes.id, id), isNull(nodes.archivedAt));

nodesRoutes.get("/", async (c) => {
  const rows = await db.select().from(nodes).where(isNull(nodes.archivedAt));
  const now = Date.now();
  return c.json(rows.map(row => nodeView(row, now)));
});

nodesRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  const [row] = await db.select().from(nodes).where(active(id));
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json(nodeView(row));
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
  const body = await c.req.json().catch(() => null);
  let input;
  try {
    input = validateNode(body);
  } catch (e) {
    if (e instanceof ValidationError) return c.json({ error: e.message }, 400);
    throw e;
  }
  // Creation goes through the same meta rules as an update. It did not, and
  // the difference was invisible: a node created with `probeSkipped: null`
  // kept the null key while the same node updated with it lost the key, and
  // both render identically.
  const created = { ...input, meta: normalizeIncomingMeta(input.meta) };
  if (sendsTokenElsewhere(c.get("user").role, null, created.meta)) return c.json(ADMIN_ONLY, 403);
  return nodeWrite(c, body, input.id!, async tx => {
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
    noteNodes(c, "node.add", [row.name]);
    return c.json(nodeView(row), 201);
  });
});

// Multi-select edits affect topology, not monitoring or software membership.
// Validate the final graph before any write, including cycles formed jointly.
nodesRoutes.post("/batch", async c => {
  const body = await c.req.json().catch(() => null);
  if (!Array.isArray(body?.items) || !body.items.length) return c.json({ error: "items required" }, 400);
  const items: { id: string; uid: string; editVersion: string; patch: ReturnType<typeof validateNode> }[] = [];
  const seen = new Set<string>();
  for (const entry of body.items) {
    if (typeof entry?.id !== "string" || !entry.id || seen.has(entry.id) ||
        typeof entry.uid !== "string" || typeof entry.editVersion !== "string") {
      return c.json({ error: "unique node IDs, uid and editVersion required" }, 400);
    }
    seen.add(entry.id);
    try {
      const patch = validateNode(entry.patch, { partial: true });
      if (Object.keys(entry.patch).some(k => !["tags", "parentId", "position", "meta"].includes(k)) ||
          Object.keys(patch.meta ?? {}).some(k => !["manual", "orderIdx"].includes(k))) {
        return c.json({ error: "unsupported batch field" }, 400);
      }
      items.push({ id: entry.id, uid: entry.uid, editVersion: entry.editVersion, patch });
    } catch (e) {
      if (e instanceof ValidationError) return c.json({ error: e.message }, 400);
      throw e;
    }
  }
  const ids = [...seen];
  return nodeWrite(c, body, ids, async tx => {
    const moving = items.some(item => item.patch.parentId !== undefined);
    if (moving) await tx.execute(sql`LOCK TABLE inventory.nodes IN EXCLUSIVE MODE`);
    const rows = await tx.select().from(nodes).where(and(isNull(nodes.archivedAt), inArray(nodes.id, ids)))
      .orderBy(nodes.id).for("update");
    const current = new Map(rows.map(n => [n.id, n]));
    for (const item of items) {
      const row = current.get(item.id);
      if (!row || row.uid !== item.uid || editVersion(row) !== item.editVersion) {
        return c.json({ error: "node changed" }, 412);
      }
    }
    if (moving) {
      const all = await tx.select({ id: nodes.id, parent: nodes.parentId }).from(nodes).where(isNull(nodes.archivedAt));
      const parents = new Map(all.map(n => [n.id, n.parent]));
      for (const { id, patch } of items) if (patch.parentId !== undefined) parents.set(id, patch.parentId);
      for (const { id, patch } of items) {
        if (patch.parentId === undefined) continue;
        const path = new Set<string>();
        let cursor: string | null = id;
        while (cursor !== null) {
          if (path.has(cursor) || !parents.has(cursor)) return c.json({ error: "invalid parentId or cycle" }, 400);
          path.add(cursor);
          cursor = parents.get(cursor)!;
        }
      }
    }
    const result = [], merged = items.map(({ id, patch: { meta } }) => {
      const ended: string[] = [], { meta: before } = current.get(id)!;
      return { ended, before, meta: meta && mergeNodeMeta(before, meta, ended) };
    });
    if (merged.some(({ before, meta }) => meta && sendsTokenElsewhere(c.get("user").role, before, meta))) return c.json(ADMIN_ONLY, 403);
    for (const [i, { id, patch: { meta: _, ...rest } }] of items.entries()) {
      const { ended, meta } = merged[i];
      const [row] = await tx.update(nodes).set({
        ...rest, ...(meta && { meta }), updatedAt: new Date(),
      }).where(active(id)).returning();
      if (!row) throw new Error("batch target disappeared");
      if (ended.length) await endMonitoring(tx, row, ended);
      result.push(nodeView(row));
    }
    const fields = [...new Set(items.flatMap(item => nodeFields(item.patch)))];
    if (fields.length) noteNodes(c, "node.edit", result.map(row => row.name), fields);
    return c.json(result);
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
  return nodeWrite(c, body, rest.id ?? id, async tx => {
    const newId = rest.id && rest.id !== id ? rest.id : undefined;
    if (newId) {
      await lockTopology(tx);
      const [source] = await tx.select().from(nodes).where(active(id));
      if (!source) return c.json({ error: "not found" }, 404);
      const expected = c.req.header("If-Match");
      if (!matchesNode(expected, source)) return c.json({ error: "identity changed" }, 412);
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
    if (meta && !await lockSoftwareLinks(tx, id, meta)) {
      return c.json({ error: "edgeIds must reference incoming non-containment edges" }, 400);
    }
    // Lock after the edge locks. The version check and write share this lock.
    const [current] = await tx.select().from(nodes).where(active(id)).for("update");
    if (!current) return c.json({ error: "not found" }, 404);
    if (!matchesNode(c.req.header("If-Match"), current)) return c.json({ error: "node changed" }, 412);
    const renamed = rest.name !== undefined && rest.name !== current.name;
    const ended: string[] = [];
    const metaUpdate = meta || renamed ? { meta: mergeNodeMeta(current.meta, meta ?? {}, ended, renamed) } : {};
    const type = rest.type ?? current.type;
    const error = serviceSoftwareError(type, metaUpdate.meta ?? current.meta,
      type === current.type ? current.meta : {});
    if (error) return c.json({ error }, 400);
    if (metaUpdate.meta && sendsTokenElsewhere(c.get("user").role, current.meta, metaUpdate.meta)) return c.json(ADMIN_ONLY, 403);
    const [row] = await tx.update(nodes)
      .set({ ...rest, ...metaUpdate, updatedAt: new Date() })
      .where(active(id)).returning();
    if (!row) return c.json({ error: "not found" }, 404);
    if (ended.length) await endMonitoring(tx, row, ended);
    if (newId) await moveReferences(tx, id, newId);
    const fields = nodeFields(patch);
    if (fields.length) noteNodes(c, "node.edit", [current.name], fields);
    return c.json(nodeView(row));
  });
});

// Merge partial edits without trusting a stale copy of collector-owned observations.
export function mergeNodeMeta(cur: Record<string, unknown>, inc: Record<string, unknown>, ended: string[], renamed = false) {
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
  // Changing the target invalidates the reading. Editing scheduling or
  // freshness alone must preserve samples and failure counts.
  const target = (value: unknown) => {
    const { intervalMs, failureThreshold, freshnessMultiplier, ...rest } = (value ?? {}) as Record<string, unknown>;
    // The agent stays the same one, however long it may be silent.
    return isAgentProbe(value) ? { type: value.type, transport: value.transport } : rest;
  };
  const changed = (old: unknown, next: unknown) => {
    const p = target(next);
    if (!isDeepStrictEqual(target(old), p)) return true;
    if (renamed && p.type === "k8s" && !p.namespace) return true;
    return !p.host && !isReported(next) && ["system", "proxmox", "tcp"].includes(String(p.type)) && curManual.ip !== mergedManual.ip;
  };
  let mergedObserved: Record<string, unknown> = (cur.observed ?? {}) as Record<string, unknown>;
  if (changed(cur.probe, "probe" in incRest ? incRest.probe : cur.probe)) {
    if (cur.probe) ended.push("infra");
    const sw = mergedObserved.software;
    mergedObserved = sw ? { software: sw } : {};
  }
  for (const [sid, probe] of Object.entries(mergedSwProbes)) {
    if (changed(curSwProbes[sid], probe)) removedSwIds.push(sid);
  }
  ended.push(...removedSwIds.filter(id => curSwProbes[id]));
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
  const result = stripNulls(mergedMeta);
  return cur.maintenance && !result.maintenance ? awaitRecheck(result) : result;
}

// Run a probe config once, on demand, WITHOUT persisting — powers the detail
// panel's "test connection" button so the operator can verify a probe before
// saving it.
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
  if (sendsTokenElsewhere(c.get("user").role, node.meta, { manual: node.meta.manual, probe: config })) return c.json(ADMIN_ONLY, 403);
  if (isAgentProbe(config)) return c.json(agentStatus[stateOf(agentOf(node.uid), config)]);
  if (isContainerProbe(config)) {
    const host = agentOf(config.hostUid);
    return c.json(containerState(config.container, host?.report.docker, stateOf(host, undefined)) ?? agentStatus.waiting);
  }
  const adapter = getAdapter(config.type);
  if (!adapter) return c.json({ status: "unknown", message: `no adapter for "${config.type}"` });
  const timeoutMs = typeof config.timeoutMs === "number" ? config.timeoutMs : env.HEALTH_TIMEOUT_MS;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await adapter.probe(config, { node, signal: ac.signal, timeoutMs });
    return c.json({
      status: r.status, latencyMs: r.latencyMs, message: r.message,
      observed: ["postgresql", "mcp"].includes(config.type) ? r.observed : undefined,
    });
  } catch (e) {
    return c.json({ status: "err", message: e instanceof Error ? e.message : String(e) });
  } finally {
    clearTimeout(t);
  }
});

// Compatible for unreferenced nodes. Relationships require explicit review.
nodesRoutes.delete("/:id", c => archive(c, "single"));
