// Finds events, and gets the values and the marks of a stretch of time.

import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { hasUsage } from "../agents/policy.js";
import { db } from "../db/index.js";
import { events, nodes } from "../db/schema.js";
import { programName } from "../notify/programs.js";
import { diskLanes } from "./disk-history.js";
import { JOB_KINDS, spansOf, type EventKind } from "./events.js";
import { choicesOf, sourceOf, stepsOf, type Conditions, type Hit } from "./history.js";
import { copyMinutes, mapNow, stamp } from "./keep-minutes.js";
import { beforeEvents } from "./processes.js";
import { liveValues } from "./runtime.js";
import { gapsBetween, MINUTE, outside } from "./samples.js";
import type { EventIn, Step } from "./ai-view.js";

const HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const COLUMN = { cpu: sql`busy`, mem: sql`memory`, disk: sql`disk` };
export type Metric = keyof typeof COLUMN;
export const isMetric = (value: string): value is Metric => Object.hasOwn(COLUMN, value);
const list = (values: string[], type: "uuid" | "text") => sql`ARRAY[${sql.join(values.map(value => sql`${value}`), sql`, `)}]::${sql.raw(type)}[]`;

/** The rows to read: thinned out ones, and minute by minute the latest hour or two that are not yet. */
function rowsBy(source: number) {
  const thinned = stamp((Math.floor(Date.now() / (source * MINUTE)) - Math.ceil(20 / source)) * source * MINUTE);
  return source === 1 ? sql`step = 1` : sql`(step = ${source} AND at < ${thinned} OR step = 1 AND at >= ${thinned})`;
}

/** One value for each step of `grain` minutes, for every server. */
export async function lanesOf(from: number, to: number, grain: number, metric: Metric) {
  const source = sourceOf(grain), column = COLUMN[metric], size = Math.ceil((to - from) / MINUTE / grain);
  const rows = await db.execute<{ uid: string; i: number; v: number }>(sql`
    SELECT node_uid AS uid, floor(extract(epoch FROM at - ${stamp(from)}) / ${grain * 60}::int)::int AS i, round((sum(${column} * step) / sum(step))::numeric)::int AS v
    FROM monitoring.usage WHERE gpu = 0 AND ${column} IS NOT NULL AND at >= ${stamp(from)} AND at < ${stamp(to)} AND ${rowsBy(source)} GROUP BY 1, 2`);
  const servers: Record<string, (number | null)[]> = {};
  for (const { uid, i, v } of rows) if (i >= 0 && i < size) (servers[uid] ??= Array(size).fill(null))[i] = v;
  // Of several disks the fullest one counts.
  if (metric === "disk") for (const { uid, i, v } of await diskLanes(from, to, grain, source, liveValues().latest)) {
    if (i >= 0 && i < size) (servers[uid] ??= Array(size).fill(null))[i] = Math.max(servers[uid][i] ?? 0, Math.round(v));
  }
  return servers;
}

/** Everything about one server, a step at a time. */
export async function stepsOfServer(uid: string, from: number, to: number, grain: number): Promise<Step[]> {
  const source = sourceOf(grain), mean = (column: string) => sql`(sum(${sql.identifier(column)} * step) / nullif(sum(step) FILTER (WHERE ${sql.identifier(column)} IS NOT NULL), 0))::real`;
  const [rows, others] = await Promise.all([
    db.execute<Step & Record<string, unknown>>(sql`SELECT floor(extract(epoch FROM at - ${stamp(from)}) / ${grain * 60}::int)::int AS i, sum(step)::int AS n, ${mean("busy")} AS cpu, max(busy_max) AS "cpuMax",
        ${mean("memory")} AS mem, max(memory_max) AS "memMax", ${mean("disk")} AS disk, ${mean("net_in")} AS "netIn", max(net_in_max) AS "netInMax", ${mean("net_out")} AS "netOut", max(net_out_max) AS "netOutMax"
      FROM monitoring.usage WHERE node_uid = ${uid} AND gpu = 0 AND at >= ${stamp(from)} AND at < ${stamp(to)} AND ${rowsBy(source)} GROUP BY 1 ORDER BY 1`),
    diskLanes(from, to, grain, source, liveValues().latest, uid)]);
  const steps = new Map(rows.map(row => [row.i, { ...row }]));
  // Of several disks the fullest one counts.
  for (const { i, v } of others) { const step = steps.get(i); if (step) step.disk = Math.max(step.disk ?? 0, v); }
  return [...steps.values()];
}

export type MarkOut = { uid: string; kind: "silent" | "maintenance" | "boot" | "failed"; from: number; to: number | null; checkKey?: string };
/** Silences, restarts and maintenance, and every check that failed meanwhile. */
export async function marksOf(from: number, to: number, uids?: string[]): Promise<MarkOut[]> {
  const mine = uids ? sql`AND node_uid = ANY(${list(uids, "uuid")})` : sql``;
  const [spans, runs, failures] = await Promise.all([
    db.execute<{ uid: string; kind: "silent" | "maintenance" | "boot"; from: string; to: string | null }>(sql`SELECT node_uid AS uid, kind, started_at::text AS "from", ended_at::text AS "to" FROM monitoring.marks
      WHERE kind <> 'run' AND started_at < ${stamp(to)} AND (ended_at IS NULL OR ended_at >= ${stamp(from)}) ${mine} ORDER BY started_at DESC LIMIT 5000`),
    db.execute<{ from: string; to: string }>(sql`SELECT started_at::text AS "from", ended_at::text AS "to" FROM monitoring.marks WHERE kind = 'run' AND ended_at >= ${stamp(from)} ORDER BY started_at`),
    db.execute<{ uid: string; key: string; from: string; to: string | null }>(sql`SELECT node_uid AS uid, check_key AS key, (created_at AT TIME ZONE 'UTC')::text AS "from", closed_at::text AS "to" FROM monitoring.alerts
      WHERE event_kind = 'opened' AND node_uid IS NOT NULL AND created_at < ${stamp(to)} AT TIME ZONE 'UTC' AND (closed_at IS NULL OR closed_at >= ${stamp(from)}) ${mine} ORDER BY created_at DESC LIMIT 5000`),
  ]);
  const now = Date.now(), away = gapsBetween(runs.map(run => ({ from: Date.parse(run.from), to: Date.parse(run.to) })), from, Math.min(to, now));
  return [
    ...spans.flatMap(({ uid, kind, from: start, to: end }): MarkOut[] => {
      const span = { from: Date.parse(start), to: end ? Date.parse(end) : now };
      if (kind !== "silent") return [{ uid, kind, from: span.from, to: end ? span.to : null }];
      // Nobody knows whether it was silent while Dorack was away.
      return outside(span, away).map(part => ({ uid, kind, from: part.from, to: !end && part.to === span.to ? null : part.to }));
    }),
    ...failures.map(({ uid, key, from, to }): MarkOut => ({ uid, kind: "failed", checkKey: key, from: Date.parse(from), to: to ? Date.parse(to) : null })),
  ];
}

// A server stands for the apps on it, which report nothing of their own.
async function placesNow() {
  const all = await db.select({ uid: nodes.uid, id: nodes.id, parentId: nodes.parentId, tags: nodes.tags, probe: sql<unknown>`${nodes.meta}->'probe'` }).from(nodes);
  const byId = new Map(all.map(node => [node.id, node])), byUid = new Map(all.map(node => [node.uid, node]));
  const serverOf = (uid: string) => {
    const seen = new Set<string>();
    for (let at = byUid.get(uid); at && !seen.has(at.id); at = byId.get(at.parentId ?? "")) {
      if (hasUsage(at.probe)) return at.uid;
      seen.add(at.id);
    }
    return uid;
  };
  const under = new Map<string, string[]>();
  for (const { uid } of all) {
    const server = serverOf(uid);
    if (server !== uid) under.set(server, [...(under.get(server) ?? []), uid]);
  }
  return { serverOf, tagsOf: (uid: string) => byUid.get(uid)?.tags ?? [], under: (uid: string) => [uid, ...(under.get(uid) ?? [])], tagged: (tags: string[]) => all.filter(node => node.tags.some(tag => tags.includes(tag))).map(node => node.uid) };
}
type Places = Awaited<ReturnType<typeof placesNow>>;

/** At one of these nodes, or one of them failed along with it. */
const about = (uids: string[]) => uids.length ? sql`(e.node_uid = ANY(${list(uids, "uuid")}) OR e.also && ${list(uids, "uuid")})` : sql`false`;
const caused = (keys: string[]) => sql`EXISTS (SELECT 1 FROM jsonb_array_elements(e.causes) c WHERE c->>'key' = ANY(${list(keys, "text")}))`;
const words = (texts: string[], means: string[] = []) => sql.join([
  ...texts.map(text => sql`(strpos(e.words, ${text.toLowerCase()}) > 0 OR EXISTS (SELECT 1 FROM inventory.nodes n WHERE n.uid = e.node_uid AND strpos(lower(n.name), ${text.toLowerCase()}) > 0))`),
  ...(means.length ? [sql`e.kind = ANY(${list(means, "text")})`, sql`e.label = ANY(${list(means, "text")})`, caused(means)] : []),
  // Something that failed says so too when it restarted.
  ...(means.includes("boot") ? [sql`e.facts->'boot' IS NOT NULL`] : []),
], sql` OR `);
function where({ server, tag, kind, cause, label, text, means }: Conditions, places: Places): SQL {
  const all = [
    server?.length && about(server.flatMap(places.under)), tag?.length && about(places.tagged(tag)),
    kind?.length && sql`e.kind = ANY(${list(kind, "text")})`, label?.length && sql`e.label = ANY(${list(label, "text")})`,
    cause?.length && caused(cause), text?.length && sql`(${words(text, means)})`,
  ].filter((one): one is SQL => !!one);
  return all.length ? sql.join(all, sql` AND `) : sql`true`;
}
const within = (from: number, to: number) => sql`(e.started_at < ${stamp(to)} AND coalesce(e.ended_at, now()) >= ${stamp(from)})`;

type Row = { id: string; uid: string; checkKey: string | null; kind: EventKind; from: Date; to: Date | null; facts: typeof events.$inferSelect["facts"]; causes: typeof events.$inferSelect["causes"]; label: typeof events.$inferSelect["label"] };
const FIELDS = { id: events.id, uid: events.nodeUid, checkKey: events.checkKey, kind: events.kind, from: events.startedAt, to: events.endedAt, facts: events.facts, causes: events.causes, label: events.label };
/** For a list: what it was, where, and the first thing that may have caused it. */
export const eventOut = ({ facts: { machine: _, answers: __, ...facts }, causes, from, to, ...event }: Row) => ({ ...event, from: from.getTime(), to: to?.getTime() ?? null, facts,
  cause: causes?.[0] ? { key: causes[0].key, sure: causes[0].sure, ...(causes[0].node && { node: causes[0].node }) } : null });

/** The latest events, whatever they are about. */
export const latestEvents = async (limit: number) => (await db.select(FIELDS).from(events).orderBy(desc(events.startedAt)).limit(limit)).map(eventOut);

export async function findEvents(from: number, to: number, conditions: Conditions, limit: number) {
  const places = await placesNow(), fits = where(conditions, places);
  const [[total], rows] = await Promise.all([
    db.execute<{ here: number; all: number; first: string | null; uids: string[] | null }>(sql`SELECT count(*) FILTER (WHERE ${within(from, to)})::int AS here, count(*)::int AS all, min(e.started_at)::text AS first,
      array_agg(DISTINCT e.node_uid) FILTER (WHERE ${within(from, to)}) AS uids FROM monitoring.events e WHERE ${fits} ${Object.keys(conditions).length ? sql`` : sql`AND ${within(from, to)}`}`),
    db.execute<{ id: string }>(sql`SELECT e.id FROM monitoring.events e WHERE ${fits} AND ${within(from, to)} ORDER BY e.started_at DESC, e.id LIMIT ${limit}`),
  ]);
  const ids = rows.map(row => row.id), found = ids.length ? await db.select(FIELDS).from(events).where(sql`${events.id} = ANY(${list(ids, "uuid")})`).orderBy(desc(events.startedAt), events.id) : [];
  return { events: found.map(eventOut), count: total.here, beyond: total.all - total.here, first: total.first ? Date.parse(total.first) : null, servers: [...new Set((total.uids ?? []).map(places.serverOf))] };
}

/** For somebody who may only know of these nodes. What it says of others has to be taken out (ai-view.ts). */
export async function eventsAbout(uids: string[], from: number, to: number, limit: number, offset: number, processes = false): Promise<EventIn[]> {
  const ids = (await db.execute<{ id: string }>(sql`SELECT e.id FROM monitoring.events e WHERE ${about(uids)} AND e.kind <> ALL (${list([...JOB_KINDS], "text")}) AND ${within(from, to)} ORDER BY e.started_at DESC, e.id LIMIT ${limit} OFFSET ${offset}`)).map(row => row.id);
  const rows = ids.length ? await db.select(FIELDS).from(events).where(sql`${events.id} = ANY(${list(ids, "uuid")})`).orderBy(desc(events.startedAt), events.id) : [];
  const found: EventIn[] = rows.map(({ from, to, ...row }) => ({ ...row, from: from.getTime(), to: to?.getTime() ?? null }));
  if (processes) {
    const visible = found.filter(row => uids.includes(row.uid));
    for (const [i, sample] of await beforeEvents(visible)) visible[i].processes = [sample];
  }
  return found;
}

/** All of them, the latest first. */
export async function idsOf(from: number, to: number, conditions: Conditions) {
  const rows = await db.execute<{ id: string }>(sql`SELECT e.id FROM monitoring.events e WHERE ${where(conditions, await placesNow())} AND ${within(from, to)} ORDER BY e.started_at DESC, e.id`);
  return rows.map(row => row.id);
}
/** The servers that were asked for by name or by tag, or null if none were. */
export async function serversWith({ server, tag }: Conditions) {
  if (!server?.length && !tag?.length) return null;
  const places = await placesNow();
  return new Set([...(server ?? []), ...(tag?.length ? places.tagged(tag) : [])]);
}

export async function choicesFor(from: number, to: number, conditions: Conditions, typed: string, means: string[] = []) {
  const places = await placesNow();
  const hits = await db.execute<Hit & Record<string, unknown>>(sql`SELECT e.node_uid AS uid, to_json(e.also) AS also, e.kind, e.label,
      coalesce((SELECT json_agg(c->>'key') FROM jsonb_array_elements(e.causes) c), '[]') AS causes, ${conditions.text?.length ? sql`(${words(conditions.text, conditions.means)})` : sql`true`} AS text, ${typed ? sql`(${words([typed], means)})` : sql`false`} AS typed
    FROM monitoring.events e WHERE ${within(from, to)}`);
  return choicesOf(hits, conditions, hit => [...new Set([hit.uid, ...hit.also].map(places.serverOf))], places.tagsOf);
}

/** The days of the reader with an event that fits, and how far back there is anything. */
export async function daysWith(from: number, to: number, conditions: Conditions, zone: string) {
  const [days, [first]] = await Promise.all([
    db.execute<{ day: string }>(sql`SELECT DISTINCT to_char(e.started_at AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS day FROM monitoring.events e
      WHERE e.started_at >= ${stamp(from)} AND e.started_at < ${stamp(to)} AND ${where(conditions, await placesNow())}`),
    db.execute<{ at: string | null }>(sql`SELECT least((SELECT min(at) FROM monitoring.usage WHERE step = 60), (SELECT min(started_at) FROM monitoring.events))::text AS at`),
  ]);
  return { days: days.map(row => row.day).sort(), oldest: first.at ? Date.parse(first.at) : null };
}

export async function eventDetail(id: string) {
  const [event] = await db.select().from(events).where(eq(events.id, id));
  if (!event) return null;
  const now = Math.floor(Date.now() / MINUTE) * MINUTE, from = event.startedAt.getTime(), to = event.endedAt?.getTime() ?? null, map = await mapNow();
  const whole = to !== null ? spansOf(from, to) : now - from <= 2 * HOUR ? [{ from: spansOf(from, null)[0].from, to: now }] : [spansOf(from, null)[0], { from: now - HOUR, to: now }];
  const parts = whole.map(part => ({ from: part.from, to: Math.min(part.to, now) })).filter(part => part.to > part.from);
  // What was copied is the truth, once it is complete. Until then the minutes themselves are.
  const complete = to !== null && event.keptUntil && event.keptUntil.getTime() >= whole.at(-1)!.to, there = from > now - 24 * HOUR || to === null && !!event.kept;
  const kept = complete || !there ? event.kept : await copyMinutes(event, parts, map);
  if (kept) {
    delete kept.processes;
    const samples = await beforeEvents(kept.servers.map(({ uid }) => ({ uid, from })));
    if (samples.size) kept.processes = [...samples.values()];
  }
  const others = await othersOf(event), node = map.byUid.get(event.nodeUid)!, { machine, reason, boot } = event.facts;
  const near = kept?.servers.map(one => one.uid) ?? [], spans = kept?.spans.map(span => ({ from: span.from, to: span.from + Math.max(1, ...span.lines.map(line => line.v.length)) * MINUTE })) ?? [];
  const alike = (when: SQL) => db.select({ id: events.id, from: events.startedAt, to: events.endedAt }).from(events)
    .where(and(eq(events.nodeUid, event.nodeUid), eq(events.kind, event.kind), sql`${events.checkKey} IS NOT DISTINCT FROM ${event.checkKey}`, when)).orderBy(desc(events.startedAt)).limit(200);
  const [marks, before, after] = await Promise.all([
    Promise.all(near.length ? spans.map(span => marksOf(span.from, span.to, near)) : []),
    alike(sql`${events.startedAt} < ${stamp(from)} AND ${events.startedAt} >= ${stamp(from - 30 * DAY)}`), alike(sql`${events.startedAt} > ${stamp(from)} AND ${events.startedAt} <= ${stamp(from + 30 * DAY)}`)]);
  const brief = (rows: typeof before) => ({ count: rows.length, events: rows.slice(0, 3).map(row => ({ id: row.id, from: row.from.getTime(), to: row.to?.getTime() ?? null })) });
  return {
    ...eventOut({ ...event, uid: event.nodeUid, from: event.startedAt, to: event.endedAt }), causes: event.causes, machine: machine ?? null,
    steps: stepsOf({ kind: event.kind, from, to, reason, boot, last: machine?.last, lastAt: machine?.at }, others),
    own: map.pathOf(node).find(one => near.includes(one.uid))?.uid ?? null, kept, marks: [...new Map(marks.flat().map(mark => [mark.uid + mark.kind + (mark.checkKey ?? "") + mark.from, mark])).values()],
    before: brief(before), after: brief(after),
  };
}

/** When each of the others failed or fell silent, and when it was back. */
export async function othersOf({ outageId, nodeUid, checkKey, startedAt, endedAt, facts, also }: typeof events.$inferSelect) {
  const failures = outageId ? await db.execute<{ uid: string; key: string; name: string | null; from: string; to: string | null }>(sql`SELECT a.node_uid AS uid, a.check_key AS key, a.detail AS name,
      (a.created_at AT TIME ZONE 'UTC')::text AS "from", a.closed_at::text AS "to" FROM monitoring.alerts a WHERE a.outage_id = ${outageId} AND a.event_kind = 'opened' ORDER BY a.created_at LIMIT 300`) : [];
  const silences = also.length ? await db.execute<{ uid: string; from: string; to: string | null }>(sql`SELECT node_uid AS uid, started_at::text AS "from", ended_at::text AS "to" FROM monitoring.marks
    WHERE kind = 'silent' AND node_uid = ANY(${list(also, "uuid")}) AND started_at <= ${endedAt ? stamp(endedAt.getTime() + 5 * MINUTE) : sql`now()`} AND (ended_at IS NULL OR ended_at >= ${stamp(startedAt.getTime() - MINUTE)}) ORDER BY started_at LIMIT 300`) : [];
  const nameOf = (uid: string) => uid === nodeUid ? facts.name : facts.others?.find(other => other.uid === uid)?.name ?? "";
  const quiet = new Set(silences.map(row => row.uid)), time = (value: string | null) => value === null ? null : Date.parse(value);
  return [
    ...silences.map(row => ({ uid: row.uid, name: nameOf(row.uid), kind: "lost" as const, from: time(row.from)!, to: time(row.to) })),
    ...failures.filter(({ uid, key }) => uid === nodeUid ? key !== "infra" && key !== checkKey : key !== "infra" || !quiet.has(uid))
      .map(({ uid, key, name, from, to }) => ({ uid, name: nameOf(uid), ...(key !== "infra" && { program: name ?? programName(key) ?? key }), kind: "failed" as const, from: time(from)!, to: time(to) })),
  ].filter(one => one.name);
}
