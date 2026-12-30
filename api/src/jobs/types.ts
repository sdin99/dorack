// What the app and the server both know of a job.

export type Schedule =
  | { every: "day"; at: string }
  /** 0 is Sunday. */
  | { every: "week"; on: number; at: string }
  | { every: "month"; on: number | "last"; at: string }
  /** So many minutes after the last one ended. */
  | { every: "span"; minutes: number }
  | { every: "cron"; line: string };

/** `skipped` was due while somebody worked on the server, or while the job was paused. */
export type RunState = "running" | "ok" | "failed" | "missed" | "unknown" | "skipped";
export type JobState = "waiting" | "paused" | "maintenance" | Exclude<RunState, "skipped">;

export interface JobView {
  id: string; nodeUid: string; nodeId: string; nodeName: string;
  name: string; schedule: Schedule; zone: string;
  /** The minutes after it was due in which it has to be completed. */
  grace: number;
  state: JobState;
  /** When it got to be so. */
  at: number | null;
  /** The exit code of a run that failed. */
  code: number | null;
  /** How long the last run took, in milliseconds. Null where it did not say when it began. */
  took: number | null;
  /** When the run was due that the state is about. */
  dueAt: number | null;
  /** The last time it was completed, and the next time it is due. */
  doneAt: number | null; nextAt: number | null;
  /** Since when people should look at it. A completion ends that. */
  troubleSince: number | null;
}
export interface RunView { id: string; dueAt: number | null; startedAt: number | null; endedAt: number | null; state: RunState; code: number | null }
