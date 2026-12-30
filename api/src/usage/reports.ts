// Makes the report of a week or a month once it is over, from the hours in the
// database, and keeps it. What it says is decided in report-rules.ts.

import { and, desc, eq, gt, gte, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { hasUsage } from "../agents/policy.js";
import { db } from "../db/index.js";
import { channels, events, monitoringSettings, nodes, reportDeliveries, reports } from "../db/schema.js";
import type { Tx } from "../lib/software-links.js";
import { programName } from "../notify/programs.js";
import { getsOf } from "../notify/send.js";
import { counts } from "./disks.js";
import { JOB_KINDS } from "./events.js";
import { busiest } from "./processes.js";
import { stamp } from "./keep-minutes.js";
import { before, dayAt, daysOf, diskChange, dueAt, eventChanges, periodOf, ranked, REPORTS, NEED, sinceWhen, usageChange,
  type Average, type Change, type Level, type Period, type Report, type ReportEvent, type ReportKind, type ReportServer } from "./report-rules.js";
import { gapsBetween, MINUTE, type Span } from "./samples.js";
import { marksOf, othersOf } from "./search.js";

const HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** What is made from the records that are there already, the first time or after a pause. */
const BACK: Record<ReportKind, number> = { week: 4, month: 1 };
const EVENTS = 100, CHANGES = 60, DRAWN = 30, ROWS = 5, OTHERS = 50;
const list = (values: string[]) => sql`ARRAY[${sql.join(values.map(value => sql`${value}`), sql`, `)}]::uuid[]`;
const times = (values: number[]) => sql`ARRAY[${sql.join(values.map(stamp), sql`, `)}]`;
const short = (value: number) => Math.round(value * 10) / 10;

// ── When ─────────────────────────────────────────────────────────────
export async function reportSettings() {
  const [row] = await db.select({ on: monitoringSettings.reports, hour: monitoringSettings.reportHour, zone: monitoringSettings.reportZone }).from(monitoringSettings);
  return row ?? { on: true, hour: 8, zone: null };
}

/** The days of a report begin where somebody who wants it by mail is, unless that is known already. */
export async function adoptZone(tx: Tx, zone: string) {
  await tx.insert(monitoringSettings).values({ id: 1, reportZone: zone }).onConflictDoUpdate({ target: monitoringSettings.id, set: { reportZone: sql`coalesce(${monitoringSettings.reportZone}, excluded.report_zone)` } });
}

let nextLook = 0, busy = false;
// Times without any record. Nothing will turn up for them later.
const empty = new Set<string>();
/** After a setting was changed. */
export const reportsSoon = () => { nextLook = 0; };
export const makingReports = () => busy || nextLook === 0;

/** Whatever is over and has no report gets one. The records have been thinned out before this. */
export async function makeReports(now = Date.now()) {
  if (now < nextLook || busy) return;
  busy = true;
  // If this fails, not again at once.
  nextLook = now + 10 * MINUTE;
  try {
    const { on, hour, zone } = await reportSettings();
    if (!on || !zone) return void (nextLook = now + HOUR);
    const today = dayAt(now, zone), wanted = REPORTS.flatMap(kind => before(periodOf(kind, today, zone), BACK[kind], zone)).filter(period => dueAt(period, hour, zone) <= now);
    const made = new Set((await db.select({ kind: reports.kind, day: reports.day }).from(reports)).map(one => one.kind + one.day));
    // The latest one first: that is the one somebody waits for.
    for (const period of wanted.sort((a, b) => b.to - a.to)) {
      const key = period.kind + period.day;
      if (made.has(key) || empty.has(key)) continue;
      const content = await reportOf(period, zone);
      if (!content) { empty.add(key); continue; }
      await db.transaction(async tx => {
        const [report] = await tx.insert(reports).values({ kind: period.kind, day: period.day, zone, content }).onConflictDoNothing().returning({ id: reports.id });
        // Nobody waits for the mail of a report that is late by more than a day.
        if (!report || now - dueAt(period, hour, zone) > DAY) return;
        const readers = (await tx.select().from(channels)).filter(channel => getsOf(channel).includes(period.kind));
        if (readers.length) await tx.insert(reportDeliveries).values(readers.map(channel => ({ reportId: report.id, channelId: channel.id })));
      });
    }
    const due = REPORTS.map(kind => dueAt(periodOf(kind, today, zone), hour, zone)).concat(REPORTS.flatMap(kind => before(periodOf(kind, today, zone), 1, zone)).map(period => dueAt(period, hour, zone)));
    nextLook = Math.min(now + HOUR, ...due.filter(at => at > now));
  } catch (e) {
    console.error("[reports] not made:", e instanceof Error ? e.message : e);
  } finally {
    busy = false;
  }
}

// ── What ─────────────────────────────────────────────────────────────
type Usage = { uid: string; i: number; hours: number; cpu: number | null; cpu_max: number | null; cpus: number; mem: number | null; mem_max: number | null; mems: number; total: number | null };
/** The averages of each server between every two of these times. */
const averages = (bounds: number[]) => db.execute<Usage>(sql`SELECT uid, i, count(*)::int AS hours, avg(busy) AS cpu, max(busy_max) AS cpu_max, count(busy)::int AS cpus, avg(memory) AS mem, max(memory_max) AS mem_max, count(memory)::int AS mems,
    -- What it has at the end. A virtual machine may have less for a while.
    coalesce(max(memory_total) FILTER (WHERE at >= bounds[i + 1] - interval '2 days'), max(memory_total)) AS total
  FROM (SELECT node_uid AS uid, at, busy, busy_max, memory, memory_max, memory_total, width_bucket(at, bounds) AS i, bounds
    FROM monitoring.usage, (SELECT ${times(bounds)} AS bounds) b WHERE step = 60 AND gpu = 0 AND at >= ${stamp(bounds[0])} AND at < ${stamp(bounds.at(-1)!)}) hour GROUP BY uid, i`);

type DiskDay = { uid: string; disk: number | null; day: number; most: number; at: string; last: number; total: number | null };
/** How full every disk was, day by day backwards from the end. */
const diskDays = (from: number, to: number) => db.execute<DiskDay>(sql`WITH hour AS (
    SELECT node_uid AS uid, NULL::int AS disk, at, disk AS used, disk_total AS total FROM monitoring.usage WHERE step = 60 AND gpu = 0 AND disk IS NOT NULL AND at >= ${stamp(from)} AND at < ${stamp(to)}
    UNION ALL SELECT d.node_uid, d.id, u.at, u.used, u.total FROM monitoring.disks d JOIN monitoring.disk_usage u ON u.disk_id = d.id AND u.step = 60 AND u.at >= ${stamp(from)} AND u.at < ${stamp(to)} WHERE NOT d.system)
  SELECT uid, disk, day, max(used) AS most, (array_agg(at ORDER BY used DESC, at))[1]::text AS at, (array_agg(used ORDER BY at DESC))[1] AS last, max(total) AS total
  FROM (SELECT *, floor(extract(epoch FROM ${stamp(to)} - at) / 86400)::int AS day FROM hour) one GROUP BY uid, disk, day ORDER BY day`);

type Hour = { uid: string; at: number; cpu: number | null; mem: number | null };
async function hoursOf(uids: string[], from: number, to: number) {
  const rows = uids.length ? await db.execute<{ uid: string; at: string; cpu: number | null; mem: number | null }>(sql`SELECT node_uid AS uid, at::text AS at, busy AS cpu, memory AS mem FROM monitoring.usage
    WHERE step = 60 AND gpu = 0 AND node_uid = ANY(${list(uids)}) AND at >= ${stamp(from)} AND at < ${stamp(to)}`) : [];
  const all = new Map<string, Hour[]>();
  for (const { uid, at, cpu, mem } of rows) (all.get(uid) ?? all.set(uid, []).get(uid)!).push({ uid, at: Date.parse(at), cpu, mem });
  return all;
}
const mean = (values: (number | null)[]) => { const known = values.filter(value => value !== null); return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null; };
/** The average between every two of these times. */
const between = (hours: Hour[], of: "cpu" | "mem", bounds: number[]) => bounds.slice(0, -1).map((from, i) => mean(hours.filter(one => one.at >= from && one.at < bounds[i + 1]).map(one => one[of])));

// Below each other, as in the inventory. Those that are archived by now come last.
type Place = { uid: string; id: string; name: string; parentId: string | null; order: number | null; archived: boolean };
function inOrder(all: Place[], wanted: (one: Place) => boolean) {
  const known = new Map(all.map(one => [one.id, one])), below = new Map<string | null, Place[]>(), found: { place: Place; depth: number }[] = [], seen = new Set<string>();
  for (const one of all) { const parent = one.parentId && known.has(one.parentId) ? one.parentId : null; (below.get(parent) ?? below.set(parent, []).get(parent)!).push(one); }
  const go = (parent: string | null, depth: number) => {
    for (const place of (below.get(parent) ?? []).sort((a, b) => Number(a.archived) - Number(b.archived) || (a.order ?? Infinity) - (b.order ?? Infinity) || a.name.localeCompare(b.name))) {
      if (seen.has(place.id)) continue;
      seen.add(place.id);
      const mine = wanted(place);
      if (mine) found.push({ place, depth });
      go(place.id, depth + Number(mine));
    }
  };
  go(null, 0);
  return found;
}

/** Null where nothing was recorded at all. */
export async function reportOf(period: Period, zone: string, now = Date.now()): Promise<Report | null> {
  const { kind, from, to } = period, past = before(period, 5, zone).reverse(), bounds = [...past.map(one => one.from), from, to], THIS = bounds.length - 1;
  const weeks = kind === "month" ? [...daysOf(period, zone).slice(0, -1).filter((_, i) => i % 7 === 0), to] : null;
  const diskFrom = Math.min(from - DAY, to - 31 * DAY), length = Math.round((to - from) / DAY);
  const [all, usage, parts, days, paths, marks, runs, rows] = await Promise.all([
    db.select({ uid: nodes.uid, id: nodes.id, name: nodes.name, parentId: nodes.parentId, archivedAt: nodes.archivedAt, probe: sql<unknown>`${nodes.meta}->'probe'`, order: sql<unknown>`${nodes.meta}->'orderIdx'` }).from(nodes),
    averages(bounds), weeks ? averages(weeks) : [], diskDays(diskFrom, to),
    db.execute<{ id: number; uid: string; path: string; system: boolean }>(sql`SELECT id, node_uid AS uid, path, system FROM monitoring.disks`),
    marksOf(from, to),
    db.execute<{ from: string; to: string }>(sql`SELECT started_at::text AS "from", ended_at::text AS "to" FROM monitoring.marks WHERE kind = 'run'
      AND ended_at >= coalesce((SELECT max(ended_at) FROM monitoring.marks WHERE kind = 'run' AND ended_at < ${stamp(from)}), ${stamp(from)}) ORDER BY started_at`),
    // Include earlier incidents still in progress, and instants such as a boot at the start.
    db.select().from(events).where(and(notInArray(events.kind, [...JOB_KINDS]), lt(events.startedAt, new Date(to)),
      or(gte(events.startedAt, new Date(from)), isNull(events.endedAt), gt(events.endedAt, new Date(from))))).orderBy(desc(events.startedAt)),
  ]);

  // ── Every server ──
  const byUid = new Map<string, (Usage | undefined)[]>();
  for (const row of usage) (byUid.get(row.uid) ?? byUid.set(row.uid, []).get(row.uid)!)[row.i] = row;
  const away = new Map<string, number>();
  for (const mark of marks) if (mark.kind === "silent") away.set(mark.uid, (away.get(mark.uid) ?? 0) + Math.min(mark.to ?? now, to) - Math.max(mark.from, from));
  const asked = new Set(all.filter(node => !node.archivedAt && hasUsage(node.probe)).map(node => node.uid));
  const places = all.map((node): Place => ({ uid: node.uid, id: node.id, name: node.name, parentId: node.parentId, archived: !!node.archivedAt, order: typeof node.order === "number" ? node.order : null }));
  // One that said nothing all the time belongs here too.
  const here = inOrder(places, ({ uid }) => !!byUid.get(uid)?.[THIS] || asked.has(uid) && (away.get(uid) ?? 0) > 0);
  if (!rows.length && !here.length) return null;
  const averageOf = (uid: string, i: number, of: "cpu" | "mem"): Average | null => {
    const row = byUid.get(uid)?.[i], value = row?.[of];
    return row && value !== null && value !== undefined ? { mean: value, share: Math.min(1, row[of === "cpu" ? "cpus" : "mems"] / ((bounds[i] - bounds[i - 1]) / HOUR)), ...(of === "mem" && { total: row.total }) } : null;
  };
  const nameOf = new Map(all.map(node => [node.uid, node.name])), changes: Change[] = [], moved: { uid: string; of: "cpu" | "mem"; change: Extract<ReturnType<typeof usageChange>, { what: "usage" }> }[] = [];
  const systemPath = new Map(paths.filter(disk => disk.system).map(disk => [disk.uid, disk.path])), pathOf = new Map(paths.map(disk => [disk.id, disk.path]));
  const disksOf = new Map<string, Map<number | null, DiskDay[]>>();
  for (const row of days) { const mine = disksOf.get(row.uid) ?? disksOf.set(row.uid, new Map()).get(row.uid)!; (mine.get(row.disk) ?? mine.set(row.disk, []).get(row.disk)!).push(row); }

  const servers = here.map(({ place: { uid, id, name }, depth }): ReportServer => {
    const levels = (["cpu", "mem"] as const).map((of): Level | null => {
      const series = bounds.slice(1).map((_, i) => averageOf(uid, i + 1, of)), own = series.at(-1), last = series.at(-2), change = usageChange(series);
      if (change?.what === "total") changes.push({ uid, name, ...change, of: "mem" });
      else if (change) moved.push({ uid, of, change });
      if (!own) return null;
      const mine = parts.filter(row => row.uid === uid);
      return { mean: Math.round(own.mean), max: Math.round(byUid.get(uid)![THIS]![of === "cpu" ? "cpu_max" : "mem_max"] ?? own.mean),
        by: last && last.share >= NEED && change?.what !== "total" ? Math.round(own.mean) - Math.round(last.mean) : null,
        ...(weeks && { parts: weeks.slice(1).map((_, i) => { const value = mine.find(row => row.i === i + 1)?.[of]; return value === null || value === undefined ? null : Math.round(value); }) }) };
    });
    // The first day in the list is the last one. A disk that is gone by then is not counted.
    const disks = [...(disksOf.get(uid) ?? [])].map(([disk, rows]) => ({ disk, rows, end: rows[0], start: rows.find(row => row.day === length) }));
    const newest = Math.min(...disks.map(one => one.end.day)), present = disks.filter(({ disk, end }) => end.day < length && end.day <= newest + 1 && counts({ path: "", system: disk === null, used: end.last, total: end.total ?? undefined }));
    for (const { disk, rows, end, start } of present) {
      const change = diskChange({ points: rows.filter(row => row.day < 30).map(row => ({ at: Date.parse(row.at), value: row.most })), start: start?.last ?? null, end: end.last, totals: [start?.total ?? null, end.total] }, from, to);
      if (!change) continue;
      const path = disk === null ? systemPath.get(uid) ?? null : pathOf.get(disk) ?? null, same = { uid, name, disk: path };
      const line = Array.from({ length: 31 }, (_, i) => { const row = rows.find(one => one.day === 30 - i); return row ? short(row.last) : null; });
      if (change.what === "total") changes.push({ ...same, what: "total", of: "disk", from: short(change.from), total: short(change.total) });
      else if (change.what === "full") changes.push({ ...same, what: "full", used: Math.round(end.last), left: end.total ? short(end.total * (1 - end.last / 100)) : null, full: change.full, perDay: change.perDay, line });
      else changes.push({ ...same, what: "jump", from: Math.round(change.from), used: Math.round(end.last), line });
    }
    const fullest = present.reduce<typeof present[number] | null>((best, one) => !best || one.end.last > best.end.last ? one : best, null);
    return { uid, id, name, depth, cpu: levels[0], mem: levels[1], share: Math.min(1, (byUid.get(uid)?.[THIS]?.hours ?? 0) / ((to - from) / HOUR)), away: Math.max(0, away.get(uid) ?? 0),
      disk: fullest && { name: fullest.disk === null ? systemPath.get(uid) ?? null : pathOf.get(fullest.disk) ?? null, used: Math.round(fullest.end.last), by: fullest.start ? short(fullest.end.last - fullest.start.last) : null } };
  });

  // ── Whose processor or memory is another one than before ──
  const last = past.at(-1)!, hours = await hoursOf([...new Set(moved.map(one => one.uid))], last.from, to);
  for (const { uid, of, change } of moved) {
    const own = hours.get(uid) ?? [], midnights = daysOf(period, zone), step = kind === "week" ? 3 * HOUR : 0;
    const bins = ({ from, to }: Span, days: number[]) => step ? Array.from({ length: Math.ceil((to - from) / step) + 1 }, (_, i) => Math.min(to, from + i * step)) : days;
    const day = sinceWhen(between(own, of, [from - DAY, ...midnights]), change.from, change.mean), since = day === null ? null : midnights[day];
    const round = (values: (number | null)[]) => values.map(value => value === null ? null : Math.round(value));
    changes.push({ uid, name: nameOf.get(uid) ?? "", of, ...change, since,
      now: round(between(own, of, bins(period, midnights))), before: round(between(own, of, bins(last, daysOf(last, zone)))) });
  }

  // ── What happened ──
  // Preserve the actual start. A recovery after the period had not happened at its close.
  const endOf = (end: number | null) => end !== null && end <= to ? end : null;
  const found = rows.map((row): ReportEvent & { row: typeof row } => {
    const { facts, checkKey } = row, cause = row.causes?.[0];
    return { id: row.id, uid: row.nodeUid, name: facts.name, ...(checkKey && checkKey !== "infra" && { program: facts.program ?? programName(checkKey) }), kind: row.kind, from: row.startedAt.getTime(), to: endOf(row.endedAt?.getTime() ?? null),
      ...(facts.reason && { reason: facts.reason }), ...(facts.boot && facts.boot < to && { boot: facts.boot }), others: (facts.others ?? []).slice(0, OTHERS), cause: cause ? { key: cause.key, sure: cause.sure, ...(cause.node && { node: cause.node }) } : null, label: row.label, row };
  });
  const told = eventChanges(found, kind);
  for (const { why, event, all } of told) changes.push({ what: "event", why, id: event.id, uid: event.uid, name: event.name, ...(why === "often" && { times: all.slice(0, EVENTS).map(({ from, to }) => ({ from, to })) }) });
  const order = ranked(changes).slice(0, CHANGES), kept = new Set(order.flatMap(one => one.what === "event" ? [one.id] : []));
  for (const change of order.filter(one => one.what === "event" && one.why !== "often").slice(0, DRAWN)) {
    if (change.what !== "event") continue;
    const event = found.find(one => one.id === change.id)!, others = await othersOf(event.row), kindOf = event.kind === "failed" ? "failed" as const : "lost" as const;
    change.rows = [{ uid: event.uid, name: event.name, ...(event.program && { program: event.program }), kind: kindOf, from: event.from, to: event.to },
      ...others.filter(one => one.uid !== event.uid && one.from < to && (one.to === null || one.to > from || one.from >= from))
        .map(one => ({ ...one, to: endOf(one.to) }))].slice(0, ROWS);
  }
  const shown = [...found.filter(one => kept.has(one.id)), ...found.filter(one => !kept.has(one.id))].slice(0, Math.max(EVENTS, kept.size)).sort((a, b) => b.from - a.from);
  const deaf = gapsBetween(runs.map(run => ({ from: Date.parse(run.from), to: Date.parse(run.to) })), from, Math.min(to, now)).reduce((sum, gap) => sum + gap.to - gap.from, 0);
  return { servers, changes: order, events: shown.map(({ row: _, label: __, ...event }) => event), eventCount: found.length, deaf };
}

// ── Reading them ─────────────────────────────────────────────────────
export async function reportList() {
  const rows = await db.execute<{ id: string; kind: ReportKind; day: string; count: number }>(sql`SELECT id, kind, day::text AS day, jsonb_array_length(content->'changes')::int AS count FROM monitoring.reports WHERE content IS NOT NULL ORDER BY day DESC`);
  return [...rows];
}
/** Labels and process names are resolved at read time. */
export async function readReport(id: string, showProcesses: (uid: string) => boolean = () => true) {
  const [row] = await db.select().from(reports).where(eq(reports.id, id));
  if (!row?.content) return null;
  const { from, to } = periodOf(row.kind, row.day, row.zone);
  const increases = row.content.changes.flatMap(change => {
    if (change.what !== "usage") return [];
    delete change.top;
    return change.mean > change.from && showProcesses(change.uid) ? [change] : [];
  });
  const names = await busiest(increases.map(({ uid, of, since }) => ({ uid, of, from: since ?? from })), to);
  increases.forEach((change, i) => { if (names[i].length) change.top = names[i][0]; });
  const ids = row.content.events.map(event => event.id);
  const labels = new Map(ids.length ? (await db.execute<{ id: string; label: ReportEvent["label"] }>(sql`SELECT id, label FROM monitoring.events WHERE label IS NOT NULL AND id = ANY(${list(ids)})`)).map(one => [one.id, one.label]) : []);
  return { id: row.id, kind: row.kind, day: row.day, zone: row.zone, madeAt: row.madeAt.getTime(), content: { ...row.content, events: row.content.events.map(event => ({ ...event, label: labels.get(event.id) ?? null })) } };
}
export type SavedReport = NonNullable<Awaited<ReturnType<typeof readReport>>>;
export async function deleteReport(id: string) {
  const [row] = await db.update(reports).set({ content: null }).where(and(eq(reports.id, id), sql`${reports.content} IS NOT NULL`)).returning({ id: reports.id });
  return !!row;
}
