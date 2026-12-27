// What a week or a month looked like: which days it has, and what changed so
// much that somebody should hear of it. Pure, and shared with the web app.
//
// A report keeps values, not sentences (report-text.ts), so it reads the same
// in every language and does not change when the words do.

import type { Cause } from "./causes.js";
import type { EventKind, EventLabel, Other } from "./events.js";
import type { Reason } from "../notify/message.js";
import { fullAt } from "./high.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;

// ── Days, weeks and months in one time zone ──────────────────────────
export const REPORTS = ["week", "month"] as const;
export type ReportKind = typeof REPORTS[number];
/** `day` is its first day and `last` its last one, such as 2026-12-14. `to` is the moment after it. */
export interface Period { kind: ReportKind; day: string; last: string; from: number; to: number }

const formats = new Map<string, Intl.DateTimeFormat>();
/** What the clocks there show, as if it were UTC. */
export function wallOf(at: number, zone: string) {
  if (!formats.has(zone)) formats.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }));
  const part = Object.fromEntries(formats.get(zone)!.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second);
}
export const dayAt = (at: number, zone: string) => new Date(wallOf(at, zone)).toISOString().slice(0, 10);
export const addDays = (day: string, more: number) => new Date(Date.parse(day) + more * DAY).toISOString().slice(0, 10);
/** When it is that hour of that day there. An hour that comes twice means the first, one that is skipped the moment after it. */
export function momentOf(day: string, hour: number, zone: string) {
  const wall = Date.parse(day) + hour * HOUR, tries = [wall - DAY, wall + DAY].map(near => wall - (wallOf(near, zone) - near));
  return tries.filter(at => wallOf(at, zone) === wall).sort((a, b) => a - b)[0] ?? tries[0];
}

/** The week from Monday on, or the month, that has this day. */
export function periodOf(kind: ReportKind, day: string, zone: string): Period {
  const date = new Date(Date.parse(day));
  const first = kind === "week" ? addDays(day, -((date.getUTCDay() + 6) % 7)) : day.slice(0, 8) + "01";
  const next = kind === "week" ? addDays(first, 7) : new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  return { kind, day: first, last: addDays(next, -1), from: momentOf(first, 0, zone), to: momentOf(next, 0, zone) };
}
/** The latest first, beginning with the one before this. */
export function before(period: Period, count: number, zone: string) {
  const list: Period[] = [];
  for (let at = period; list.length < count; list.push(at)) at = periodOf(at.kind, addDays(at.day, -1), zone);
  return list;
}
/** When its report is made. */
export const dueAt = ({ last }: Period, hour: number, zone: string) => momentOf(addDays(last, 1), hour, zone);
/** Every midnight from the first day until the end. */
export function daysOf({ day, to }: Period, zone: string) {
  const all: number[] = [];
  for (let one = day, at = momentOf(day, 0, zone); at <= to; one = addDays(one, 1), at = momentOf(one, 0, zone)) all.push(at);
  return all;
}

// ── What a report says ───────────────────────────────────────────────
/** Percent. `by` is how much more that is than in the time before. `parts` are the weeks of a month. */
export interface Level { mean: number; max: number; by: number | null; parts?: (number | null)[] }
export interface ReportServer {
  uid: string; id: string; name: string; depth: number;
  cpu: Level | null; mem: Level | null;
  /** The fullest one at the end, and how much more it is than at the beginning. Without a name it is the only one that is known. */
  disk: { name: string | null; used: number; by: number | null } | null;
  /** For how much of the time there are values, from 0 to 1, and for how long it was not there, in milliseconds. */
  share: number; away: number;
}
export interface ReportEvent {
  id: string; uid: string; name: string; program?: string; kind: EventKind; from: number; to: number | null;
  reason?: Reason; boot?: number; others: Other[]; /** So many more, which whoever reads this may not know. */ unnamed?: number; cause: Pick<Cause, "key" | "sure" | "node"> | null;
  /** What a person says it was. Not kept here: it is looked up whenever somebody reads the report. */
  label?: EventLabel | null;
}
type Line = (number | null)[];
type Place = { uid: string; name: string };
/** The average of so many weeks or months before the last one. */
export interface Usual { mean: number; of: number }
/** When something was not there, for a graph. */
export interface Row { uid: string; name: string; program?: string; kind: "lost" | "failed"; from: number; to: number | null }
export type Change =
  /** `line` has one value a day, up to the end of the report. */
  | Place & { what: "full"; disk: string | null; used: number; left: number | null; full: number; perDay: number; line: Line }
  | Place & { what: "jump"; disk: string | null; from: number; used: number; line: Line }
  | Place & { what: "usage"; of: "cpu" | "mem"; from: number; mean: number; usual: Usual | null; since: number | null; top?: string; now: Line; before: Line }
  | Place & { what: "total"; of: "mem" | "disk"; disk?: string | null; from: number; total: number }
  | Place & { what: "event"; why: EventWhy; id: string; rows?: Row[]; times?: { from: number; to: number | null }[] };
export type EventWhy = "open" | "others" | "often" | "long";
export interface Report {
  servers: ReportServer[]; changes: Change[]; events: ReportEvent[]; eventCount: number;
  /** For how long Dorack itself did not listen, in milliseconds. */
  deaf: number;
}

// ── What is worth telling ────────────────────────────────────────────
/** An average needs values for that much of the time. */
export const NEED = .5;
/** Points of a percentage. */
export const CHANGE = 10;
/** Another size of memory or of a disk, not a rounding. */
const RESIZED = .05;
/** After so many it is a habit rather than an accident. */
export const OFTEN: Record<ReportKind, number> = { week: 3, month: 10 };
/** So many are shown at once. */
export const SHOWN = 5;

const resized = (from?: number | null, to?: number | null) => !!from && !!to && Math.abs(to - from) / from > RESIZED;
export interface Average { mean: number; share: number; total?: number | null }
/** The averages of the times one after the other, the one of the report last. */
export function usageChange(times: (Average | null | undefined)[]): { what: "total"; from: number; total: number } | { what: "usage"; from: number; mean: number; usual: Usual | null } | null {
  const now = times.at(-1), last = times.at(-2), enough = (one: Average | null | undefined): one is Average => !!one && one.share >= NEED;
  if (!enough(now) || !enough(last)) return null;
  // The same work is another percentage of another size.
  if (resized(last.total, now.total)) return { what: "total", from: last.total!, total: now.total! };
  const mean = Math.round(now.mean), from = Math.round(last.mean);
  if (Math.abs(mean - from) < CHANGE) return null;
  const older = times.slice(0, -2).filter(enough).filter(one => !resized(one.total, now.total));
  const usual = older.length >= 2 ? { mean: Math.round(older.reduce((sum, one) => sum + one.mean, 0) / older.length), of: older.length } : null;
  // One busy week is over. The change was the week before.
  return usual && Math.abs(mean - usual.mean) < CHANGE ? null : { what: "usage", from, mean, usual };
}

/** From when on every day was on the new level, if it did not begin with the report. `days` are averages, the first one from before it. */
export function sinceWhen(days: (number | null)[], from: number, mean: number) {
  const middle = (from + mean) / 2, there = (value: number | null) => value === null || (mean > from ? value >= middle : value <= middle);
  let first = days.length;
  while (first > 0 && there(days[first - 1])) first--;
  if (!first) return null;
  while (first < days.length && days[first] === null) first++;
  return first < days.length ? first - 1 : null;
}

export interface DiskDays {
  /** The highest value of each day of a month, with its time. */
  points: { at: number; value: number }[];
  start: number | null; end: number; totals: [number | null, number | null];
}
export function diskChange({ points, start, end, totals: [was, total] }: DiskDays, from: number, to: number):
  { what: "total"; from: number; total: number } | { what: "full"; full: number; perDay: number } | { what: "jump"; from: number } | null {
  if (resized(was, total)) return { what: "total", from: was!, total: total! };
  const full = fullAt(points, to), last = points.reduce<typeof points[number] | null>((late, one) => !late || one.at > late.at ? one : late, null);
  if (full && last) return { what: "full", full, perDay: (100 - last.value) / ((full - last.at) / DAY) };
  if (start === null || Math.abs(Math.round(end) - Math.round(start)) < CHANGE) return null;
  // A backup piles up and is cleared again. It has been that full, or that empty, before.
  const older = points.filter(point => point.at < from).map(point => point.value);
  if (older.length >= 7 && (end > start ? end <= Math.max(...older) : end >= Math.min(...older))) return null;
  return { what: "jump", from: start };
}

type Seen = Pick<ReportEvent, "uid" | "program" | "kind" | "from" | "to" | "others" | "label">;
/** The events that somebody should hear of. Several of the same kind are told as one. */
export function eventChanges<T extends Seen>(events: T[], kind: ReportKind) {
  const groups = new Map<string, T[]>();
  for (const event of events) {
    // Somebody wanted it, or somebody says so.
    if (event.kind === "maintenance" || event.label === "planned") continue;
    const key = [event.uid, event.kind, event.program].join("\n");
    groups.set(key, [...(groups.get(key) ?? []), event]);
  }
  return [...groups.values()].flatMap((all): { why: EventWhy; event: T; all: T[] }[] => {
    all.sort((a, b) => b.from - a.from);
    const [latest] = all;
    if (latest.to === null) return [{ why: "open", event: latest, all }];
    // Whoever shuts a server down at night does so on purpose.
    if (latest.kind === "stopped" || latest.kind === "quit") return [];
    if (all.length >= OFTEN[kind]) return [{ why: "often", event: latest, all }];
    return all.flatMap(event => {
      const why = event.others.some(other => other.uid !== event.uid) ? "others" : event.to! - event.from >= HOUR ? "long" : null;
      return why ? [{ why, event, all: [event] }] : [];
    });
  });
}

const RANK = { open: 1, others: 2, often: 4, long: 6 } as const;
/** What needs somebody first: a disk that fills up, then what is still gone. */
export function ranked(changes: Change[]) {
  const rank = (one: Change) => one.what === "event" ? RANK[one.why] : { full: 0, usage: 3, jump: 5, total: 7 }[one.what];
  const size = (one: Change) => one.what === "full" ? -one.full : one.what === "usage" ? Math.abs(one.mean - one.from) : one.what === "jump" ? Math.abs(one.used - one.from)
    : one.what === "event" ? one.times?.length ?? one.rows?.length ?? 0 : 0;
  return [...changes].sort((a, b) => rank(a) - rank(b) || size(b) - size(a) || a.name.localeCompare(b.name));
}

/** A report for whoever may know only some of the servers. Of the others it says how many failed along, and nothing else. */
export function onlyFor(report: Report, wanted: (uid: string) => boolean): Report {
  const events = report.events.filter(one => wanted(one.uid)).map((event): ReportEvent => {
    const others = event.others.filter(other => wanted(other.uid)), unnamed = new Set(event.others.map(other => other.uid)).size - new Set(others.map(other => other.uid)).size;
    const cause = event.cause?.node && !wanted(event.cause.node.uid) ? { key: event.cause.key, sure: event.cause.sure } : event.cause;
    return { ...event, others, cause, ...(unnamed > 0 && { unnamed: (event.unnamed ?? 0) + unnamed }) };
  });
  const changes = report.changes.filter(one => wanted(one.uid)).map(one => one.what === "event" && one.rows ? { ...one, rows: one.rows.filter(row => wanted(row.uid)) } : one);
  // Not every event may be in the report, and nobody knows whose the others were.
  return { ...report, servers: report.servers.filter(one => wanted(one.uid)), changes, events, eventCount: events.length };
}
