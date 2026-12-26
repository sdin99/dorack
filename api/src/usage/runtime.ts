// Keeps a history of what the gauges show, and of what happened meanwhile.
//
// Readings come from the agents and from node_exporter. They are gathered in
// memory and written once a minute. In-process only, like agents/store.ts: it
// assumes a single api replica.

import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { isAgentProbe, isReported } from "../agents/policy.js";
import { db } from "../db/index.js";
import { marks, nodes } from "../db/schema.js";
import { env } from "../lib/env.js";
import { bootAfter, KEEP, MINUTE, Minutes, RUN_GAP, type MarkKind, type Row, type Sample } from "./samples.js";

const EVERY_MS = 5_000;
const FOLLOW_MS = 15_000;
const TIDY_MS = 10 * MINUTE;
const minutes = new Minutes();
let timer: NodeJS.Timeout | null = null;
let busy = false;
let run: { id: string; startedAt: number; endedAt: number } | null = null;
let followedAt = 0;
let tidiedAt = 0;

// When each node was last heard, to know a restart from a clock that was set.
const heard = new Map<string, number>();
// Silences that are in the database and not over.
const silences = new Map<string, string>();
type Mark = { nodeUid: string; kind: MarkKind; startedAt: Date; endedAt: Date | null };
let boots: Mark[] = [];
// What the next beat has to write: silent since then, or heard again then.
const news = new Map<string, { since: number } | { until: number }>();

/** A node answered and said this. */
export function record(nodeUid: string, sample: Sample, at = Date.now()) {
  if (!timer) return;
  const boot = bootAfter(sample.uptimeSeconds, at, heard.get(nodeUid));
  if (boot) boots.push({ nodeUid, kind: "boot", startedAt: new Date(boot), endedAt: new Date(boot) });
  heard.set(nodeUid, at);
  heardAgain(nodeUid, at);
  minutes.add(nodeUid, sample, at);
}

/** A node that should answer does not. */
export function silent(nodeUid: string) {
  if (!timer || !run || silences.has(nodeUid) || news.has(nodeUid)) return;
  // While Dorack was away it could not have heard anybody.
  news.set(nodeUid, { since: Math.max(heard.get(nodeUid) ?? 0, run.startedAt) });
}

/** Nobody expects it to answer any more, or it did. */
export function heardAgain(nodeUid: string, at = Date.now()) {
  if (silences.has(nodeUid)) news.set(nodeUid, { until: at });
  else news.delete(nodeUid);
}

export async function startUsage() {
  if (timer || !env.HEALTH_ENABLED) return;
  const known = await db.execute<{ node_uid: string; at: string }>(sql`
    SELECT node_uid, max(at)::text AS at FROM (
      SELECT node_uid, at FROM monitoring.usage WHERE gpu = 0
      -- A restart that is known already must not be found a second time.
      UNION ALL SELECT node_uid, started_at + interval '2 minutes' FROM monitoring.marks WHERE kind = 'boot'
    ) seen GROUP BY node_uid`);
  for (const row of known) heard.set(row.node_uid, Date.parse(row.at));
  for (const row of await db.select().from(marks).where(and(eq(marks.kind, "silent"), isNull(marks.endedAt)))) silences.set(row.nodeUid!, row.id);
  await extendRun(Date.now());
  timer = setInterval(() => void beat(), EVERY_MS);
}

export async function stopUsage() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  await Promise.all([saveRows(minutes.take()), saveMarks(), extendRun(Date.now())])
    .catch(() => console.warn("[usage] the last minute was not saved"));
}

async function beat() {
  if (busy) return;
  busy = true;
  try {
    const now = Date.now();
    await saveRows(minutes.take(now));
    await saveMarks();
    if (now - followedAt >= FOLLOW_MS) {
      await extendRun(now);
      await followNodes(now);
      followedAt = now;
    }
    if (now - tidiedAt >= TIDY_MS) {
      await tidy(!tidiedAt);
      tidiedAt = now;
    }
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

async function insertMark({ nodeUid, kind, startedAt, endedAt }: Mark) {
  const rows = await db.execute<{ id: string }>(sql`INSERT INTO monitoring.marks (node_uid, kind, started_at, ended_at)
    SELECT uid, ${kind}, ${startedAt.toISOString()}::timestamptz, ${endedAt?.toISOString() ?? null}::timestamptz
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
      const id = await insertMark({ nodeUid, kind: "silent", startedAt: new Date(change.since), endedAt: null });
      if (id) silences.set(nodeUid, id);
    } else {
      await endMark(silences.get(nodeUid)!, change.until);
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

/** A machine whose readings are kept: it has an agent or node_exporter. */
export const hasUsage = (probe: unknown) => isAgentProbe(probe) || (!isReported(probe) && (probe as { type?: string } | null)?.type === "system");

// Old rows make room for one that stands for them all. Late rows count too,
// so the last hours are written again.
async function tidy(first: boolean) {
  for (const [step, hours] of [[10, 2], [60, 3]] as const) {
    const bin = (at: ReturnType<typeof sql>) => sql`date_bin(make_interval(mins => ${step}::int), ${at}, 'epoch')`;
    const thin = (since: ReturnType<typeof sql>, otherwise: ReturnType<typeof sql>) => db.execute(sql`INSERT INTO monitoring.usage
      SELECT ${step}::smallint, node_uid, ${bin(sql`at`)}, gpu, avg(busy), max(busy_max), avg(memory), max(memory_max), max(memory_total), avg(disk), max(disk_total)
      FROM monitoring.usage WHERE step = 1 AND at >= ${since} AND at < ${bin(sql`now()`)} GROUP BY 2, 3, 4
      ON CONFLICT (step, node_uid, at, gpu) DO ${otherwise}`);
    // Dorack may have been away before it could do this.
    if (first) await thin(sql`'-infinity'`, sql`NOTHING`);
    await thin(sql`${bin(sql`now()`)} - make_interval(hours => ${hours}::int)`, sql`UPDATE SET busy = excluded.busy, busy_max = excluded.busy_max,
      memory = excluded.memory, memory_max = excluded.memory_max, memory_total = excluded.memory_total, disk = excluded.disk, disk_total = excluded.disk_total`);
  }
  for (const [step, hours] of KEEP) {
    await db.execute(sql`DELETE FROM monitoring.usage WHERE step = ${step} AND at < now() - make_interval(hours => ${hours}::int)`);
  }
  await db.execute(sql`DELETE FROM monitoring.marks WHERE ended_at < now() - make_interval(hours => ${KEEP[2][1]}::int)`);
}
