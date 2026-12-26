// Writes down what happened (events.ts), and keeps the minutes around it.

import { and, asc, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { edges, events, monitoringSettings, nodes, outages, usage } from "../db/schema.js";
import type { Opened } from "../notify/message.js";
import { AFTER, DEFAULT_KEEP_DAYS, eventsFrom, spansOf, type EventFacts, type Found, type Kept, type KeptSpan, type Line, type MarkIn, type Values } from "./events.js";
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
    kind: events.kind, facts: events.facts }).from(events).where(or(sql`${events.endedAt} IS NULL OR ${events.endedAt} >= ${since}`,
    failures.length ? inArray(events.outageId, failures.map(row => row.id)) : undefined));
  const uids = new Map(all.map(node => [node.id, node.uid]));
  const found = eventsFrom({ now, nodes: new Map(all.map(node => [node.uid, { name: node.name, parentUid: node.parentId ? uids.get(node.parentId) ?? null : null }])),
    marks: marks.map(row => ({ id: row.id, nodeUid: row.uid, kind: row.kind as MarkIn["kind"], from: time(row.from)!, to: time(row.to), cause: row.cause })),
    outages: failures.map(row => ({ id: row.id, nodeUid: row.nodeUid, checkKey: row.checkKey, opened: row.opened as Opened,
      to: row.closedAt ? (row.recoveredAt ?? row.closedAt).getTime() : null })) });

  const seen = new Set([...marks.map(row => row.id), ...failures.map(row => row.id)]), left = new Map(known.map(row => [row.id, row]));
  const changes: { id?: string; event: Found; also: string[]; facts: EventFacts; from: number }[] = [];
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
    changes.push({ id: old?.id, event, also, facts, from });
  }
  // What another event explains now, and what was only the beginning of one.
  const gone = [...left.values()].filter(row => row.markId || row.outageId ? seen.has(row.markId ?? "") || seen.has(row.outageId ?? "") : true).map(row => row.id);
  if (!changes.length && !gone.length) return;
  await db.transaction(async tx => {
    if (gone.length) await tx.delete(events).where(inArray(events.id, gone));
    for (const { id, event: { nodeUid, checkKey, kind, to, markId, outageId }, also, facts, from } of changes) {
      const values = { nodeUid, checkKey, kind, startedAt: new Date(from), endedAt: to === null ? null : new Date(to), markId, outageId, also, facts };
      if (id) await tx.update(events).set(values).where(eq(events.id, id));
      else await tx.insert(events).values(values).onConflictDoNothing();
    }
  });
}
// The database gives the keys back in an order of its own.
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted) : value && typeof value === "object"
  ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([key, v]) => [key, sorted(v)])) : value;

const SERVERS = 5;
const round = (value: number | null) => value === null ? null : Math.round(value * 10) / 10;
const shares = (row: { busy: number | null; memory: number | null; disk: number | null } | undefined): Values => Object.fromEntries(
  ([["cpu", row?.busy], ["mem", row?.memory], ["disk", row?.disk]] as const).filter(([, v]) => v !== null && v !== undefined).map(([key, v]) => [key, round(v!)]));

/** Copies the minutes around an event before they are thinned out. */
export async function keepMinutes(now: number) {
  const due = await db.select().from(events).where(sql`coalesce(${events.endedAt}, now()) > ${stamp(now - 25 * HOUR)} AND (
    ${events.keptUntil} IS NULL AND ${events.startedAt} < ${stamp(now - AFTER - MINUTE)}
    OR ${events.endedAt} < ${stamp(now - AFTER - MINUTE)} AND ${events.keptUntil} < date_trunc('minute', ${events.endedAt} + ${AFTER / MINUTE} * interval '1 minute'))`)
    .orderBy(asc(events.startedAt)).limit(20);
  if (!due.length) return;
  const all = await db.select({ uid: nodes.uid, id: nodes.id, name: nodes.name, parentId: nodes.parentId }).from(nodes);
  const links = await db.select({ from: edges.sourceId, to: edges.targetId }).from(edges);
  const byId = new Map(all.map(node => [node.id, node])), byUid = new Map(all.map(node => [node.uid, node]));

  for (const event of due) {
    const from = event.startedAt.getTime(), to = event.endedAt?.getTime() ?? null, node = byUid.get(event.nodeUid);
    if (!node) continue;
    const path = [node];
    for (let at = byId.get(node.parentId ?? ""); at && !path.includes(at); at = byId.get(at.parentId ?? "")) path.push(at);
    const beside = (id: string) => links.flatMap(link => link.from === id ? [link.to] : link.to === id ? [link.from] : []).flatMap(other => byId.get(other) ?? []);
    const near = [...new Set([...path, ...event.also.flatMap(uid => byUid.get(uid) ?? []), ...path.slice(0, 2).flatMap(one => beside(one.id)),
      ...all.filter(one => one.parentId === node.id)])].slice(0, 60);

    const parts = spansOf(from, to), old = event.kept;
    // What was copied when a long event began is no longer there to copy again.
    const spans: KeptSpan[] = [], first = parts.length > 1 ? old?.spans[0] : undefined;
    const rows = await db.select().from(usage).where(and(eq(usage.step, 1), inArray(usage.nodeUid, near.map(one => one.uid)),
      gte(usage.at, new Date(parts[0].from)), lt(usage.at, new Date(parts.at(-1)!.to)))).orderBy(asc(usage.at), asc(usage.gpu));
    const heard = new Set(rows.map(row => row.nodeUid)), before = new Set(old?.servers.map(one => one.uid));
    const chosen = [...near.filter(one => before.has(one.uid)), ...near.filter(one => heard.has(one.uid) && !before.has(one.uid))].slice(0, SERVERS);
    for (const part of parts) {
      if (first && part === parts[0]) spans.push(first);
      else spans.push({ from: part.from, lines: linesOf(rows.filter(row => row.at.getTime() >= part.from && row.at.getTime() < part.to), part, chosen.map(one => one.uid), path[0].uid) });
    }

    let { facts } = event, processes = old?.processes;
    if (!old) {
      // An app has no values of its own. Those of the machine under it count.
      const machine = path.find(one => heard.has(one.uid));
      if (machine) {
        const own = rows.filter(row => row.nodeUid === machine.uid && row.gpu === 0);
        const last = shares(own.findLast(row => row.at.getTime() < from && row.at.getTime() >= from - 10 * MINUTE));
        const killed = own.filter(row => Math.abs(row.at.getTime() - from) <= 10 * MINUTE).reduce((sum, row) => sum + (row.oom ?? 0), 0);
        const [usual] = await db.execute<{ busy: number; memory: number; disk: number; hours: number }>(sql`SELECT avg(busy)::real AS busy, avg(memory)::real AS memory, avg(disk)::real AS disk, count(*)::int AS hours
          FROM monitoring.usage WHERE step = 60 AND gpu = 0 AND node_uid = ${machine.uid} AND at >= ${stamp(from - 7 * 24 * HOUR)} AND at < ${stamp(from - HOUR)}`);
        facts = { ...facts, machine: { uid: machine.uid, last, ...(usual.hours >= 72 && { usual: shares(usual) }), ...(killed && { killed }) } };
      }
      const lists = chosen.length ? await db.execute<{ uid: string; at: string; list: unknown[] }>(sql`SELECT DISTINCT ON (node_uid) node_uid AS uid, at::text AS at, list FROM monitoring.processes
        WHERE ${inArray(sql`node_uid`, chosen.map(one => one.uid))} AND at >= ${stamp(from - 5 * MINUTE)} AND at <= ${stamp(from)} ORDER BY node_uid, at DESC`) : [];
      if (lists.length) processes = lists.map(({ uid, at, list }) => ({ uid, at: Date.parse(at), list }));
    }
    const kept: Kept = { servers: chosen.map(({ uid, name }) => ({ uid, name })), spans, ...(processes && { processes }) };
    await db.update(events).set({ facts, kept, keptUntil: new Date(parts.at(-1)!.to) }).where(eq(events.id, event.id));
  }
}

type UsageRow = typeof usage.$inferSelect;
const OWN = [["cpu", "busy"], ["mem", "memory"], ["disk", "disk"], ["netIn", "netIn"], ["netOut", "netOut"]] as const;
const GPU = [["gpu", "busy"], ["vram", "memory"]] as const;
function linesOf(rows: UsageRow[], { from, to }: { from: number; to: number }, uids: string[], own: string): Line[] {
  const length = Math.round((to - from) / MINUTE);
  return uids.flatMap(uid => [...new Set(rows.filter(row => row.nodeUid === uid).map(row => row.gpu))].sort((a, b) => a - b).flatMap(gpu => {
    const mine = rows.filter(row => row.nodeUid === uid && row.gpu === gpu);
    // The others are there to compare. How busy they were is enough.
    return (gpu ? uid === own ? GPU : [] : uid === own ? OWN : OWN.slice(0, 2)).flatMap(([key, column]): Line[] => {
      const v: (number | null)[] = Array(length).fill(null);
      for (const row of mine) v[Math.round((row.at.getTime() - from) / MINUTE)] = column === "netIn" || column === "netOut" ? row[column] === null ? null : Math.round(row[column]!) : round(row[column]);
      return v.some(value => value !== null) ? [{ uid, key, ...(gpu && { gpu }), v }] : [];
    });
  }));
}

/** The latest events, without the values. */
export const latestEvents = (limit: number) => db.select({ id: events.id, uid: events.nodeUid, checkKey: events.checkKey, kind: events.kind,
  from: events.startedAt, to: events.endedAt, facts: events.facts }).from(events).orderBy(desc(events.startedAt)).limit(limit);
