// The jobs of all servers, and what somebody is filling in for one.
import { useQuery } from "@tanstack/react-query";
import { fetchJobs, type Job, type JobInput, type Schedule } from "@/lib/data-source/api";
import { GRACE, plainGap } from "../../../../api/src/jobs/limits";

export const jobsKey = ["jobs"];
// They change with a signal, or when one does not come. The server says so.
export const useJobs = () => useQuery({ queryKey: jobsKey, queryFn: fetchJobs, refetchInterval: 60_000 });
/** Changes with every signal. */
export const signalOf = (job: Job) => [job.state, job.at, job.code, job.doneAt].join();
export const myZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Every field keeps its value while somebody looks at the other kinds. */
export interface Draft { name: string; every: Schedule["every"]; at: string; week: number; month: number | "last"; minutes: number; line: string; zone: string; grace: number }
export function draftOf(job?: Job): Draft {
  const draft: Draft = { name: job?.name ?? "", every: job?.schedule.every ?? "day", at: "03:00", week: 0, month: 1, minutes: 60, line: "", zone: job?.zone ?? myZone(), grace: job?.grace ?? GRACE.usual };
  const schedule = job?.schedule;
  if (!schedule) return draft;
  if ("at" in schedule) draft.at = schedule.at;
  if (schedule.every === "week") draft.week = schedule.on;
  if (schedule.every === "month") draft.month = schedule.on;
  if (schedule.every === "span") draft.minutes = schedule.minutes;
  if (schedule.every === "cron") draft.line = schedule.line;
  return draft;
}
export function inputOf({ name, every, at, week, month, minutes, line, zone, grace }: Draft): JobInput {
  const schedule: Schedule = every === "day" ? { every, at } : every === "week" ? { every, on: week, at } : every === "month" ? { every, on: month, at }
    : every === "span" ? { every, minutes } : { every, line: line.trim().replace(/\s+/g, " ") };
  return { name: name.trim(), schedule, zone, grace };
}

const HOUR = 60, DAY = 24 * HOUR;
export const SPANS = [5, 10, 15, 30, HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 8 * HOUR, 12 * HOUR, DAY, 2 * DAY, 3 * DAY, 7 * DAY, 14 * DAY, 30 * DAY];
const GRACES = [5, 10, 15, 30, HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 3 * DAY, GRACE.most];
/** One run has to be over before the next is due. */
export function gracesFor(schedule: Schedule) {
  const gap = plainGap(schedule);
  return gap === null ? GRACES : GRACES.filter(minutes => minutes <= gap);
}
/** Another schedule may have less time in between. */
export function changed(draft: Draft, patch: Partial<Draft>): Draft {
  const next = { ...draft, ...patch }, fits = gracesFor(inputOf(next).schedule), gap = plainGap(inputOf(next).schedule);
  return gap !== null && next.grace > gap ? { ...next, grace: fits.at(-1)! } : next;
}
