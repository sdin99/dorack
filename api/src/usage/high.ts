// When a value is worth a look. Pure. A busy processor is not: it may be at work.

import { MINUTE } from "./samples.js";

export const DISK_HIGH = 90;
export const MEMORY_HIGH = 95;
/** Memory has to be that full for so many minutes. */
export const MEMORY_MINUTES = 10;

const DAY = 24 * 60 * MINUTE;
/** When a disk will be full if it goes on like this. Only for one that keeps growing, and only soon. */
export function fullAt(points: { at: number; value: number }[], now: number): number | null {
  // One value a day, so that a nightly job does not decide.
  const days = new Map<number, { at: number; value: number }>();
  for (const point of points) {
    const day = Math.floor((now - point.at) / DAY), best = days.get(day);
    if (!best || point.value > best.value) days.set(day, point);
  }
  const list = [...days.values()].sort((a, b) => a.at - b.at), last = list.at(-1);
  if (!last || list.length < 7 || last.at - list[0].at < 7 * DAY - 60 * MINUTE || last.value >= 100) return null;
  const n = list.length, meanX = list.reduce((sum, p) => sum + p.at, 0) / n, meanY = list.reduce((sum, p) => sum + p.value, 0) / n;
  let xy = 0, xx = 0, yy = 0;
  for (const { at, value } of list) {
    xy += (at - meanX) * (value - meanY);
    xx += (at - meanX) ** 2;
    yy += (value - meanY) ** 2;
  }
  // It has to grow steadily. One jump, or up and down, says nothing about next week.
  const slope = xy / xx;
  if (slope <= 0 || xy * xy / (xx * yy) < 0.8) return null;
  const at = last.at + (100 - last.value) / slope;
  return at > now && at - now <= 90 * DAY ? at : null;
}
