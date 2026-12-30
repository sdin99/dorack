// When a job is due. Pure. The times are those of the clock in one time zone,
// as in a crontab, also on a day when that clock is changed.

import { Cron } from "croner";
import { LONGEST_SPAN, plainGap, SHORTEST } from "./limits.js";
import type { Schedule } from "./types.js";

const MINUTE = 60_000;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
// Five fields, or one of the names that cron knows for them.
const LINE = /^(?:\S+ \S+ \S+ \S+ \S+|@(?:hourly|daily|weekly|monthly|yearly|annually))$/;
const whole = (value: unknown, from: number, to: number): value is number => Number.isInteger(value) && (value as number) >= from && (value as number) <= to;

/** Null when it is none. */
export function readSchedule(value: unknown): Schedule | null {
  const { every, at, on, minutes, line } = (value ?? {}) as Record<string, unknown>;
  if (every === "span") return whole(minutes, SHORTEST, LONGEST_SPAN) ? { every, minutes } : null;
  if (every === "cron") {
    const text = typeof line === "string" && line.length <= 100 ? line.trim().replace(/\s+/g, " ") : "";
    return LINE.test(text) && cronOf({ every, line: text }, "UTC") ? { every, line: text } : null;
  }
  if (typeof at !== "string" || !CLOCK.test(at)) return null;
  if (every === "day") return { every, at };
  if (every === "week") return whole(on, 0, 6) ? { every, on, at } : null;
  if (every === "month") return on === "last" || whole(on, 1, 31) ? { every, on, at } : null;
  return null;
}

type Timed = Exclude<Schedule, { every: "span" }>;
function lineOf(schedule: Timed) {
  if (schedule.every === "cron") return schedule.line;
  const [hour, minute] = schedule.at.split(":").map(Number), when = `${minute} ${hour} `;
  return when + (schedule.every === "day" ? "* * *" : schedule.every === "week" ? "* * " + schedule.on : `${schedule.on === "last" ? "L" : schedule.on} * *`);
}
function cronOf(schedule: Timed, zone: string) {
  try { return new Cron(lineOf(schedule), { timezone: zone, paused: true }); } catch { return null; }
}

/** The first time after that one. Null if there is none, or if it depends on when the last one ended. */
export const dueAfter = (schedule: Schedule, zone: string, at: number) => schedule.every === "span" ? null : cronOf(schedule, zone)?.nextRun(new Date(at))?.getTime() ?? null;
/** The latest times up to that one, the oldest first. */
export function duesUntil(schedule: Schedule, zone: string, at: number, count: number) {
  // The library looks for those before a time, in whole seconds. So one of them may be too late.
  return schedule.every === "span" ? [] : (cronOf(schedule, zone)?.previousRuns(count + 1, new Date(at + 1000)) ?? []).map(date => date.getTime()).filter(time => time <= at).slice(0, count).reverse();
}

const LOOK = 200;
/** The shortest time from one to the next in minutes. A change of the clock does not count. Null if it is never due. */
export function gapOf(schedule: Schedule): number | null {
  if (schedule.every !== "cron") return plainGap(schedule);
  const dues = (cronOf(schedule, "UTC")?.nextRuns(LOOK, new Date(Date.UTC(2027, 0, 1))) ?? []).map(date => date.getTime());
  return dues.length < 2 ? null : Math.min(...dues.slice(1).map((due, i) => (due - dues[i]) / MINUTE));
}

/** What is wrong with these together. */
export function faultOf(schedule: Schedule, grace: number): "never" | "often" | "grace" | null {
  const gap = gapOf(schedule);
  return gap === null ? "never" : gap < SHORTEST ? "often" : grace > gap ? "grace" : null;
}
