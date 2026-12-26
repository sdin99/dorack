// Which time the history shows. Days, weeks and months are the reader's own.
// Pure, so it can be tested without a browser: node scripts/test-history.mjs
import { grainOf } from "../../../../api/src/usage/history.ts";

export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const LAST = { "1h": HOUR, "24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY, "1y": 365 * DAY } as const;
export const READY = ["1h", "24h", "7d", "30d", "1y", "today", "yesterday", "week", "lastweek", "month", "lastmonth"] as const;
export type Ready = typeof READY[number];
export const isLast = (name: Ready): name is keyof typeof LAST => name in LAST;
/** `to` is never later than now. `live` means that it follows the clock. */
export interface Span { from: number; to: number; live: boolean; name?: Ready }
/** What stands in the address: the name of a range, or its two ends. */
export type Asked = { range?: string; from?: string; to?: string };

export const dayOf = (at: number, more = 0) => { const day = new Date(at); return new Date(day.getFullYear(), day.getMonth(), day.getDate() + more).getTime(); };
export const monthOf = (at: number, more = 0) => { const day = new Date(at); return new Date(day.getFullYear(), day.getMonth() + more, 1).getTime(); };
/** `first` is the first day of a week, 0 for Sunday. */
export const weekOf = (at: number, first: number, more = 0) => dayOf(at, 7 * more - (new Date(at).getDay() - first + 7) % 7);
export function firstDayOf(lang: string) {
  try {
    const locale = new Intl.Locale(lang) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 7) % 7;
  } catch { return 0; }
}

function endsOf(name: Ready, now: number, first: number): [number, number] {
  if (isLast(name)) return [now - LAST[name], now];
  return { today: [dayOf(now), dayOf(now, 1)], yesterday: [dayOf(now, -1), dayOf(now)], week: [weekOf(now, first), weekOf(now, first, 1)], lastweek: [weekOf(now, first, -1), weekOf(now, first)],
    month: [monthOf(now), monthOf(now, 1)], lastmonth: [monthOf(now, -1), monthOf(now)] }[name] as [number, number];
}
const minuteAfter = (now: number) => Math.ceil(now / MINUTE) * MINUTE;
export const written = (at: number) => new Date(at).toISOString().slice(0, 16) + "Z";
export const between = (from: number, to: number): Asked => ({ range: undefined, from: written(from), to: written(to) });

export function spanOf({ range, from, to }: Asked, now: number, first = 0): Span {
  const present = minuteAfter(now), a = Date.parse(from ?? ""), b = Date.parse(to ?? "");
  // A year with one digit too many is no reason to ask for thousands of them.
  if (a < b && a < now && a > now - 50 * 366 * DAY) return { from: a, to: Math.min(b, present), live: b >= present };
  const name = READY.find(one => one === range) ?? "24h", [start, end] = endsOf(name, present, first);
  return { from: start, to: Math.min(end, present), live: end >= present, name };
}

/** The same length of time just before or after, or none where nothing has happened yet. */
export function moved({ from, to, name }: Span, by: -1 | 1, now: number, first = 0): Asked | null {
  const present = minuteAfter(now), end = name ? endsOf(name, present, first)[1] : to, days = dayOf(from) === from && dayOf(end) === end;
  let next: [number, number];
  if (days && monthOf(from) === from && monthOf(end) === end) {
    const a = new Date(from), b = new Date(end), months = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();
    next = [monthOf(from, months * by), monthOf(end, months * by)];
  } else if (days) {
    // A day may have 23 or 25 hours.
    const count = Math.round((end - from) / DAY);
    next = [dayOf(from, count * by), dayOf(end, count * by)];
  } else next = [from + (to - from) * by, to + (to - from) * by];
  if (next[0] >= present) return null;
  for (const one of ["today", "week", "month"] as const) if (endsOf(one, present, first).every((at, i) => at === next[i])) return { range: one };
  if (next[1] < present || days) return between(...next);
  const length = to - from, same = READY.find(one => isLast(one) && LAST[one] === length);
  return same ? { range: same } : between(present - length, present);
}

/** Room for an event on both sides. */
export function around({ from, to }: { from: number; to: number | null }, now: number): Asked {
  if (from >= now - DAY) return { range: "24h" };
  const end = (to ?? now) + 12 * HOUR;
  if (end < now) return between(Math.floor(from / HOUR) * HOUR - 12 * HOUR, Math.ceil(end / HOUR) * HOUR);
  return { range: READY.find(one => isLast(one) && now - LAST[one] <= from - HOUR) ?? "1y" };
}

/** The steps of colour: how long each is, and where they begin so that they are whole hours or days. */
export function stepsFor({ from, to }: Span, now: number, most: number) {
  const every = grainOf(from, to, now, most), size = every * MINUTE, day = dayOf(from);
  return { every, from: every >= 1440 ? day : day + Math.floor((from - day) / size) * size, to };
}

/** "14:20", "1420", "9:05". */
export function clockOf(text: string): string | null {
  const [, h, m] = text.trim().match(/^(\d{1,2}):?(\d{2})$/) ?? [];
  return h !== undefined && Number(h) < 24 && Number(m) < 60 ? h.padStart(2, "0") + ":" + m : null;
}
/** From a time on the first day to a time on the last one. 23:59 is the end of that day. */
export function chosen(first: number, last: number, a: string, b: string): Asked | null {
  const at = (day: number, clock: string) => { const [h, m] = clock.split(":").map(Number), date = new Date(day); return new Date(date.getFullYear(), date.getMonth(), date.getDate(), h, m).getTime(); };
  const from = at(first, a), to = b === "23:59" ? dayOf(last, 1) : at(last, b);
  return from < to ? between(from, to) : null;
}
