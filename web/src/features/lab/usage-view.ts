// Where things go in a usage graph. Pure, so it can be tested without a browser.
import type { UsageHistory, UsageSeries } from "@/lib/data-source/api";

export const seriesId = ({ key, gpu, path, system }: Pick<UsageSeries, "key" | "gpu" | "path" | "system">) => path && !system ? key + ":" + path : gpu ? key + gpu : key;

type Shape = Pick<UsageHistory, "from" | "to" | "every" | "apart" | "at" | "marks">;
/** A reading stands for the time around it, not for its first moment. */
export const middle = ({ from, to, every }: Shape, at: number) => Math.min(to, Math.max(from, at + every / 2));

export type Point = { at: number; mean: number; max: number | null };
/** The readings, cut wherever there were none. */
export function stretches(data: Shape, series: Pick<UsageSeries, "mean" | "max">): Point[][] {
  const parts: Point[][] = [];
  let before: number | null = null;
  data.at.forEach((start, i) => {
    const mean = series.mean[i];
    if (mean === null) return;
    const at = middle(data, start), gap = before === null ? Infinity : start - before;
    const cut = gap > data.apart || gap > data.every * 1.5 && data.marks.some(mark => mark.kind !== "boot" && mark.from < start && mark.to > before! + data.every);
    if (cut) parts.push([]);
    parts.at(-1)!.push({ at, mean, max: series.max?.[i] ?? null });
    before = start;
  });
  return parts;
}

export type Moment = { at: number; index: number | null; mark: "silent" | "maintenance" | "away" | null; cause?: "host" | "agent"; boots: number[] };
/** What was at that time: the nearest reading, or the reason why there is none. */
export function momentAt(data: Shape, time: number): Moment {
  let index: number | null = null, distance = Math.max(data.every, data.apart / 2.5);
  data.at.forEach((start, i) => {
    const away = Math.abs(middle(data, start) - time);
    if (away < distance) [index, distance] = [i, away];
  });
  const inside = (at: number) => data.marks.find(mark => mark.kind !== "boot" && mark.from <= at && mark.to >= at);
  const found = inside(time), at = index === null ? time : middle(data, data.at[index]);
  const boots = (at: number) => data.marks.filter(mark => mark.kind === "boot" && Math.abs(mark.from - at) <= data.every).map(mark => mark.from);
  const why = found && { mark: found.kind as Moment["mark"], ...(found.cause && { cause: found.cause }) };
  if (found && inside(at) !== found) return { at: time, index: null, ...why!, boots: boots(time) };
  return { at, index, mark: null, ...(index === null && why), boots: boots(at) };
}

const HOUR = 3600_000, DAY = 24 * HOUR;
/** Round times of the reader's own day. */
export function axisTicks({ from, to }: Pick<Shape, "from" | "to">, narrow: boolean) {
  const span = to - from, at: number[] = [], start = new Date(from);
  const collect = (next: (date: Date) => void) => {
    // Not at the very edges, where half of the text would be cut off.
    for (const date = start; date.getTime() < to - span * 0.02; next(date)) if (date.getTime() > from + span * 0.02) at.push(date.getTime());
  };
  if (span <= 2 * HOUR) {
    start.setMinutes(0, 0, 0);
    collect(date => date.setMinutes(date.getMinutes() + (narrow ? 20 : 10)));
    return { unit: "hour" as const, at };
  }
  start.setHours(0, 0, 0, 0);
  if (span <= 2 * DAY) {
    const hours = span <= 10 * HOUR ? 1 : 3;
    collect(date => date.setHours(date.getHours() + (narrow ? hours * 2 : hours)));
    return { unit: "hour" as const, at };
  }
  if (span <= 60 * DAY) {
    const days = span <= 10 * DAY ? (narrow ? 2 : 1) : narrow ? 10 : 5;
    collect(date => date.setDate(date.getDate() + days));
    return { unit: "day" as const, at };
  }
  start.setDate(1);
  const months = span <= 400 * DAY ? 1 : span <= 1200 * DAY ? 3 : 12;
  if (months > 1) start.setMonth(0);
  collect(date => date.setMonth(date.getMonth() + (narrow && months < 12 ? months * 3 : months)));
  return { unit: "month" as const, at };
}

/** Labels beside their lines, as many as fit. The others are read with the pointer. */
export function placeLabels(labels: { x: number; text: string }[], width: number) {
  const placed: { x: number; text: string; anchor: "start" | "end" }[] = [];
  let end = 0;
  for (const { x, text } of labels) {
    // Korean and Japanese letters are about twice as wide.
    const size = [...text].reduce((sum, letter) => sum + (letter > "\u2fff" ? 11.5 : 6.5), 0) + 8;
    if (x + size <= width && x >= end) {
      placed.push({ x: x + 6, text, anchor: "start" });
      end = x + size + 6;
    } else if (x + size > width && x - size >= end) {
      placed.push({ x: x - 6, text, anchor: "end" });
      end = x + 6;
    }
  }
  return placed;
}
