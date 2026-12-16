import { awaitRecheck } from "../health/current.js";
import { Hono } from "hono";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { edges, nodes, nodeWrites } from "../db/schema.js";
import { normalizeIncomingMeta } from "../lib/meta.js";
import { editVersion, hash, nodeWrite, type ChangeReceipt } from "../lib/node-write.js";
import { detach, lockNodes, type Tx } from "../lib/software-links.js";
import { isEdgeId, validateEdge, validateNode, ValidationError } from "../lib/validate.js";

export const topologyRoutes = new Hono();
type Sibling = { uid: string; order: number | null };
type Append = {
  kind: "append"; id: string; parentId: string | null; parentUid: string | null;
  siblings: Sibling[];
};
type EdgeValue = { type: string; meta: Record<string, unknown> };
type Link = {
  kind: "edge"; sourceId: string; targetId: string; sourceUid: string; targetUid: string;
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
  if (input && (input.id !== id || (input.parentId ?? null) !== parentId || input.meta?.softwareSettings != null)) {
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

// Both endpoints are immutable for this command. Reversing a deletion
// recreates the exact row and restores only its previous profile memberships.
async function link(tx: Tx, plan: Link, prior?: ChangeReceipt): Promise<Result | null> {
  const { sourceId, targetId, before, after, bindings } = plan;
  const undo = prior?.undoNext === true;
  const from = undo ? after : before;
  const to = undo ? before : after;
  const id = prior?.uid ?? before?.id;
  const stamp = prior?.stamp ?? before?.createdAt;
  const [row] = id ? await tx.select().from(edges).where(eq(edges.id, id)).for("update") : [];
  if (from ? !row || row.sourceId !== sourceId || row.targetId !== targetId ||
      row.createdAt.toISOString() !== stamp || row.type !== from.type || hash(row.meta) !== hash(from.meta)
    : !!row) return null;

  const locked = await lockNodes(tx, [sourceId, targetId], id);
  const source = locked.find(n => n.id === sourceId);
  const target = locked.find(n => n.id === targetId);
  if (!source || !target || source.uid !== plan.sourceUid || target.uid !== plan.targetUid ||
      source.archivedAt || target.archivedAt || locked.length !== 2) return null;

  const profiles = (target.meta.softwareSettings ?? {}) as Profiles;
  const memberships = (node: typeof target) => Object.fromEntries(
    Object.entries((node.meta.softwareSettings ?? {}) as Profiles)
      .filter(([, p]) => id && Array.isArray(p?.edgeIds) && p.edgeIds.includes(id))
      .map(([name, p]) => [name, p!.edgeIds]));
  if (Object.keys(memberships(source)).length) return null;
  const wasBound = from && from.type !== "contains";
  const willBind = to && to.type !== "contains";
  if (hash(memberships(target)) !== hash(wasBound ? bindings : {})) return null;
  if (willBind && !wasBound) {
    for (const [name, ids] of Object.entries(bindings)) {
      const profile = Object.hasOwn(profiles, name) && profiles[name];
      if (!profile || hash(profile.edgeIds ?? null) !== hash(ids.filter(v => v !== id))) return null;
    }
  }
  if (to) {
    const [duplicate] = await tx.select({ id: edges.id }).from(edges).where(and(
      eq(edges.sourceId, sourceId), eq(edges.targetId, targetId), eq(edges.type, to.type),
      id ? ne(edges.id, id) : undefined,
    )).limit(1);
    if (duplicate) return null;
  }

  if (!to) {
    await tx.delete(edges).where(eq(edges.id, row.id));
  } else if (row) {
    await tx.update(edges).set({ type: to.type, meta: to.meta }).where(eq(edges.id, row.id));
  } else {
    const [inserted] = await tx.insert(edges).values({
      sourceId, targetId, type: to.type, meta: to.meta,
      ...(prior && { id: prior.uid, createdAt: new Date(prior.stamp!) }),
    }).returning();
    if (!prior) return { uid: inserted.id, stamp: inserted.createdAt.toISOString() };
  }
  if (wasBound && !willBind) await detach(tx, locked, new Set([id!]));
  if (!wasBound && willBind && Object.keys(bindings).length) {
    for (const [name, ids] of Object.entries(bindings)) profiles[name]!.edgeIds = ids;
    await tx.update(nodes).set({ meta: target.meta, updatedAt: new Date() }).where(eq(nodes.uid, target.uid));
  }
  return { uid: id!, stamp };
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
    const auth = c.get("auth");
    const proof = hash([auth?.kind, auth?.user?.id ?? auth?.keyName, plan]);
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
      return c.json({ ok: true, change: { ...action, proof, undoNext: !prior?.undoNext } });
    });
  } catch (e) {
    if (e instanceof ValidationError) return c.json({ error: e.message }, 400);
    throw e;
  }
});
