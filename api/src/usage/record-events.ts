// Writes down what happened (events.ts).

import { and, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { events, monitoringSettings, nodes, outages } from "../db/schema.js";
import type { Opened } from "../notify/message.js";
import { DEFAULT_KEEP_DAYS, eventsFrom, JOB_KINDS, type EventFacts, type Found, type MarkIn } from "./events.js";
import { MINUTE, type MarkCause } from "./samples.js";

const HOUR = 60 * MINUTE;
// Minutes are there for 25 hours. What is over for longer will not change.
const BACK = 26 * HOUR;
const stamp = (at: number) => sql`${new Date(at).toISOString()}::timestamptz`;
const time = (value: string | null) => value === null ? null : Date.parse(value);

export async function keepDays() {
  const [row] = await db.select({ days: monitoringSettings.keepDays }).from(monitoringSettings);
  return row?.days ?? DEFAULT_KEEP_DAYS;
}

export async function recordEvents(now: number) {
  // The first time, whatever is known already becomes an event too.
  const [any] = await db.execute(sql`SELECT 1 FROM monitoring.events LIMIT 1`);
  const days = any ? 0 : await keepDays(), since = any ? stamp(now - BACK) : days ? stamp(now - days * 24 * HOUR) : sql`'-infinity'::timestamptz`;
  const [marks, failures, all] = await Promise.all([
    db.execute<{ id: string; uid: string; kind: string; from: string; to: string | null; cause: MarkCause | null }>(sql`
      SELECT id, node_uid AS uid, kind, started_at::text AS "from", ended_at::text AS "to", cause FROM monitoring.marks m
      WHERE node_uid IS NOT NULL AND (ended_at IS NULL OR ended_at >= ${since} OR EXISTS (SELECT 1 FROM monitoring.outages o
        WHERE o.node_uid = m.node_uid AND (o.closed_at IS NULL OR o.closed_at >= ${since}) AND m.ended_at >= o.created_at - interval '1 hour'))`),
    db.select().from(outages).where(sql`${outages.closedAt} IS NULL OR ${outages.closedAt} >= ${since}`),
    db.select({ uid: nodes.uid, id: nodes.id, name: nodes.name, parentId: nodes.parentId }).from(nodes),
  ]);
  // A host may be back for days while something on it still fails.
  const known = await db.select({ id: events.id, markId: events.markId, outageId: events.outageId, startedAt: events.startedAt, endedAt: events.endedAt,
    kind: events.kind, facts: events.facts }).from(events).where(and(notInArray(events.kind, [...JOB_KINDS]), or(isNull(events.endedAt), sql`${events.endedAt} >= ${since}`,
    failures.length ? inArray(events.outageId, failures.map(row => row.id)) : undefined)));
  const uids = new Map(all.map(node => [node.id, node.uid]));
  const found = eventsFrom({ now, nodes: new Map(all.map(node => [node.uid, { name: node.name, parentUid: node.parentId ? uids.get(node.parentId) ?? null : null }])),
    marks: marks.map(row => ({ id: row.id, nodeUid: row.uid, kind: row.kind as MarkIn["kind"], from: time(row.from)!, to: time(row.to), cause: row.cause })),
    outages: failures.map(row => ({ id: row.id, nodeUid: row.nodeUid, checkKey: row.checkKey, opened: row.opened as Opened,
      to: row.closedAt ? (row.recoveredAt ?? row.closedAt).getTime() : null })) });

  const seen = new Set([...marks.map(row => row.id), ...failures.map(row => row.id)]), left = new Map(known.map(row => [row.id, row]));
  const changes: { id?: string; again: boolean; event: Found; also: string[]; facts: EventFacts; from: number }[] = [];
  for (const event of found) {
    const same = [...left.values()].filter(row => row.outageId && row.outageId === event.outageId || row.markId && row.markId === event.markId)
      .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    const [old] = same;
    if (old) left.delete(old.id);
    // A node that failed along with it may be fine again, or out of sight by now.
    const others = [...new Map([...(old?.facts.others ?? []), ...(event.facts.others ?? [])].map(other => [other.uid + "\n" + other.program, other])).values()];
    const facts = { ...old?.facts, ...event.facts, ...(others.length && { others }) }, also = [...new Set(others.map(other => other.uid))].filter(uid => uid !== event.nodeUid);
    const from = Math.min(event.from, old?.startedAt.getTime() ?? Infinity);
    if (old && old.kind === event.kind && old.outageId === event.outageId && old.markId === event.markId && old.startedAt.getTime() === from
      && (old.endedAt?.getTime() ?? null) === event.to && JSON.stringify(sorted(old.facts)) === JSON.stringify(sorted(facts))) continue;
    changes.push({ id: old?.id, again: old?.kind !== event.kind || old.facts.reason?.name !== facts.reason?.name || old.facts.boot !== facts.boot, event, also, facts, from });
  }
  // What another event explains now, and what was only the beginning of one.
  const gone = [...left.values()].filter(row => row.markId || row.outageId ? seen.has(row.markId ?? "") || seen.has(row.outageId ?? "") : true).map(row => row.id);
  if (!changes.length && !gone.length) return;
  await db.transaction(async tx => {
    if (gone.length) await tx.delete(events).where(inArray(events.id, gone));
    for (const { id, again, event: { nodeUid, checkKey, kind, to, markId, outageId }, also, facts, from } of changes) {
      const values = { nodeUid, checkKey, kind, startedAt: new Date(from), endedAt: to === null ? null : new Date(to), markId, outageId, also, facts };
      // Another kind or reason is another question. Who else failed is not.
      if (id) await tx.update(events).set({ ...values, ...(again && { causesAt: null }) }).where(eq(events.id, id));
      else await tx.insert(events).values(values).onConflictDoNothing();
    }
  });
}
// The database gives the keys back in an order of its own.
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted) : value && typeof value === "object"
  ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([key, v]) => [key, sorted(v)])) : value;
