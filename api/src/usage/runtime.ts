// Keeps a history of what the gauges show, and of what happened meanwhile.
//
// Readings come from the agents and from node_exporter. They are gathered in
// memory and written once a minute. In-process only, like agents/store.ts: it
// assumes a single api replica.

import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { hasUsage } from "../agents/policy.js";
import type { ProcessFacts } from "../agents/report.js";
import { db } from "../db/index.js";
import { marks, nodes } from "../db/schema.js";
import { env } from "../lib/env.js";
import { saveDisks, tidyDisks } from "./disk-history.js";
import { DiskTimes } from "./disks.js";
import { keepMinutes } from "./keep-minutes.js";
import { recordCauses } from "./record-causes.js";
import { keepDays, recordEvents } from "./record-events.js";
import { bootAfter, KEEP, KEEP_PROCESSES_DAYS, MINUTE, Minutes, RUN_GAP, type MarkCause, type MarkKind, type Row, type Sample } from "./samples.js";

const EVERY_MS = 5_000;
const FOLLOW_MS = 15_000;
const TIDY_MS = 10 * MINUTE;
const minutes = new Minutes();
const disks = new DiskTimes();
let timer: NodeJS.Timeout | null = null;
let busy = false;
let run: { id: string; startedAt: number; endedAt: number } | null = null;
let followedAt = 0;
let tidiedAt = 0;

// When each node was last heard, to know a restart from a clock that was set.
const heard = new Map<string, number>();
// What each node said last. The page that shows them all reads it from here.
const latest = new Map<string, { at: number; sample: Sample }>();
type Silence = { id: string; since: number; cause?: MarkCause };
// Silences that are in the database and not over.
const silences = new Map<string, Silence>();
type Mark = { nodeUid: string; kind: MarkKind; startedAt: Date; endedAt: Date | null; cause?: MarkCause };
let boots: Mark[] = [];
// What the next beat has to write: silent since then, or heard again then.
const news = new Map<string, { since: number; cause?: MarkCause } | { until: number }>();
type Busiest = NonNullable<ProcessFacts["top"]>;
let lists: { node_uid: string; at: string; list: Busiest }[] = [];

/** A node answered and said this. */
export function record(nodeUid: string, sample: Sample, at = Date.now()) {
  if (!timer) return;
  const boot = bootAfter(sample.uptimeSeconds, at, heard.get(nodeUid));
  if (boot) boots.push({ nodeUid, kind: "boot", startedAt: new Date(boot), endedAt: new Date(boot) });
  heard.set(nodeUid, at);
  latest.set(nodeUid, { at, sample });
  heardAgain(nodeUid, at);
  minutes.add(nodeUid, sample, at);
  if (sample.disks) disks.add(nodeUid, sample.disks, at);
}

/** What every machine said last, and which of them say nothing. */
export function liveValues(now = Date.now()) {
  // One that was archived or watched in another way leaves its last word here.
  for (const [uid, { at }] of latest) if (now - at > 10 * MINUTE) latest.delete(uid);
  return { latest, silences: silences as ReadonlyMap<string, Silence> };
}

/** What used a machine the most, once a minute. */
export function recordProcesses(nodeUid: string, list: Busiest, at: number) {
  if (timer) lists.push({ node_uid: nodeUid, at: new Date(at).toISOString(), list });
}

/** A node that should answer does not. It may have said why. */
export function silent(nodeUid: string, cause?: MarkCause) {
  if (!timer || !run || silences.has(nodeUid) || news.has(nodeUid)) return;
  // While Dorack was away it could not have heard anybody.
  news.set(nodeUid, { since: Math.max(heard.get(nodeUid) ?? 0, run.startedAt), cause });
}

/** Nobody expects it to answer any more, or it did. */
export function heardAgain(nodeUid: string, at = Date.now()) {
  if (silences.has(nodeUid)) news.set(nodeUid, { until: at });
  else news.delete(nodeUid);
}

/** `then` runs after each round, when the old rows are thinned out. */
export async function startUsage(then: (now: number) => Promise<void> = async () => {}) {
  if (timer || !env.HEALTH_ENABLED) return;
  const known = await db.execute<{ node_uid: string; at: string }>(sql`
    SELECT node_uid, max(at)::text AS at FROM (
      SELECT node_uid, at FROM monitoring.usage WHERE gpu = 0
      -- A restart that is known already must not be found a second time.
      UNION ALL SELECT node_uid, started_at + interval '2 minutes' FROM monitoring.marks WHERE kind = 'boot'
    ) seen GROUP BY node_uid`);
  for (const row of known) heard.set(row.node_uid, Date.parse(row.at));
  for (const row of await db.select().from(marks).where(and(eq(marks.kind, "silent"), isNull(marks.endedAt)))) {
    silences.set(row.nodeUid!, { id: row.id, since: row.startedAt.getTime(), cause: row.cause ?? undefined });
  }
  await extendRun(Date.now());
  timer = setInterval(() => void beat(then), EVERY_MS);
}

export async function stopUsage() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  await Promise.all([saveRows(minutes.take()), saveDiskRows(), saveProcesses(), saveMarks(), extendRun(Date.now())])
    .catch(() => console.warn("[usage] the last minute was not saved"));
}

async function beat(then: (now: number) => Promise<void>) {
  if (busy) return;
  busy = true;
  try {
    const now = Date.now();
    await saveRows(minutes.take(now));
    await saveDiskRows(now);
    await saveProcesses();
    await saveMarks();
    if (now - followedAt >= FOLLOW_MS) {
      await extendRun(now);
      await followNodes(now);
      await recordEvents(now);
      await recordCauses(now);
      await keepMinutes(now);
      followedAt = now;
    }
    if (now - tidiedAt >= TIDY_MS) {
      await tidy(!tidiedAt);
      tidiedAt = now;
    }
    await then(now);
  } catch (e) {
    console.error("[usage] not saved:", e instanceof Error ? e.message : e);
  } finally {
    busy = false;
  }
}

async function saveRows(rows: Row[]) {
  if (!rows.length) return;
  try {
    // A node may have been deleted for good since it reported.
    await db.execute(sql`INSERT INTO monitoring.usage
      SELECT r.* FROM jsonb_populate_recordset(NULL::monitoring.usage, ${JSON.stringify(rows)}::jsonb) r
      JOIN inventory.nodes n ON n.uid = r.node_uid ON CONFLICT DO NOTHING`);
  } catch (e) {
    minutes.giveBack(rows);
    throw e;
  }
}

async function saveDiskRows(now?: number) {
  const rows = disks.take(now);
  if (!rows.length) return;
  try {
    await saveDisks(rows);
  } catch (e) {
    disks.giveBack(rows);
    throw e;
  }
}

async function saveProcesses() {
  const rows = lists.splice(0);
  if (!rows.length) return;
  try {
    await db.execute(sql`INSERT INTO monitoring.processes
      SELECT r.* FROM jsonb_populate_recordset(NULL::monitoring.processes, ${JSON.stringify(rows)}::jsonb) r
      JOIN inventory.nodes n ON n.uid = r.node_uid ON CONFLICT DO NOTHING`);
  } catch (e) {
    lists = [...rows, ...lists].slice(-5000);
    throw e;
  }
}

async function insertMark({ nodeUid, kind, startedAt, endedAt, cause }: Mark) {
  const rows = await db.execute<{ id: string }>(sql`INSERT INTO monitoring.marks (node_uid, kind, started_at, ended_at, cause)
    SELECT uid, ${kind}, ${startedAt.toISOString()}::timestamptz, ${endedAt?.toISOString() ?? null}::timestamptz, ${cause ?? null}
    FROM inventory.nodes WHERE uid = ${nodeUid} ON CONFLICT DO NOTHING RETURNING id`);
  return rows[0]?.id;
}

const endMark = (id: string, at: number) => db.update(marks)
  .set({ endedAt: sql`greatest(${marks.startedAt}, ${new Date(at).toISOString()}::timestamptz)` }).where(eq(marks.id, id));

async function saveMarks() {
  while (boots.length) {
    await insertMark(boots[0]);
    boots.shift();
  }
  for (const [nodeUid, change] of [...news]) {
    if ("since" in change) {
      const id = await insertMark({ nodeUid, kind: "silent", startedAt: new Date(change.since), endedAt: null, cause: change.cause });
      if (id) silences.set(nodeUid, { id, since: change.since, cause: change.cause });
    } else {
      await endMark(silences.get(nodeUid)!.id, change.until);
      silences.delete(nodeUid);
    }
    // It may have been heard while this was being written.
    if (news.get(nodeUid) === change) news.delete(nodeUid);
  }
}

// One row for as long as Dorack listens. A machine that slept starts a new one.
async function extendRun(now: number) {
  if (!run) {
    const [last] = await db.execute<{ id: string; from: string; to: string }>(sql`SELECT id, started_at::text AS "from", ended_at::text AS "to"
      FROM monitoring.marks WHERE kind = 'run' ORDER BY ended_at DESC LIMIT 1`);
    if (last) run = { id: last.id, startedAt: Date.parse(last.from), endedAt: Date.parse(last.to) };
  }
  if (run && now - run.endedAt <= RUN_GAP) {
    await db.update(marks).set({ endedAt: new Date(now) }).where(eq(marks.id, run.id));
    run.endedAt = now;
    return;
  }
  const [row] = await db.insert(marks).values({ kind: "run", startedAt: new Date(now), endedAt: new Date(now) }).returning({ id: marks.id });
  run = { id: row.id, startedAt: now, endedAt: now };
}

// Maintenance is switched on in several places, and also by an undo. So look
// at the nodes instead of listening for it.
async function followNodes(now: number) {
  const open = await db.select({ id: marks.id, kind: marks.kind, nodeUid: marks.nodeUid, meta: nodes.meta, archivedAt: nodes.archivedAt })
    .from(marks).innerJoin(nodes, eq(nodes.uid, marks.nodeUid)).where(isNull(marks.endedAt));
  const listed = new Set<string>();
  for (const { id, kind, nodeUid, meta, archivedAt } of open) {
    const paused = !archivedAt && !!meta.maintenance;
    if (kind === "maintenance") {
      if (paused) listed.add(nodeUid!);
      else await endMark(id, now);
    } else if (kind === "silent" && (archivedAt || paused || !hasUsage(meta.probe))) heardAgain(nodeUid!, now);
  }
  const paused = await db.select({ uid: nodes.uid, meta: nodes.meta }).from(nodes)
    .where(and(isNull(nodes.archivedAt), isNotNull(sql`${nodes.meta}->'maintenance'`)));
  for (const { uid, meta } of paused) {
    if (!meta.maintenance || listed.has(uid)) continue;
    // The browser wrote this time, and its clock may be wrong.
    const since = Date.parse(String((meta.maintenance as { since?: unknown }).since));
    await insertMark({ nodeUid: uid, kind: "maintenance", startedAt: new Date(since < now ? since : now), endedAt: null });
  }
}

/** After the time to keep was changed, do not wait for the next round. */
export const tidySoon = () => { tidiedAt = Math.min(tidiedAt, 1); };

// How the rows of ten minutes, or of an hour, become one.
const THIN: [column: string, how: "avg" | "max" | "sum"][] = [["busy", "avg"], ["busy_max", "max"], ["memory", "avg"], ["memory_max", "max"], ["memory_total", "max"],
  ["disk", "avg"], ["disk_total", "max"], ["net_in", "avg"], ["net_in_max", "max"], ["net_out", "avg"], ["net_out_max", "max"],
  ["disk_read", "avg"], ["disk_read_max", "max"], ["disk_write", "avg"], ["disk_write_max", "max"], ["oom", "sum"]];
const columns = sql.raw(THIN.map(([name]) => name).join(", "));
const together = sql.raw(THIN.map(([name, how]) => `${how}(${name})`).join(", "));
const rewritten = sql.raw(THIN.map(([name]) => `${name} = excluded.${name}`).join(", "));

// Old rows make room for one that stands for them all. Late rows count too,
// so the last hours are written again.
async function tidy(first: boolean) {
  const days = await keepDays();
  for (const [step, hours] of [[10, 2], [60, 3]] as const) {
    const bin = (at: ReturnType<typeof sql>) => sql`date_bin(make_interval(mins => ${step}::int), ${at}, 'epoch')`;
    const thin = (since: ReturnType<typeof sql>, otherwise: ReturnType<typeof sql>) => db.execute(sql`INSERT INTO monitoring.usage (step, node_uid, at, gpu, ${columns})
      SELECT ${step}::smallint, node_uid, ${bin(sql`at`)}, gpu, ${together}
      FROM monitoring.usage WHERE step = 1 AND at >= ${since} AND at < ${bin(sql`now()`)} GROUP BY 2, 3, 4
      ON CONFLICT (step, node_uid, at, gpu) DO ${otherwise}`);
    // Dorack may have been away before it could do this.
    if (first) await thin(sql`'-infinity'`, sql`NOTHING`);
    await thin(sql`${bin(sql`now()`)} - make_interval(hours => ${hours}::int)`, sql`UPDATE SET ${rewritten}`);
  }
  for (const [step, hours] of KEEP) {
    await db.execute(sql`DELETE FROM monitoring.usage WHERE step = ${step} AND at < now() - make_interval(hours => ${hours}::int)`);
  }
  if (days) await db.execute(sql`DELETE FROM monitoring.usage WHERE step = 60 AND at < now() - make_interval(days => ${days + 1}::int)`);
  await tidyDisks(first, days);
  await db.execute(sql`DELETE FROM monitoring.processes WHERE at < now() - make_interval(days => ${KEEP_PROCESSES_DAYS}::int)`);
  if (days) for (const table of [sql`events`, sql`marks`]) await db.execute(sql`DELETE FROM monitoring.${table} WHERE ended_at < now() - make_interval(days => ${days + 1}::int)`);
}
