import { emitEvent } from "../events.js";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Context } from "hono";
import { db } from "../db/index.js";
import { nodes, nodeWrites } from "../db/schema.js";
import { currentHealth } from "../health/current.js";
import { env } from "./env.js";
import { withMonitored } from "./monitored.js";
import type { Tx } from "./software-links.js";

type Row = typeof nodes.$inferSelect;
export function hash(value: unknown) {
  const json = JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  return createHash("sha256").update(json).digest("hex");
}

// A probe can write several times between edits. Ignore its samples and clock.
// PATCH normalizes an absent manual bag to {}, including on the inverse edit.
export function editVersion(row: Row) {
  const { id, uid, type, name, tags, parentId, position } = row;
  const { observed: _samples, manual, ...meta } = row.meta;
  return hash({ id, uid, type, name, tags, parentId, position, meta, manual: manual ?? {} });
}

export const collectorPolicy = {
  enabled: env.HEALTH_ENABLED, intervalMs: env.HEALTH_INTERVAL_MS,
  freshnessMultiplier: env.HEALTH_FRESHNESS_MULTIPLIER,
};

export function nodeView(row: Row, now = Date.now()) {
  return { ...withMonitored(row), currentHealth: currentHealth(row.meta, collectorPolicy, now), editVersion: editVersion(row) };
}

export function matchesNode(expected: string | undefined, row: Row) {
  return !expected || expected === `"${row.uid}"` || expected === `"${row.uid}:${editVersion(row)}"`;
}

// A topology receipt binds the inverse held by the tab to one committed
// command. Never write the original edge metadata or software profiles here.
export type ChangeReceipt = {
  proof: string;
  uid: string;
  undoNext: boolean;
  version?: string;
  stamp?: string;
};
type Outcome = { nodes?: string; archivedAt?: string; editVersion?: string; change?: ChangeReceipt; consumed?: boolean };
type Target = string | string[];

// Store only a digest of the response's editable state. On replay re-read the
// rows, never return a later edit as the result of the earlier request.
async function replay(c: Context, tx: Tx, target: Target | undefined, result: Outcome) {
  if (result.consumed) return c.json({ error: "command already reversed" }, 409);
  if (target === undefined) return c.json({ ok: true, ...result });
  const ids = Array.isArray(target) ? target : [target];
  const rows = await tx.select().from(nodes).where(and(isNull(nodes.archivedAt), inArray(nodes.id, ids)));
  const byId = new Map(rows.map(row => [row.id, nodeView(row)]));
  const ordered = ids.map(id => byId.get(id));
  if (hash(ordered.map(row => row?.editVersion)) !== result.nodes) {
    return c.json({ error: "result changed" }, 409);
  }
  if (Array.isArray(target)) return c.json(ordered);
  return c.json(ordered[0], c.req.method === "POST" ? 201 : 200);
}

export async function nodeWrite(c: Context, body: unknown, target: Target | undefined,
  execute: (tx: Tx) => Promise<Response>) {
  const key = c.req.header("Idempotency-Key");
  const notify = (response: Response) => {
    if (response.ok) emitEvent({ type: "inventory.changed" });
    return response;
  };
  if (key === undefined) return notify(await db.transaction(execute));
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)) {
    return c.json({ error: "expected UUID Idempotency-Key" }, 400);
  }
  const auth = c.get("auth");
  const fingerprint = hash([auth?.kind, auth?.user?.id ?? auth?.keyName,
    c.req.method, c.req.path, c.req.header("If-Match"), body]);
  let written = false;
  const response = await db.transaction(async tx => {
    // Serialize just this key across workers. Both the receipt and write roll
    // back on failure, including a lost connection before COMMIT.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key.toLowerCase()}, 0))`);
    const [prior] = await tx.select().from(nodeWrites).where(eq(nodeWrites.key, key));
    if (prior) {
      if (prior.fingerprint !== fingerprint) return c.json({ error: "key reused for another write" }, 409);
      return replay(c, tx, target, JSON.parse(prior.result));
    }
    const response = await execute(tx);
    if (!response.ok) return response;
    const value = await response.clone().json() as Outcome | Outcome[];
    const outcome: Outcome = target === undefined && !Array.isArray(value)
      ? { archivedAt: value.archivedAt, editVersion: value.editVersion, change: value.change }
      : { nodes: hash((Array.isArray(value) ? value : [value]).map(row => row.editVersion)) };
    await tx.insert(nodeWrites).values({ key, fingerprint, result: JSON.stringify(outcome) });
    await tx.delete(nodeWrites).where(lt(nodeWrites.createdAt, sql`now() - interval '24 hours'`));
    written = true;
    return response;
  });
  return written ? notify(response) : response;
}
