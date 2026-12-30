// What the app shows of the jobs.

import { desc, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { jobRuns } from "../db/schema.js";
import type { JobView, RunState, RunView, Schedule } from "./types.js";

interface Row extends Record<string, unknown> {
  id: string; uid: string; node: string; node_name: string; name: string; schedule: Schedule; zone: string; grace: number;
  paused: string | null; first: string | null; next: string | null; work: boolean;
  state: RunState | null; code: string | null; due: string | null; started: string | null; ended: string | null;
  told: RunState | null; told_code: string | null; told_due: string | null; since: string | null; done: string | null;
}
const time = (at: string | null) => at === null ? null : Date.parse(at), number = (value: string | null) => value === null ? null : Number(value);

export async function viewJobs(): Promise<JobView[]> {
  const rows = await db.execute<Row>(sql`
    SELECT j.id, j.node_uid AS uid, n.id AS node, n.name AS node_name, j.name, j.schedule, j.zone, j.grace,
      j.paused_at::text AS paused, j.first_at::text AS first, j.next_at::text AS next, coalesce(jsonb_typeof(n.meta->'maintenance') = 'object', false) AS work,
      last.state, last.code::text AS code, last.due_at::text AS due, last.started_at::text AS started, last.ended_at::text AS ended,
      told.state AS told, told.code::text AS told_code, told.due_at::text AS told_due, told.since::text AS since, done.at::text AS done
    FROM monitoring.jobs j JOIN inventory.nodes n ON n.uid = j.node_uid AND n.archived_at IS NULL
    -- One that was not expected to run says nothing about the job.
    LEFT JOIN LATERAL (SELECT * FROM monitoring.job_runs r WHERE r.job_id = j.id AND r.state <> 'skipped' ORDER BY r.position DESC LIMIT 1) last ON true
    LEFT JOIN LATERAL (SELECT * FROM monitoring.job_runs r WHERE r.job_id = j.id AND r.trouble = 'open' LIMIT 1) told ON true
    LEFT JOIN LATERAL (SELECT max(r.ended_at) AS at FROM monitoring.job_runs r WHERE r.job_id = j.id AND r.state = 'ok') done ON true
    ORDER BY n.name, j.name, j.id`);
  return rows.map(row => {
    const own = { id: row.id, nodeUid: row.uid, nodeId: row.node, nodeName: row.node_name, name: row.name, schedule: row.schedule, zone: row.zone, grace: row.grace,
      doneAt: time(row.done), nextAt: time(row.next), troubleSince: time(row.since) };
    // What went wrong counts until it is completed, whatever came after it.
    const told = row.told !== null && (row.state === "running" || row.state === "unknown"), code = number(told ? row.told_code : row.code), dueAt = time(told ? row.told_due : row.due);
    if (row.paused) return { ...own, state: "paused", at: time(row.paused), code: null, took: null, dueAt: null };
    if (row.work) return { ...own, state: "maintenance", at: null, code: null, took: null, dueAt: null };
    if (!row.first || !row.state) return { ...own, state: "waiting", at: null, code: null, took: null, dueAt: null };
    const state = (told ? row.told : row.state) as Exclude<RunState, "skipped">;
    const began = time(row.started), ended = time(row.ended);
    return { ...own, state, code, dueAt, took: told || began === null || ended === null ? null : ended - began, at: told ? own.troubleSince : state === "running" ? began : state === "missed" ? own.troubleSince ?? dueAt : ended ?? dueAt };
  });
}

/** The latest first. */
export async function viewRuns(jobId: string): Promise<RunView[]> {
  const rows = await db.select().from(jobRuns).where(eq(jobRuns.jobId, jobId)).orderBy(desc(jobRuns.position)), at = (date: Date | null) => date?.getTime() ?? null;
  return rows.map(row => ({ id: row.id, dueAt: at(row.dueAt), startedAt: at(row.startedAt), endedAt: at(row.endedAt), state: row.state, code: row.code }));
}
