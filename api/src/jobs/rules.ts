// What a signal means, and what it means that none came. Pure.
//
// A run belongs to the time it was due. It has to end within the grace after
// that. A signal at another time is a run of its own, such as one by hand.

import { dueAfter, duesUntil } from "./schedule.js";
import type { RunState, Schedule } from "./types.js";

const MINUTE = 60_000;
/** Two clocks are never quite the same, so a signal may come before its time. */
const EARLY = 2 * MINUTE;
// curl sends once more when only the answer was lost.
const REPEAT = MINUTE;
/** After a long absence only the latest runs are written down. */
const BACK = 5;

export interface Job { schedule: Schedule; zone: string; grace: number; setAt: number; paused: boolean; firstAt: number | null; nextAt: number | null }
export interface Run { dueAt: number | null; deadlineAt: number | null; startedAt: number | null; endedAt: number | null; state: RunState; code: number | null }
export type Signal = "start" | { ok: boolean; code: number | null };
export interface Received {
  run: Run;
  /** It is more about the last run, not a new one. */
  same: boolean;
  /** The last run began, and this is already the next one. */
  left: boolean;
  /** The one that came early was by hand, and this is the one that was due. */
  freed: boolean;
  nextAt: number | null;
}

const waits = (run: Run | null) => !!run && run.endedAt === null && ["missed", "unknown", "skipped"].includes(run.state);

/** The time this belongs to, if it is one of the schedule. */
function claim({ schedule, zone, grace, setAt, firstAt, nextAt, paused }: Job, now: number): { dueAt: number | null; nextAt: number | null } {
  if (schedule.every === "span") return { dueAt: nextAt !== null && now >= nextAt - EARLY ? nextAt : null, nextAt: null };
  if (paused) return { dueAt: null, nextAt: null };
  const [latest] = duesUntil(schedule, zone, now + EARLY, 1), fits = latest !== undefined && latest >= setAt && now <= latest + grace * MINUTE;
  if (firstAt === null || nextAt === null) return { dueAt: fits ? latest : null, nextAt: dueAfter(schedule, zone, latest ?? now) };
  if (now < nextAt - EARLY) return { dueAt: null, nextAt };
  // The one that is waited for comes first, even if the next is almost due.
  const dueAt = now <= nextAt + grace * MINUTE ? nextAt : Math.max(nextAt, latest ?? nextAt);
  return { dueAt, nextAt: dueAfter(schedule, zone, dueAt) };
}

/** Whether it came to an end before it was due. */
export const early = (run: Run) => run.dueAt !== null && run.endedAt !== null && run.endedAt < run.dueAt;

/** `due` is the latest run that was one of the schedule. Null for a signal that was heard already. */
export function receive(job: Job, last: Run | null, signal: Signal, now: number, due: Run | null = null): Received | null {
  const running = last?.state === "running" ? last : null, span = job.schedule.every === "span", limit = job.grace * MINUTE;
  // Somebody tried the job a minute before its time, and now the server does it.
  const freed = !span && !job.paused && !!due && early(due) && !waits(last) && now >= due.dueAt! && now <= due.dueAt! + limit;
  const claimed = () => { const own = claim(job, now); return own.dueAt === null && freed ? { dueAt: due!.dueAt, nextAt: own.nextAt, freed } : { ...own, freed: false }; };
  if (signal === "start") {
    const { dueAt, nextAt, freed } = claimed(), run: Run = { dueAt, deadlineAt: (dueAt !== null && !span ? dueAt : now) + limit, startedAt: now, endedAt: null, state: "running", code: null };
    if (dueAt === null && running) return { run: { ...running, startedAt: now, deadlineAt: running.dueAt !== null && !span ? running.deadlineAt : now + limit }, same: true, left: false, freed, nextAt };
    if (dueAt === null && waits(last)) return { run: { ...run, dueAt: last!.dueAt }, same: true, left: false, freed, nextAt };
    return { run, same: false, left: !!running, freed, nextAt };
  }
  const state = signal.ok ? "ok" as const : "failed" as const, end = { state, code: signal.code, endedAt: now, deadlineAt: null }, after = span && !job.paused ? now + (job.schedule as { minutes: number }).minutes * MINUTE : null;
  if (running) return { run: { ...running, ...end }, same: true, left: false, freed: false, nextAt: after ?? job.nextAt };
  const { dueAt, nextAt, freed: other } = claimed();
  // One that has a time of its own is no repetition, even if the result is the same.
  if ((dueAt === null || dueAt === last?.dueAt && !other) && last?.endedAt != null && last.state === state && last.code === signal.code && now - last.endedAt < REPEAT) return null;
  if (dueAt === null && waits(last)) return { run: { ...last!, ...end }, same: true, left: false, freed: false, nextAt: after ?? nextAt };
  return { run: { dueAt, startedAt: null, ...end }, same: false, left: false, freed: other, nextAt: after ?? nextAt };
}

export interface Wait {
  /** The run that began, or null if nothing was heard of it. */
  running: boolean; dueAt: number | null;
  from: number; to: number; nextAt: number | null;
}
/** What should have been over by now, the oldest first. */
export function overdue(job: Job, last: Run | null, now: number): Wait[] {
  const { schedule, zone, grace, nextAt } = job, limit = grace * MINUTE;
  if (job.paused || job.firstAt === null) return [];
  if (last?.state === "running") return last.deadlineAt !== null && now >= last.deadlineAt
    ? [{ running: true, dueAt: last.dueAt, from: last.dueAt ?? last.startedAt!, to: last.deadlineAt, nextAt }] : [];
  if (nextAt === null || now < nextAt) return [];
  if (schedule.every === "span") return now < nextAt + limit ? [] : [{ running: false, dueAt: nextAt, from: nextAt, to: nextAt + limit, nextAt: null }];
  const found: Wait[] = [];
  for (let at: number | null = Math.max(nextAt, duesUntil(schedule, zone, now, BACK)[0] ?? nextAt); at !== null;) {
    const following: number | null = dueAfter(schedule, zone, at), to: number = Math.min(at + limit, following ?? Infinity);
    if (now < to) break;
    found.push({ running: false, dueAt: at, from: at, to, nextAt: following });
    at = following;
  }
  return found;
}

/** Where to go on after a pause, or after another schedule. */
export const nextFrom = ({ schedule, zone }: Pick<Job, "schedule" | "zone">, now: number) => schedule.every === "span" ? now + schedule.minutes * MINUTE : dueAfter(schedule, zone, now);

export interface Around {
  /** Since when Dorack has been there to hear a signal. */
  since: number;
  /** When somebody worked on the server, and when it could not be reached. */
  work: { from: number; to: number | null }[]; cut: { from: number; to: number | null }[];
}
const touches = (spans: Around["work"], from: number, to: number) => spans.some(span => span.from <= to && (span.to ?? Infinity) >= from);
/** Why nothing came: `cut` if the server itself may be the reason. */
export function verdict({ from, to }: Pick<Wait, "from" | "to">, { since, work, cut }: Around): "skipped" | "unknown" | "cut" | "missed" {
  return touches(work, from, to) ? "skipped" : since > from ? "unknown" : touches(cut, from, to) ? "cut" : "missed";
}
/** Whether a job whose server was away has had enough time since then. */
export function maySay({ from, grace }: { from: number; grace: number }, { since, work, cut }: Around, now: number) {
  const ends = [...work, ...cut].filter(span => (span.to ?? Infinity) >= from).map(span => span.to ?? Infinity);
  return now >= Math.max(since, from, ...ends) + grace * MINUTE;
}
