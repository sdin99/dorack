// Works out what may have caused each event (causes.ts), and writes it down.
//
// First when the minute it began in is saved, since that minute says the most.
// Again while the signs may still change, and a last time when it is over.
// After that it stays, whatever happens to the map or to the nodes.

import { eq, sql } from "drizzle-orm";
import { agentStatus } from "../agents/policy.js";
import { db } from "../db/index.js";
import { events, nodes } from "../db/schema.js";
import { causesOf, FULL, type Signs } from "./causes.js";
import { disksBefore } from "./disk-history.js";
import { fullestOf } from "./disks.js";
import { isJob, type EventFacts, type Values } from "./events.js";
import { mapNow, round, stamp, type LabMap, type Place } from "./keep-minutes.js";
import { MINUTE } from "./samples.js";

const HOUR = 60 * MINUTE;
// Linux may end programs a little after the first of them stopped answering.
const NEAR = 10 * MINUTE;
const SAVED = 2 * MINUTE, LOOK = 60 * MINUTE, WORK = 12 * HOUR;
type Event = typeof events.$inferSelect;

export async function recordCauses(now: number) {
  const settled = sql`greatest(${events.startedAt} + interval '11 minutes', ${events.endedAt} + interval '2 minutes')`;
  const due = await db.select().from(events).where(sql`coalesce(${events.endedAt}, now()) > ${stamp(now - 25 * HOUR)}
    AND (${events.causesAt} IS NULL AND ${events.startedAt} <= ${stamp(now - SAVED)} OR ${events.causesAt} < ${settled} AND ${stamp(now)} >= ${settled})`).orderBy(events.startedAt).limit(50);
  if (!due.length) return;
  const map = await mapNow();
  for (const event of due) {
    const { signs, facts } = await signsOf(event, map, now);
    await db.update(events).set({ causes: causesOf(signs), causesAt: new Date(now), facts }).where(eq(events.id, event.id));
  }
}

async function signsOf(event: Event, map: LabMap, now: number): Promise<{ signs: Signs; facts: EventFacts }> {
  const { kind, startedAt } = event, from = startedAt.getTime(), node = map.byUid.get(event.nodeUid)!;
  if (kind === "maintenance" || isJob(kind)) return { signs: { kind }, facts: event.facts };
  const [machine, above, together, answers] = await Promise.all([
    // The minutes are there for a day. What was seen then still counts afterwards.
    from > now - 24 * HOUR ? machineOf(event, map.pathOf(node), from) : event.facts.machine,
    aboveOf(event, node, map, from), kind === "lost" ? togetherWith(from) : 0,
    kind === "lost" && !event.endedAt && !event.facts.answers ? stillAnswers(event.nodeUid) : event.facts.answers,
  ]);
  const facts: EventFacts = { ...event.facts, ...(machine && { machine }), ...(answers && { answers }) };
  return { facts, signs: { kind, reason: facts.reason, boot: !!facts.boot, last: machine?.last, usual: machine?.usual, disk: machine?.disk, grew: machine?.grew, killed: machine?.killed, answers, above, together } };
}

const valuesOf = (row?: { busy: number | null; memory: number | null; disk: number | null }): Values => Object.fromEntries(
  ([["cpu", row?.busy], ["mem", row?.memory], ["disk", row?.disk]] as const).filter(([, v]) => v !== null && v !== undefined).map(([key, v]) => [key, round(v!)]));

/** The machine it ran on just before. An app has no values of its own. */
async function machineOf(event: Event, path: Place[], from: number): Promise<EventFacts["machine"]> {
  const rows = (await db.execute<{ uid: string; at: string; busy: number | null; memory: number | null; disk: number | null; oom: number | null }>(sql`
    SELECT node_uid AS uid, at::text AS at, busy, memory, disk, oom FROM monitoring.usage WHERE step = 1 AND gpu = 0 AND node_uid IN (${sql.join(path.map(one => sql`${one.uid}::uuid`), sql`, `)})
      AND at >= ${stamp(from - 45 * MINUTE)} AND at <= ${stamp(from + NEAR)} ORDER BY at`)).map(row => ({ ...row, at: Date.parse(row.at) }));
  const machine = path.find(one => rows.some(row => row.uid === one.uid));
  if (!machine) return event.facts.machine;
  const own = rows.filter(row => row.uid === machine.uid), last = own.findLast(row => row.at < from && row.at >= from - NEAR);
  const early = own.filter(row => row.memory !== null && row.at <= from - 35 * MINUTE).map(row => row.memory!);
  const grew = last?.memory != null && early.length ? Math.round(last.memory - early.reduce((sum, value) => sum + value, 0) / early.length) : 0;
  const killed = own.filter(row => Math.abs(row.at - from) <= NEAR).reduce((sum, row) => sum + (row.oom ?? 0), 0);
  const [usual] = await db.execute<{ busy: number; memory: number; disk: number; hours: number }>(sql`SELECT avg(busy)::real AS busy, avg(memory)::real AS memory, avg(disk)::real AS disk, count(*)::int AS hours
    FROM monitoring.usage WHERE step = 60 AND gpu = 0 AND node_uid = ${machine.uid} AND at >= ${stamp(from - 7 * 24 * HOUR)} AND at < ${stamp(from - HOUR)}`);
  const known = usual.hours >= 72, said = valuesOf(last), often = known ? valuesOf(usual) : {};
  // The disk that filled up speaks for the machine, or else the fullest one.
  const disks = [...(last?.disk != null ? [{ path: "", used: last.disk, usual: known ? usual.disk : null, total: undefined, system: true }] : []),
    ...(last ? await disksBefore(machine.uid, from) : []).map(({ path, value, total, usual }) => ({ path, used: value, usual, total: total ?? undefined, system: false }))];
  const disk = fullestOf(disks.filter(one => one.used >= FULL.disk[0] && one.usual !== null && one.used - one.usual >= FULL.disk[1])) ?? fullestOf(disks), chosen = disks.find(one => one.path === disk?.path);
  if (chosen && !chosen.system) {
    said.disk = round(chosen.used)!;
    delete often.disk;
    if (chosen.usual !== null) often.disk = round(chosen.usual)!;
  }
  return { uid: machine.uid, ...(last && { at: last.at }), last: said, ...(Object.keys(often).length && { usual: often }), ...(grew >= 1 && { grew }), ...(killed && { killed }), ...(chosen && !chosen.system && { disk: chosen.path }) };
}

/** Something it runs on or uses, where something happened just before. The closest one counts. */
async function aboveOf(event: Event, node: Place, { links, byId }: LabMap, from: number): Promise<Signs["above"]> {
  type Step = { node: Place; how: "holds" | "uses" };
  const found: Step[] = [], seen = new Set([node.id]);
  for (let row: Step[] = [{ node, how: "holds" }]; row.length && found.length < 100;) {
    row = row.flatMap(({ node, how }) => [
      ...[node.parentId, ...links.flatMap(link => link.type === "contains" && link.to === node.id ? [link.from] : link.type === "runs_on" && link.from === node.id ? [link.to] : [])].map(id => ({ id, how })),
      ...links.filter(link => link.from === node.id && ["depends", "mounts"].includes(link.type)).map(link => ({ id: link.to, how: "uses" as const })),
    ]).flatMap(({ id, how }) => {
      const node = byId.get(id ?? "");
      return node && !seen.has(node.id) && seen.add(node.id) ? [{ node, how }] : [];
    });
    found.push(...row);
  }
  if (!found.length) return;
  const rows = await db.execute<{ id: string; uid: string; kind: Event["kind"]; at: string; name: string }>(sql`SELECT id, node_uid AS uid, kind, started_at::text AS at, facts->>'name' AS name FROM monitoring.events
    WHERE node_uid IN (${sql.join(found.map(one => sql`${one.node.uid}::uuid`), sql`, `)}) AND id <> ${event.id} AND kind NOT IN ('quit', 'jobFailed', 'jobMissed')
      AND started_at <= ${stamp(from + 5 * MINUTE)} AND started_at >= ${stamp(from - WORK)} AND (ended_at IS NULL OR ended_at >= ${stamp(from - 5 * MINUTE)}) ORDER BY started_at DESC`);
  const place = new Map(found.map((one, i) => [one.node.uid, { ...one, i }]));
  const [first] = rows.map(row => ({ ...row, ...place.get(row.uid)!, before: Math.max(0, Math.round((from - Date.parse(row.at)) / MINUTE)), after: Date.parse(row.at) - from }))
    // A restart is known by when the machine was up again. Everything else has to come first.
    .filter(row => row.kind === "boot" ? row.how === "holds" : row.after <= MINUTE && row.before * MINUTE <= (row.kind === "maintenance" ? WORK : LOOK))
    .sort((a, b) => a.i - b.i);
  return first && { uid: first.uid, name: first.name, kind: first.kind, eventId: first.id, how: first.how, before: first.before };
}

async function togetherWith(from: number) {
  const [row] = await db.execute<{ count: number }>(sql`SELECT count(DISTINCT node_uid)::int AS count FROM monitoring.events
    WHERE kind = 'lost' AND started_at BETWEEN ${stamp(from - MINUTE)} AND ${stamp(from + MINUTE)}`);
  return row.count;
}

/** Only while it lasts: the check that asks the machine itself says so. */
async function stillAnswers(uid: string) {
  const [row] = await db.select({ meta: nodes.meta }).from(nodes).where(eq(nodes.uid, uid));
  return (row?.meta.observed as { health?: { message?: string } } | undefined)?.health?.message === agentStatus.stopped.message;
}
