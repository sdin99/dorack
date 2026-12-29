// The disks of the servers in the database: written down, thinned out, and
// read again for the pages. The rules are in disks.ts.

import { sql, type SQL } from "drizzle-orm";
import { db } from "../db/index.js";
import { DISK_DAY, DISK_HIGH, DISK_SMALL, DISK_STEP, fullestOf, GONE_FOR, KEEP_DISKS, leftOf, worthALook, type Disk, type DiskRow, type DiskState } from "./disks.js";
import { fullAt } from "./high.js";
import { MINUTE, type Sample } from "./samples.js";

const HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const stamp = (at: number) => sql`${new Date(at).toISOString()}::timestamptz`;
const uids = (list: string[]) => sql`ARRAY[${sql.join(list.map(uid => sql`${uid}`), sql`, `)}]::uuid[]`;
const short = (value: number) => Math.round(value * 10) / 10;

/** A server that reports only the one of its system has no list. */
export const disksIn = ({ disks, disk, diskTotal }: Sample): Disk[] => disks ?? (disk === undefined ? [] : [{ path: "", system: true, used: disk, total: diskTotal }]);

export async function saveDisks(rows: DiskRow[]) {
  // A node may have been deleted for good since it reported.
  await db.execute(sql`WITH said AS (SELECT r.* FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
      AS r(node_uid uuid, path text, label text, system boolean, at timestamptz, seen timestamptz, used real, total real)),
    known AS (INSERT INTO monitoring.disks (node_uid, path, label, system, seen_at)
      SELECT DISTINCT ON (node_uid, path) node_uid, path, label, system, seen FROM said JOIN inventory.nodes n ON n.uid = said.node_uid ORDER BY node_uid, path, seen DESC
      ON CONFLICT (node_uid, path) DO UPDATE SET label = excluded.label, system = excluded.system, seen_at = greatest(disks.seen_at, excluded.seen_at) RETURNING id, node_uid, path)
    INSERT INTO monitoring.disk_usage (disk_id, step, at, used, total)
      SELECT DISTINCT ON (id, at) id, ${DISK_STEP}::smallint, at, used, total FROM said JOIN known USING (node_uid, path) WHERE NOT system ORDER BY id, at, seen DESC
      ON CONFLICT (disk_id, step, at) DO UPDATE SET used = excluded.used, total = excluded.total`);
}

/** Old rows make room for one that stands for them all, as in runtime.ts. One of a day is at noon, which is that day nearly everywhere. */
export async function tidyDisks(first: boolean, days: number) {
  for (const [step, since] of [[60, 3 * HOUR], [DISK_DAY, 2 * DAY]] as const) {
    const bin = (at: SQL) => sql`date_bin(make_interval(mins => ${step}::int), ${at}, 'epoch')`, place = step === DISK_DAY ? sql`${bin(sql`at`)} + interval '12 hours'` : bin(sql`at`);
    const thin = (from: SQL, otherwise: SQL) => db.execute(sql`INSERT INTO monitoring.disk_usage (disk_id, step, at, used, total)
      SELECT disk_id, ${step}::smallint, ${place}, avg(used), max(total) FROM monitoring.disk_usage WHERE step = ${DISK_STEP} AND at >= ${from} AND at < ${bin(sql`now()`)} GROUP BY 1, 3
      ON CONFLICT (disk_id, step, at) DO ${otherwise}`);
    // Dorack may have been away before it could do this.
    if (first) await thin(sql`'-infinity'`, sql`NOTHING`);
    await thin(sql`${bin(sql`now()`)} - make_interval(secs => ${since / 1000}::int)`, sql`UPDATE SET used = excluded.used, total = excluded.total`);
  }
  for (const [step, keep] of [...KEEP_DISKS, ...(days ? [[DISK_DAY, days + 1] as const] : [])]) {
    await db.execute(sql`DELETE FROM monitoring.disk_usage WHERE step = ${step} AND at < now() - make_interval(days => ${keep}::int)`);
  }
  // One that is gone stays for as long as there is something to see of it.
  await db.execute(sql`DELETE FROM monitoring.disks d WHERE seen_at < ${stamp(Date.now() - GONE_FOR)} AND NOT EXISTS (SELECT 1 FROM monitoring.disk_usage u WHERE u.disk_id = d.id)`);
}

type Point = { at: number; value: number };
const keyOf = (uid: string, disk: Disk) => uid + (disk.system ? "" : disk.path);
/** A month of hours, to see how fast they fill up. */
async function monthOf(wanted: { uid: string; disk: Disk }[]) {
  const points = new Map<string, Point[]>(), system = [...new Set(wanted.filter(one => one.disk.system).map(one => one.uid))], others = wanted.filter(one => !one.disk.system);
  const rows = [
    ...(system.length ? await db.execute<{ key: string; at: string; value: number }>(sql`SELECT node_uid AS key, at::text AS at, disk AS value FROM monitoring.usage
      WHERE step = 60 AND gpu = 0 AND disk IS NOT NULL AND node_uid = ANY(${uids(system)}) AND at >= now() - interval '30 days' ORDER BY at`) : []),
    ...(others.length ? await db.execute<{ key: string; at: string; value: number }>(sql`SELECT d.node_uid || d.path AS key, u.at::text AS at, u.used AS value
      FROM monitoring.disks d JOIN monitoring.disk_usage u ON u.disk_id = d.id AND u.step = 60 AND u.at >= now() - interval '30 days'
      WHERE d.node_uid = ANY(${uids([...new Set(others.map(one => one.uid))])}) AND NOT d.system ORDER BY u.at`) : []),
  ];
  for (const { key, at, value } of rows) {
    if (!points.has(key)) points.set(key, []);
    points.get(key)!.push({ at: Date.parse(at), value });
  }
  return points;
}

// Every open page asks, and hours change slowly: look once in ten minutes.
let trends = { slot: 0, known: new Map<string, { full: number | null; since: number | null }>() };
async function trendsOf(wanted: { uid: string; disk: Disk }[], now: number) {
  const slot = Math.floor(now / (DISK_STEP * MINUTE));
  if (trends.slot !== slot) trends = { slot, known: new Map() };
  const { known } = trends, missing = wanted.filter(({ uid, disk }) => !known.has(keyOf(uid, disk)));
  if (missing.length) {
    const month = await monthOf(missing);
    for (const { uid, disk } of missing) {
      const points = month.get(keyOf(uid, disk)) ?? [], before = points.findLastIndex(point => point.value < DISK_HIGH);
      known.set(keyOf(uid, disk), { full: fullAt(points, now), since: before < 0 ? null : points[before + 1]?.at ?? points[before].at + HOUR });
    }
  }
  return known;
}

export interface HighDisk { uid: string; what: "disk"; value: number; since: number | null; fullAt: number | null; left: number | null; name?: string }
/** Every disk that is worth a look, the fullest of a server first. */
export async function highDisks(latest: ReadonlyMap<string, { sample: Sample }>, now: number): Promise<HighDisk[]> {
  const high = [...latest].flatMap(([uid, { sample }]) => disksIn(sample).filter(disk => (disk.used ?? 0) >= DISK_HIGH).map(disk => ({ uid, disk })));
  if (!high.length) return [];
  const known = await trendsOf(high, now);
  return high.flatMap(({ uid, disk }): HighDisk[] => {
    const { full, since } = known.get(keyOf(uid, disk))!, left = leftOf(disk);
    return worthALook(disk, full) ? [{ uid, what: "disk", value: short(disk.used!), fullAt: full, left: left === undefined ? null : short(left), ...(!disk.system && { name: disk.path }), since }] : [];
  }).sort((a, b) => b.value - a.value);
}

export interface DiskOut { path: string; label?: string; system?: boolean; used: number | null; total: number | null; left: number | null; state?: DiskState; fullAt?: number; goneSince?: number }
/** All disks of one server, the fullest first, and those that were there until lately. */
export async function disksOfServer(uid: string, sample: Sample, now: number): Promise<DiskOut[]> {
  const disks = disksIn(sample), here = new Set(disks.map(disk => disk.path)), known = await trendsOf(disks.filter(disk => disk.used !== undefined).map(disk => ({ uid, disk })), now);
  const gone = sample.disks ? await db.execute<{ path: string; label: string | null; seen: string }>(sql`SELECT path, label, seen_at::text AS seen FROM monitoring.disks
    WHERE node_uid = ${uid} AND NOT system AND seen_at >= ${stamp(now - GONE_FOR)} ORDER BY seen_at DESC, path`) : [];
  return [
    ...disks.map((disk): DiskOut => {
      const full = known.get(keyOf(uid, disk))?.full, left = leftOf(disk);
      return { path: disk.path, ...(disk.label && { label: disk.label }), ...(disk.system && { system: true }), ...(disk.state && { state: disk.state }), ...(full && { fullAt: full }),
        used: disk.used === undefined ? null : short(disk.used), total: disk.total === undefined ? null : short(disk.total), left: left === undefined ? null : short(left) };
    }).sort((a, b) => (b.used ?? -1) - (a.used ?? -1)),
    ...gone.filter(one => !here.has(one.path)).map((one): DiskOut => ({ path: one.path, ...(one.label && { label: one.label }), used: null, total: null, left: null, goneSince: Date.parse(one.seen) })),
  ];
}

// Which rows tell a stretch of time: those of ten minutes, or of an hour with
// the latest ones finer, and those of a day where the hours are gone or too fine.
export function diskRowsFor(source: number, now = Date.now(), grain = 0) {
  if (source < 60) return sql`u.step = ${DISK_STEP}`;
  const fine = stamp((Math.floor(now / HOUR) - 1) * HOUR), old = stamp(Math.floor(now / DAY) * DAY - (grain >= DISK_DAY ? 1 : 89) * DAY);
  return sql`(u.step = 60 AND u.at >= ${old} AND u.at < ${fine} OR u.step = ${DISK_STEP} AND u.at >= ${fine} OR u.step = ${DISK_DAY} AND u.at < ${old})`;
}
const binOf = (at: number) => Math.floor(at / (DISK_STEP * MINUTE)) * DISK_STEP * MINUTE;

export interface DiskSeries { path: string; label: string | null; system: boolean; goneSince?: number; mean: (number | null)[]; total: (number | null)[] }
/** The disks of a node beside its other values: one place for each time of `at`. `bin` says how a row finds its place. */
export async function diskSeries(uid: string, { from, now, step, every, bin, at, live }: {
  from: number; now: number; step: number; every: number; bin: SQL; at: number[]; live?: Sample;
}): Promise<DiskSeries[]> {
  const known = [...await db.execute<{ path: string; label: string | null; system: boolean; seen: string }>(sql`SELECT path, label, system, seen_at::text AS seen FROM monitoring.disks WHERE node_uid = ${uid} ORDER BY system DESC, path`)];
  const present = live && disksIn(live), fresh = new Map(present?.map(disk => [disk.path, disk]));
  for (const { path, label, system, used } of live?.disks ?? []) if (used !== undefined && !known.some(one => one.path === path)) known.push({ path, label: label ?? null, system: !!system, seen: "" });
  const rows = await db.execute<{ path: string; at: string; used: number; total: number | null }>(sql`
    SELECT d.path, x.at::text AS at, x.used, x.total FROM monitoring.disks d, LATERAL (
      SELECT ${every < DISK_STEP ? sql`u.at` : bin} AS at, (sum(u.used * u.step) / sum(u.step))::real AS used, max(u.total) AS total
      FROM monitoring.disk_usage u WHERE u.disk_id = d.id AND u.at >= ${stamp(binOf(from))} AND ${diskRowsFor(step, now)} GROUP BY 1) x
    WHERE d.node_uid = ${uid}`);
  const values = new Map(rows.map(row => [row.path + Date.parse(row.at), row]));
  return known.flatMap(({ path, label, system, seen }): DiskSeries[] => {
    const here = fresh.get(path), mean: (number | null)[] = [], total: (number | null)[] = [];
    if (!system) at.forEach((time, i) => {
      // Ten minutes that are not over have no row yet. What was said last stands in for it.
      const row = values.get(path + (every < DISK_STEP ? binOf(time) : time)) ?? ((every < DISK_STEP ? binOf(time) === binOf(now) : i === at.length - 1) && here?.used !== undefined ? { used: here.used, total: here.total ?? null } : undefined);
      mean.push(row ? short(row.used) : null);
      total.push(row?.total ? short(row.total) : null);
    });
    return system || mean.some(value => value !== null) ? [{ path, label, system, mean, total, ...(present && !here && seen && { goneSince: Date.parse(seen) }) }] : [];
  });
}

/** For the lines of the history: how full the fullest disk was, besides the one of the system. */
export async function diskLanes(from: number, to: number, grain: number, source: number, latest: ReadonlyMap<string, { sample: Sample }>, only?: string) {
  const minutes = sql`extract(epoch FROM (CASE u.step WHEN ${DISK_DAY} THEN u.at - interval '12 hours' ELSE u.at END) - ${stamp(from)}) / 60`;
  const edge = source < 60 ? HOUR : DAY, found = await db.execute<{ uid: string; first: number; size: number; v: number }>(sql`SELECT uid, first, size, max(v)::real AS v FROM (
      SELECT d.node_uid AS uid, floor(${minutes} / ${grain}::int)::int AS first, greatest(1, u.step / ${grain}::int)::int AS size, sum(u.used * u.step) / sum(u.step) AS v, max(u.total) AS total
      FROM monitoring.disks d JOIN monitoring.disk_usage u ON u.disk_id = d.id AND u.at >= ${stamp(from - edge)} AND u.at < ${stamp(to + edge)} AND ${diskRowsFor(source, Date.now(), grain)}
      WHERE NOT d.system ${only ? sql`AND d.node_uid = ${only}` : sql``} GROUP BY d.id, 2, 3) one
    WHERE total >= ${DISK_SMALL} OR v >= ${DISK_HIGH} GROUP BY 1, 2, 3`);
  // A row may stand for longer than one step of the line.
  const rows = found.flatMap(({ uid, first, size, v }) => size === 1 ? [{ uid, i: first, v }] : Array.from({ length: size }, (_, more) => ({ uid, i: first + more, v })));
  const now = Date.now();
  if (to > binOf(now)) for (const [uid, { sample }] of latest) {
    if (only && uid !== only) continue;
    const disk = fullestOf(sample.disks?.filter(one => !one.system));
    if (disk) for (let i = Math.max(0, Math.floor((binOf(now) - from) / MINUTE / grain)); from + i * grain * MINUTE < Math.min(to, now); i++) rows.push({ uid, i, v: disk.used! });
  }
  return rows;
}

/** The disks of a server just before a time, and how full they usually were in the week before. */
export async function disksBefore(uid: string, from: number) {
  return [...await db.execute<{ path: string; value: number; total: number | null; usual: number | null }>(sql`SELECT d.path, last.used AS value, last.total,
      (SELECT CASE WHEN count(*) >= 72 THEN avg(used) END FROM monitoring.disk_usage w WHERE w.disk_id = d.id AND w.step = 60 AND w.at >= ${stamp(from - 7 * DAY)} AND w.at < ${stamp(from - HOUR)})::real AS usual
    FROM monitoring.disks d, LATERAL (SELECT used, total FROM monitoring.disk_usage u WHERE u.disk_id = d.id AND u.step = ${DISK_STEP} AND u.at >= ${stamp(from - 30 * MINUTE)} AND u.at < ${stamp(from)} ORDER BY u.at DESC LIMIT 1) last
    WHERE d.node_uid = ${uid} AND NOT d.system`)];
}
/** One disk minute by minute, as far as it is known, for what is kept of an event. */
export async function minutesOfDisk(uid: string, path: string, from: number, to: number) {
  const rows = await db.execute<{ at: string; used: number }>(sql`SELECT u.at::text AS at, u.used FROM monitoring.disks d JOIN monitoring.disk_usage u ON u.disk_id = d.id
    WHERE d.node_uid = ${uid} AND d.path = ${path} AND u.step = ${DISK_STEP} AND u.at >= ${stamp(binOf(from))} AND u.at < ${stamp(to)}`);
  const known = new Map(rows.map(row => [Date.parse(row.at), short(row.used)]));
  return Array.from({ length: Math.round((to - from) / MINUTE) }, (_, i) => known.get(binOf(from + i * MINUTE)) ?? null);
}
