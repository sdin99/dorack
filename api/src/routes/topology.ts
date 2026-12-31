import { awaitRecheck } from "../health/current.js";
import { Hono } from "hono";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { edges, nodes, nodeWrites } from "../db/schema.js";
import { normalizeIncomingMeta } from "../lib/meta.js";
import { noteEdge, noteNodes } from "../lib/node-notes.js";
import { editVersion, hash, nodeWrite, type ChangeReceipt } from "../lib/node-write.js";
import { lockNodes, type Tx } from "../lib/software-links.js";
import { ADMIN_ONLY, sendsTokenElsewhere } from "../lib/token-checks.js";
import { isEdgeId, validateEdge, validateNode, ValidationError } from "../lib/validate.js";

export const topologyRoutes = new Hono();
type Sibling = { uid: string; order: number | null };
type Append = {
  kind: "append"; id: string; parentId: string | null; parentUid: string | null;
  siblings: Sibling[];
};
type EdgeValue = { type: string; meta: Record<string, unknown> };
type Endpoints = { sourceId: string; targetId: string; sourceUid: string; targetUid: string };
// A new membership remembers the original list, a profile with no list (null),
// or no profile at all (false). Undo can then restore the exact field shape.
type Snapshot = string[] | null | false;
type Link = Endpoints & {
  kind: "edge";
  next?: Endpoints & { software: Record<string, Snapshot> };
  before: (EdgeValue & { id: string; createdAt: string }) | null;
  after: EdgeValue | null;
  bindings: Record<string, string[]>;
};
type Plan = Append | Link;
type Result = Pick<ChangeReceipt, "uid" | "version" | "stamp">;
const uuid = (v: unknown): v is string => typeof v === "string" && isEdgeId(v);
const invalid = (message: string): never => { throw new ValidationError(message); };

function validatePlan(plan: Plan) {
  if (plan?.kind === "append") {
    if (typeof plan.id !== "string" || !plan.id || !Array.isArray(plan.siblings) ||
        (plan.parentId === null ? plan.parentUid !== null : !uuid(plan.parentUid) || typeof plan.parentId !== "string") ||
        plan.siblings.some(s => !uuid(s?.uid) || (s.order !== null && !Number.isFinite(s.order))) ||
        new Set(plan.siblings.map(s => s.uid)).size !== plan.siblings.length) invalid("invalid sibling order");
    return;
  }
  if (plan?.kind !== "edge" || !uuid(plan.sourceUid) || !uuid(plan.targetUid) ||
      (!plan.before && !plan.after) || !plan.bindings || typeof plan.bindings !== "object" ||
      Array.isArray(plan.bindings)) invalid("invalid edge plan");
  if (plan.before !== null && (!uuid(plan.before?.id) || typeof plan.before.createdAt !== "string")) {
    invalid("invalid original edge");
  }
  for (const value of [plan.before, plan.after]) {
    if (value === null) continue;
    const checked = validateEdge({ ...value, sourceId: plan.sourceId, targetId: plan.targetId });
    if (!checked.type || !checked.meta || checked.type !== value.type ||
        checked.sourceId !== plan.sourceId || checked.targetId !== plan.targetId) invalid("invalid edge");
  }
  if (plan.next !== undefined) {
    const n = plan.next;
    if (!n || !uuid(n.sourceUid) || !uuid(n.targetUid) || !plan.after || plan.after.type === "contains" ||
        plan.before?.type === "contains" || !n.software || typeof n.software !== "object" ||
        Array.isArray(n.software)) invalid("invalid connection change");
    const checked = validateEdge({ sourceId: n.sourceId, targetId: n.targetId });
    if (checked.sourceId !== n.sourceId || checked.targetId !== n.targetId ||
        (!plan.before && (plan.sourceId !== n.sourceId || plan.targetId !== n.targetId))) invalid("invalid endpoints");
    for (const ids of Object.values(n.software)) {
      if (ids !== false && ids !== null && (!Array.isArray(ids) || !ids.every(uuid))) invalid("invalid software selection");
    }
  }
  for (const name of [...Object.keys(plan.bindings), ...Object.keys(plan.next?.software ?? {})]) {
    if (!name || Object.hasOwn(Object.prototype, name) || name === "prototype") invalid("invalid software id");
  }
  if (plan.before?.type === "contains" && Object.keys(plan.bindings).length) invalid("invalid containment binding");
  if (Object.values(plan.bindings).some(ids => !Array.isArray(ids) || !ids.every(uuid) ||
      !plan.before || !ids.includes(plan.before.id))) invalid("invalid software bindings");
}

// The original visible sibling order comes from the browser (locale-aware).
// Check membership and old order under the same lock as insert/archive/restore.
// Only orderIdx is changed on siblings. Unrelated edits survive both directions.
async function append(tx: Tx, plan: Append, payload: unknown, prior?: ChangeReceipt): Promise<Result | null> {
  const { id, parentId, siblings } = plan;
  const undo = prior?.undoNext === true;
  const input = prior ? undefined : validateNode(payload);
  // Duplicating a node may carry custom definitions, never links or targets.
  // Only a new MCP server may bring its address, which nothing checks yet.
  const definitions = input?.meta?.softwareSettings;
  if (input && (input.id !== id || (input.parentId ?? null) !== parentId ||
      definitions != null && Object.values(definitions).some(p => !p?.custom ||
        Object.keys(p).some(key => key !== "custom" && !(key === "endpoint" && p.custom.mcp))))) {
    invalid("node does not match append plan");
  }
  await tx.execute(sql`LOCK TABLE inventory.edges, inventory.nodes IN EXCLUSIVE MODE`);
  if (parentId !== null) {
    const [parent] = await tx.select({ uid: nodes.uid }).from(nodes)
      .where(and(eq(nodes.id, parentId), isNull(nodes.archivedAt)));
    if (!parent || parent.uid !== plan.parentUid) return null;
  }
  const [current] = await tx.select().from(nodes).where(eq(nodes.id, id));
  if (prior) {
    if (!current || current.uid !== prior.uid || editVersion(current) !== prior.version) return null;
    if (undo) {
      if (current.archivedAt || current.parentId !== parentId) return null;
      const [child] = await tx.select({ id: nodes.id }).from(nodes).where(eq(nodes.parentId, id)).limit(1);
      const [link] = await tx.select({ id: edges.id }).from(edges)
        .where(or(eq(edges.sourceId, id), eq(edges.targetId, id))).limit(1);
      if (child || link) return null;
    } else if (!current.archivedAt || current.archivedAt.toISOString() !== prior.stamp) return null;
  } else if (current) return null;

  const rows = await tx.select({ uid: nodes.uid, meta: nodes.meta }).from(nodes).where(and(
    isNull(nodes.archivedAt), ne(nodes.id, id), parentId === null ? isNull(nodes.parentId) : eq(nodes.parentId, parentId),
  ));
  const byUid = new Map(rows.map(r => [r.uid, r.meta]));
  const reflow = siblings.some(s => s.order === null);
  const normalized = (i: number) => (i + 1) * 1000;
  if (rows.length !== siblings.length || siblings.some(({ uid, order }, i) =>
    !byUid.has(uid) || (byUid.get(uid)!.orderIdx ?? null) !== (undo && reflow ? normalized(i) : order))) return null;

  // From here on any failure throws and rolls back the entire command.
  if (reflow) {
    for (const [i, sibling] of siblings.entries()) {
      const meta = { ...byUid.get(sibling.uid)! };
      const order = undo ? sibling.order : normalized(i);
      if (order === null) delete meta.orderIdx;
      else meta.orderIdx = order;
      await tx.update(nodes).set({ meta, updatedAt: new Date() }).where(eq(nodes.uid, sibling.uid));
    }
  }
  const now = new Date();
  if (prior) {
    const [row] = await tx.update(nodes).set({
      archivedAt: undo ? now : null, parentId: undo ? null : parentId, updatedAt: now,
      ...(!undo && { status: "unknown" as const, meta: awaitRecheck(current!.meta) }),
    }).where(eq(nodes.uid, prior.uid)).returning();
    return { uid: row.uid, version: editVersion(row), stamp: row.archivedAt?.toISOString() };
  }
  const meta = normalizeIncomingMeta(input!.meta);
  delete meta.orderIdx;
  if (siblings.length) meta.orderIdx = reflow ? normalized(siblings.length)
    : siblings.reduce((max, s) => Math.max(max, s.order!), 0) + 1000;
  const [row] = await tx.insert(nodes).values({
    ...input, id, name: input!.name!, type: input!.type!, parentId, meta,
  }).returning();
  return { uid: row.uid, version: editVersion(row) };
}

type Profiles = Record<string, { edgeIds?: string[] } | null>;
type Endpoint = Awaited<ReturnType<typeof lockNodes>>[number];
const profiles = (node: Endpoint) => (node.meta.softwareSettings ?? {}) as Profiles;

function memberships(node: Endpoint, id: string) {
  return Object.fromEntries(Object.entries(profiles(node))
    .filter(([, p]) => Array.isArray(p?.edgeIds) && p.edgeIds.includes(id))
    .map(([name, p]) => [name, p!.edgeIds!]));
}

// Keep all checks before the first write. A conflict response commits the
// transaction, so returning null after a partial write would lose data.
async function link(tx: Tx, plan: Link, prior?: ChangeReceipt): Promise<Result | null> {
  const { before, after, bindings, next } = plan;
  const undo = prior?.undoNext === true;
  const from = undo ? after : before;
  const to = undo ? before : after;
  const current = undo && next ? next : plan;
  const dest = !undo && next ? next : plan;
  const id = prior?.uid ?? before?.id;
  const stamp = prior?.stamp ?? before?.createdAt;
  const [row] = id ? await tx.select().from(edges).where(eq(edges.id, id)).for("update") : [];
  if (from ? !row || row.sourceId !== current.sourceId || row.targetId !== current.targetId ||
      row.createdAt.toISOString() !== stamp || row.type !== from.type || hash(row.meta) !== hash(from.meta)
    : !!row) return null;

  const endpoints = [plan, ...(next ? [next] : [])];
  const ids = new Set(endpoints.flatMap(p => [p.sourceId, p.targetId]));
  const locked = await lockNodes(tx, [...ids], id);
  const byId = new Map(locked.map(n => [n.id, n]));
  if (locked.length !== ids.size || locked.some(n => n.archivedAt) ||
      endpoints.some(p => byId.get(p.sourceId)?.uid !== p.sourceUid || byId.get(p.targetId)?.uid !== p.targetUid)) {
    return null;
  }

  // Compute only the touched lists. Never copy other profile fields out of
  // the command, and never accept a client-provided replacement edge ID.
  const target = byId.get(plan.targetId)!;
  const future = byId.get(next?.targetId ?? plan.targetId)!;
  const selected = next ? next.software : after && after.type !== "contains" ? bindings : {};
  const deltas = new Map<Endpoint, Map<string, Snapshot>>();
  const entries = (node: Endpoint) => {
    if (!deltas.has(node)) deltas.set(node, new Map());
    return deltas.get(node)!;
  };
  for (const [name, list] of Object.entries(bindings)) entries(target).set(name, list);
  for (const [name, list] of Object.entries(selected)) {
    const retained = future === target && Object.hasOwn(bindings, name);
    if (retained && hash(list) !== hash(bindings[name])) return null;
    if (!retained) {
      const installed = future.meta.software;
      if (!(Array.isArray(installed) ? installed.includes(name) : installed === name) ||
          (id && Array.isArray(list) && list.includes(id))) return null;
    }
    entries(future).set(name, list);
  }

  const includes = (node: Endpoint, name: string) => node === future && Object.hasOwn(selected, name);
  const result = (node: Endpoint, name: string, base: Snapshot, edgeId: string) => {
    const list = Array.isArray(base) ? base : [];
    if (!includes(node, name)) return list.filter(v => v !== edgeId);
    return list.includes(edgeId) ? list : [...list, edgeId];
  };
  for (const node of locked) {
    const expected: Record<string, Snapshot> = {};
    for (const [name, base] of deltas.get(node) ?? []) {
      const profile = profiles(node)[name];
      if (profile != null && (typeof profile !== "object" || Array.isArray(profile))) return null;
      const actual = profile ? profile.edgeIds ?? null : false;
      const wanted = undo ? result(node, name, base, id!) : base;
      if (hash(actual) !== hash(wanted)) return null;
      if (id && Array.isArray(wanted) && wanted.includes(id)) expected[name] = wanted;
    }
    if (id && hash(memberships(node, id)) !== hash(expected)) return null;
  }
  if (to) {
    const [duplicate] = await tx.select({ id: edges.id }).from(edges).where(and(
      eq(edges.sourceId, dest.sourceId), eq(edges.targetId, dest.targetId), eq(edges.type, to.type),
      id ? ne(edges.id, id) : undefined,
    )).limit(1);
    if (duplicate) return null;
  }

  let saved = row;
  if (!to) {
    await tx.delete(edges).where(eq(edges.id, row.id));
  } else {
    const fields = { sourceId: dest.sourceId, targetId: dest.targetId, type: to.type, meta: to.meta };
    if (row) await tx.update(edges).set(fields).where(eq(edges.id, row.id));
    else [saved] = await tx.insert(edges).values({
      ...fields, ...(prior && { id: prior.uid, createdAt: new Date(prior.stamp!) }),
    }).returning();
  }
  for (const [node, changes] of deltas) {
    const settings = { ...profiles(node) };
    for (const [name, base] of changes) {
      const list = undo ? base : result(node, name, base, saved.id);
      const profile = { ...settings[name] };
      if (Array.isArray(list)) profile.edgeIds = list;
      else delete profile.edgeIds;
      if (list === false && !Object.keys(profile).length) delete settings[name];
      else settings[name] = profile;
    }
    if (hash(settings) !== hash(profiles(node))) {
      // Match node PATCH normalization. An empty bag would change editVersion
      // after undo and invalidate an earlier history entry.
      const meta = { ...node.meta };
      if (Object.keys(settings).length) meta.softwareSettings = settings;
      else delete meta.softwareSettings;
      await tx.update(nodes).set({ meta, updatedAt: new Date() })
        .where(eq(nodes.uid, node.uid));
    }
  }
  return { uid: saved.id, stamp: saved.createdAt.toISOString() };
}

// Keep the before/after plan in tab memory. A one-use receipt proves which
// plan was accepted and which direction is legal; its UUID comes from the
// request key. A lost reply is retried with that same key, not a new command.
topologyRoutes.post("/changes", async c => {
  const body = await c.req.json().catch(() => null);
  const key = c.req.header("Idempotency-Key");
  if (!uuid(key) || !body || (body.prior !== undefined && (!uuid(body.prior) || body.prior === key))) {
    return c.json({ error: "invalid command key" }, 400);
  }
  try {
    const plan: Plan = body.plan;
    validatePlan(plan);
    if (sendsTokenElsewhere(c.get("user").role, null, body.node?.meta)) return c.json(ADMIN_ONLY, 403);
    const auth = c.get("auth");
    const proof = hash([auth?.kind, auth?.user?.id, plan]);
    return await nodeWrite(c, body, undefined, async tx => {
      let prior: ChangeReceipt | undefined;
      if (body.prior) {
        const [receipt] = await tx.select().from(nodeWrites).where(and(
          eq(nodeWrites.key, body.prior), sql`${nodeWrites.createdAt} >= now() - interval '24 hours'`,
        )).for("update");
        const result = receipt && JSON.parse(receipt.result);
        if (!result || result.consumed || result.change?.proof !== proof) {
          return c.json({ error: "invalid or expired history" }, 409);
        }
        prior = result.change;
      }
      const action = plan.kind === "append" ? await append(tx, plan, body.node, prior) : await link(tx, plan, prior);
      if (!action) return c.json({ error: "topology changed" }, 409);
      if (prior) {
        await tx.update(nodeWrites).set({ result: JSON.stringify({ consumed: true }) })
          .where(eq(nodeWrites.key, body.prior));
      }
      const undone = prior?.undoNext === true;
      if (plan.kind === "append") {
        const [node] = await tx.select({ name: nodes.name }).from(nodes).where(eq(nodes.uid, action.uid));
        noteNodes(c, undone ? "node.archive" : prior ? "node.restore" : "node.add", [node.name]);
      } else {
        const [from, to] = undone ? [plan.after, plan.before] : [plan.before, plan.after];
        await noteEdge(c, tx, !from ? "node.link" : !to ? "node.link-remove" : "node.link-edit", !undone && plan.next || plan);
      }
      return c.json({ ok: true, change: { ...action, proof, undoNext: !prior?.undoNext } });
    });
  } catch (e) {
    if (e instanceof ValidationError) return c.json({ error: e.message }, 400);
    throw e;
  }
});
