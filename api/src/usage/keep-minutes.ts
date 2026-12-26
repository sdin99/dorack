// Keeps the minutes around an event, before they are thinned out.

import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { edges, events, nodes, usage } from "../db/schema.js";
import { minutesOfDisk } from "./disk-history.js";
import { AFTER, spansOf, type Kept, type KeptSpan, type Line } from "./events.js";
import { MINUTE, type Span } from "./samples.js";

const HOUR = 60 * MINUTE;
const SERVERS = 5;
export const stamp = (at: number) => sql`${new Date(at).toISOString()}::timestamptz`;
export const round = (value: number | null) => value === null ? null : Math.round(value * 10) / 10;
type Event = typeof events.$inferSelect;
export type Place = { uid: string; id: string; name: string; parentId: string | null };

/** The nodes, and what stands on what, as it is now. */
export async function mapNow() {
  const [all, links] = await Promise.all([
    db.select({ uid: nodes.uid, id: nodes.id, name: nodes.name, parentId: nodes.parentId }).from(nodes),
    db.select({ from: edges.sourceId, to: edges.targetId, type: edges.type }).from(edges),
  ]);
  const byId = new Map<string, Place>(all.map(node => [node.id, node])), byUid = new Map<string, Place>(all.map(node => [node.uid, node]));
  /** The node, and one after the other what holds it. */
  const pathOf = (node: Place) => {
    const path = [node];
    for (let at = byId.get(node.parentId ?? ""); at && !path.includes(at); at = byId.get(at.parentId ?? "")) path.push(at);
    return path;
  };
  return { all, links, byId, byUid, pathOf };
}
export type LabMap = Awaited<ReturnType<typeof mapNow>>;

/** Itself and what is around it, the closest first: what holds it, what failed along with it, what it is connected to. */
function nearOf({ all, links, byId, byUid, pathOf }: LabMap, event: Event, node: Place) {
  const path = pathOf(node), beside = (id: string) => links.flatMap(link => link.from === id ? [link.to] : link.to === id ? [link.from] : []).flatMap(other => byId.get(other) ?? []);
  return [...new Set([...path, ...event.also.flatMap(uid => byUid.get(uid) ?? []), ...path.slice(0, 2).flatMap(one => beside(one.id)),
    ...all.filter(one => one.parentId === node.id)])].slice(0, 60);
}

/** The minutes of some stretches of time, of an event and what is around it. */
export async function copyMinutes(event: Event, parts: Span[], map: LabMap): Promise<Kept | null> {
  const node = map.byUid.get(event.nodeUid), old = event.kept;
  if (!node) return null;
  const near = nearOf(map, event, node), from = event.startedAt.getTime();
  const rows = await db.select().from(usage).where(and(eq(usage.step, 1), inArray(usage.nodeUid, near.map(one => one.uid)),
    gte(usage.at, new Date(parts[0].from)), lt(usage.at, new Date(parts.at(-1)!.to)))).orderBy(asc(usage.at), asc(usage.gpu));
  const heard = new Set(rows.map(row => row.nodeUid)), before = new Set(old?.servers.map(one => one.uid));
  const chosen = [...near.filter(one => before.has(one.uid)), ...near.filter(one => heard.has(one.uid) && !before.has(one.uid))].slice(0, SERVERS);
  // An app has no values of its own. Those of the machine under it count.
  const own = map.pathOf(node).find(one => heard.has(one.uid) || before.has(one.uid))?.uid ?? node.uid;
  // What was copied when a long event began is no longer there to copy again.
  const first = parts.length > 1 ? old?.spans[0] : undefined;
  const spans: KeptSpan[] = parts.map(part => first && part === parts[0] ? first
    : { from: part.from, lines: linesOf(rows.filter(row => row.at.getTime() >= part.from && row.at.getTime() < part.to), part, chosen.map(one => one.uid), own) });

  // Its values named another disk than the one of the system.
  const { machine } = event.facts;
  if (machine?.disk && machine.uid === own) for (const span of spans) {
    if (first === span) continue;
    const part = parts[spans.indexOf(span)], v = await minutesOfDisk(own, machine.disk, part.from, part.to);
    if (v.some(value => value !== null)) span.lines.splice(span.lines.findLastIndex(line => line.uid === own) + 1, 0, { uid: own, key: "disk", name: machine.disk, v });
  }

  let processes = old?.processes;
  if (!processes && chosen.length) {
    const lists = await db.execute<{ uid: string; at: string; list: unknown[] }>(sql`SELECT DISTINCT ON (node_uid) node_uid AS uid, at::text AS at, list FROM monitoring.processes
      WHERE ${inArray(sql`node_uid`, chosen.map(one => one.uid))} AND at >= ${stamp(from - 5 * MINUTE)} AND at <= ${stamp(from)} ORDER BY node_uid, at DESC`);
    if (lists.length) processes = lists.map(({ uid, at, list }) => ({ uid, at: Date.parse(at), list }));
  }
  return { servers: chosen.map(({ uid, name }) => ({ uid, name })), spans, ...(processes && { processes }) };
}

/** Half an hour after it began, and once more after it ended. */
export async function keepMinutes(now: number) {
  const due = await db.select().from(events).where(sql`coalesce(${events.endedAt}, now()) > ${stamp(now - 25 * HOUR)} AND (
    ${events.keptUntil} IS NULL AND ${events.startedAt} < ${stamp(now - AFTER - MINUTE)}
    OR ${events.endedAt} < ${stamp(now - AFTER - MINUTE)} AND ${events.keptUntil} < date_trunc('minute', ${events.endedAt} + ${AFTER / MINUTE} * interval '1 minute'))`)
    .orderBy(asc(events.startedAt)).limit(20);
  if (!due.length) return;
  const map = await mapNow();
  for (const event of due) {
    const parts = spansOf(event.startedAt.getTime(), event.endedAt?.getTime() ?? null), kept = await copyMinutes(event, parts, map);
    if (kept) await db.update(events).set({ kept, keptUntil: new Date(parts.at(-1)!.to) }).where(eq(events.id, event.id));
  }
}

type UsageRow = typeof usage.$inferSelect;
const OWN = [["cpu", "busy"], ["mem", "memory"], ["disk", "disk"], ["netIn", "netIn"], ["netOut", "netOut"]] as const;
const GPU = [["gpu", "busy"], ["vram", "memory"]] as const;
function linesOf(rows: UsageRow[], { from, to }: Span, uids: string[], own: string): Line[] {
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
