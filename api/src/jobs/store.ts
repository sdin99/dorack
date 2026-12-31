// Writes down what the jobs say, and what it means that one says nothing. The
// rules are in rules.ts, and who is told is decided in notify/jobs.ts.

import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, desc, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { events, jobDeliveries, jobRuns, jobs, nodes } from "../db/schema.js";
import { emitEvent } from "../events.js";
import type { Tx } from "../lib/software-links.js";
import { stamp } from "../usage/keep-minutes.js";
import { maySay, nextFrom, overdue, receive, verdict, type Around, type Job, type Run, type Signal } from "./rules.js";
import type { Schedule } from "./types.js";

export const JOBS_PER_NODE = 20, JOBS = 200, RUNS = 100;
export type JobRow = typeof jobs.$inferSelect;
export type RunRow = typeof jobRuns.$inferSelect;

// ── The address ──────────────────────────────────────────────────────
// Easy to select with two clicks, and nobody has to read it out.
const LETTERS = "abcdefghijkmnpqrstuvwxyz23456789", SIZE = 26;
export const newKey = () => Array.from(randomBytes(SIZE), byte => LETTERS[byte & 31]).join("");
const KEY = new RegExp(`^[${LETTERS}]{${SIZE}}$`);
/** Null for what cannot be one. */
export const keyHash = (key: string) => KEY.test(key) ? createHash("sha256").update(key).digest("hex") : null;

// ── Rows and rules ───────────────────────────────────────────────────
const time = (at: Date | null) => at?.getTime() ?? null, date = (at: number | null) => at === null ? null : new Date(at);
const ruled = (row: JobRow): Job => ({ schedule: row.schedule, zone: row.zone, grace: row.grace, setAt: row.setAt.getTime(), paused: !!row.pausedAt, firstAt: time(row.firstAt), nextAt: time(row.nextAt) });
const ran = (row: RunRow): Run => ({ dueAt: time(row.dueAt), deadlineAt: time(row.deadlineAt), startedAt: time(row.startedAt), endedAt: time(row.endedAt), state: row.state, code: row.code });
const saved = (run: Run) => ({ dueAt: date(run.dueAt), deadlineAt: date(run.deadlineAt), startedAt: date(run.startedAt), endedAt: date(run.endedAt), state: run.state, code: run.code });
const same = (a: Date | null, b: number | null) => time(a) === b;

const latestOf = async (tx: Tx, jobId: string): Promise<RunRow | undefined> => (await tx.select().from(jobRuns).where(eq(jobRuns.jobId, jobId)).orderBy(desc(jobRuns.position)).limit(1))[0];
const troubleOf = async (tx: Tx, jobId: string): Promise<RunRow | undefined> => (await tx.select().from(jobRuns).where(and(eq(jobRuns.jobId, jobId), inArray(jobRuns.trouble, ["held", "open"]))))[0];
/** The latest one that was due, and not one by hand. */
const dueOf = async (tx: Tx, jobId: string): Promise<RunRow | undefined> => (await tx.select().from(jobRuns).where(and(eq(jobRuns.jobId, jobId), isNotNull(jobRuns.dueAt))).orderBy(desc(jobRuns.position)).limit(1))[0];
type Lab = Pick<typeof nodes.$inferSelect, "uid" | "name" | "meta" | "archivedAt">;
const nodeOf = async (tx: Tx, uid: string): Promise<Lab> => (await tx.select({ uid: nodes.uid, name: nodes.name, meta: nodes.meta, archivedAt: nodes.archivedAt }).from(nodes).where(eq(nodes.uid, uid)))[0];

/** The last ones stay, the last one that was completed, and those that people are still to be told of. */
const thin = (tx: Tx, jobId: string) => tx.execute(sql`DELETE FROM monitoring.job_runs WHERE job_id = ${jobId}
  AND position <= (SELECT position FROM monitoring.job_runs WHERE job_id = ${jobId} ORDER BY position DESC OFFSET ${RUNS} LIMIT 1)
  AND position <> coalesce((SELECT max(position) FROM monitoring.job_runs WHERE job_id = ${jobId} AND state = 'ok'), 0)
  AND (trouble IS NULL OR trouble = 'closed' AND closed_at < now() - interval '2 days')`);

// ── What people are told of ──────────────────────────────────────────
/** From now on it is news. What an earlier run was held for is news of this one. */
async function open(tx: Tx, job: JobRow, run: RunRow, node: Lab, since: number, now: number) {
  const other = await troubleOf(tx, job.id);
  if (other?.trouble === "open") {
    // Nothing was heard of it, and now it is known that it failed.
    if (other.id === run.id && run.state === "failed" && run.eventId) await tx.update(events).set(eventOf(job, run, node)).where(eq(events.id, run.eventId));
    return;
  }
  if (other && other.id !== run.id) await tx.update(jobRuns).set({ trouble: null, since: null }).where(eq(jobRuns.id, other.id));
  await tx.update(jobRuns).set({ trouble: "open", since: new Date(since), openedAt: new Date(now), eventId: await record(tx, job, run, node, since) }).where(eq(jobRuns.id, run.id));
}

function eventOf(job: JobRow, run: RunRow, node: Lab) {
  const failed = run.state === "failed";
  return { kind: failed ? "jobFailed" as const : "jobMissed" as const, facts: { name: node.name, program: job.name,
    ...(failed ? run.code !== null && { reason: { name: "exit", value: String(run.code) } } : { due: time(run.dueAt ?? run.startedAt)!, grace: job.grace }) } };
}
const record = async (tx: Tx, job: JobRow, run: RunRow, node: Lab, since: number) =>
  (await tx.insert(events).values({ nodeUid: job.nodeUid, checkKey: "job:" + job.id, startedAt: new Date(since), ...eventOf(job, run, node) }).returning({ id: events.id }))[0].id;

/** `quiet`, if it is not because a run was completed. */
async function close(tx: Tx, jobId: string, now: number, quiet = false) {
  const run = await troubleOf(tx, jobId), at = new Date(now);
  if (!run) return;
  if (run.trouble === "held") return void await tx.update(jobRuns).set({ trouble: null, since: null }).where(eq(jobRuns.id, run.id));
  await tx.update(jobRuns).set({ trouble: "closed", closedAt: at }).where(eq(jobRuns.id, run.id));
  if (run.eventId) await tx.update(events).set({ endedAt: sql`greatest(${events.startedAt}, ${stamp(now)})` }).where(eq(events.id, run.eventId));
  if (quiet) await tx.update(jobDeliveries).set({ openedSentAt: sql`coalesce(opened_sent_at, ${stamp(now)})`, closedSentAt: at }).where(eq(jobDeliveries.runId, run.id));
}

// ── A signal ─────────────────────────────────────────────────────────
/** False if there is no such address. `watching` is off where Dorack was told to check nothing. */
export async function heard(hash: string, signal: Signal, now = Date.now(), watching = true): Promise<boolean> {
  const found = await db.transaction(async tx => {
    const [job] = await tx.select().from(jobs).where(eq(jobs.keyHash, hash)).for("update");
    if (!job) return false;
    const node = await nodeOf(tx, job.nodeUid);
    if (node.archivedAt) return false;
    const last = await latestOf(tx, job.id), due = await dueOf(tx, job.id), got = receive(ruled(job), last ? ran(last) : null, signal, now, due ? ran(due) : null);
    if (!got) return true;
    if (got.left) await tx.update(jobRuns).set({ state: "missed", deadlineAt: null }).where(eq(jobRuns.id, last!.id));
    if (got.freed) await tx.update(jobRuns).set({ dueAt: null }).where(eq(jobRuns.id, due!.id));
    const [run] = got.same ? await tx.update(jobRuns).set(saved(got.run)).where(eq(jobRuns.id, last!.id)).returning() : await tx.insert(jobRuns).values({ jobId: job.id, ...saved(got.run) }).returning();
    if (!job.firstAt || !same(job.nextAt, got.nextAt)) await tx.update(jobs).set({ firstAt: job.firstAt ?? new Date(now), nextAt: date(got.nextAt) }).where(eq(jobs.id, job.id));
    if (run.state === "ok") await close(tx, job.id, now);
    // Whoever works on the server, or paused the job, knows.
    else if (run.state === "failed" && watching && !job.pausedAt && !node.meta.maintenance) await open(tx, job, run, node, now, now);
    if (!got.same) await thin(tx, job.id);
    return true;
  });
  if (found) emitEvent({ type: "jobs.changed" });
  return found;
}

// ── No signal ────────────────────────────────────────────────────────
/** What was going on with the server, or with what it runs on, since then. */
async function aroundOf(tx: Tx, uid: string, from: number, since: number): Promise<Around> {
  const rows = await tx.execute<{ work: boolean; from: string; to: string | null }>(sql`
    WITH RECURSIVE up AS (SELECT uid, parent_id, 0 AS n FROM inventory.nodes WHERE uid = ${uid}
      UNION ALL SELECT p.uid, p.parent_id, up.n + 1 FROM up JOIN inventory.nodes p ON p.id = up.parent_id WHERE up.n < 20)
    SELECT kind = 'maintenance' AS work, started_at::text AS "from", ended_at::text AS "to" FROM monitoring.marks
      -- An agent that somebody stopped says nothing about its server.
      WHERE node_uid IN (SELECT uid FROM up) AND (kind = 'maintenance' OR kind = 'silent' AND cause IS DISTINCT FROM 'agent') AND (ended_at IS NULL OR ended_at >= ${stamp(from)})
    UNION ALL SELECT false, (created_at AT TIME ZONE 'UTC')::text, closed_at::text FROM monitoring.alerts
      WHERE node_uid IN (SELECT uid FROM up) AND event_kind = 'opened' AND check_key = 'infra' AND (closed_at IS NULL OR closed_at >= ${stamp(from)})
    UNION ALL SELECT true, now()::text, NULL FROM inventory.nodes WHERE uid IN (SELECT uid FROM up) AND jsonb_typeof(meta->'maintenance') = 'object'`);
  const spans = (work: boolean) => rows.filter(row => row.work === work).map(row => ({ from: Date.parse(row.from), to: row.to === null ? null : Date.parse(row.to) }));
  return { since, work: spans(true), cut: spans(false) };
}

/** Looks at every job once. `since` says how long Dorack has been listening. */
export async function lookAtJobs(since: number, now = Date.now()) {
  const all = await db.select({ job: jobs, archivedAt: nodes.archivedAt }).from(jobs).innerJoin(nodes, eq(nodes.uid, jobs.nodeUid));
  if (!all.length) return;
  const last = new Map((await db.selectDistinctOn([jobRuns.jobId]).from(jobRuns).orderBy(jobRuns.jobId, desc(jobRuns.position))).map(run => [run.jobId, run]));
  const trouble = new Map((await db.select({ jobId: jobRuns.jobId, trouble: jobRuns.trouble, eventId: jobRuns.eventId }).from(jobRuns).where(inArray(jobRuns.trouble, ["held", "open"]))).map(run => [run.jobId, run]));
  let changed = false;
  for (const { job, archivedAt } of all) {
    const run = last.get(job.id), told = trouble.get(job.id);
    const due = archivedAt || job.pausedAt ? !!job.nextAt || !!told || !!archivedAt && run?.state === "running"
      : !!job.firstAt && (told && !told.eventId || !job.nextAt && !waitsForEnd(job, run, !!told) || overdue(ruled(job), run ? ran(run) : null, now).length > 0);
    if (due) changed = await db.transaction(tx => lookAt(tx, job.id, since, now)) || changed;
  }
  if (changed) emitEvent({ type: "jobs.changed" });
}

/** Whether the next time only follows from a signal: it is counted from the end of the last run. */
const waitsForEnd = (job: JobRow, last: RunRow | undefined, troubled: boolean) => job.schedule.every === "span" && (last?.state === "running" || last?.state === "missed" && troubled);

async function lookAt(tx: Tx, id: string, since: number, now: number): Promise<boolean> {
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, id)).for("update");
  if (!job) return false;
  const node = await nodeOf(tx, job.nodeUid);
  if (node.archivedAt || job.pausedAt) {
    await rest(tx, job, now);
    return true;
  }
  let changed = false, last = await latestOf(tx, id);
  const start = job.nextAt?.getTime() ?? null, state = ruled(job);
  for (let round = 0; round < 3; round++) {
    const waits = overdue(state, last ? ran(last) : null, now);
    if (!waits.length) break;
    const around = await aroundOf(tx, job.nodeUid, waits[0].from, since);
    for (const wait of waits) {
      const why = verdict(wait, around), run = { state: why === "cut" ? "missed" as const : why, deadlineAt: null };
      [last] = wait.running ? await tx.update(jobRuns).set(run).where(eq(jobRuns.id, last!.id)).returning() : await tx.insert(jobRuns).values({ jobId: id, dueAt: date(wait.dueAt), ...run }).returning();
      if (why === "missed") await open(tx, job, last, node, wait.to, now);
      // The server itself was away, and people hear of that. It gets time to make up for it.
      else if (why === "cut" && !await troubleOf(tx, id)) await tx.update(jobRuns).set({ trouble: "held", since: new Date(wait.to) }).where(eq(jobRuns.id, last.id));
      state.nextAt = wait.nextAt;
      changed = true;
    }
  }
  const told = await troubleOf(tx, id);
  if (told?.trouble === "held") {
    const from = (told.dueAt ?? told.startedAt ?? told.since)!.getTime(), around = await aroundOf(tx, job.nodeUid, from, since);
    if (maySay({ from, grace: job.grace }, around, now)) {
      await open(tx, job, told, node, told.since!.getTime(), now);
      changed = true;
    }
  }
  // An older version of Dorack, that was back for a while, threw it away.
  else if (told && !told.eventId) await tx.update(jobRuns).set({ eventId: await record(tx, job, told, node, told.since!.getTime()) }).where(eq(jobRuns.id, told.id));
  if (state.nextAt === null && !waitsForEnd(job, last, !!told)) state.nextAt = nextFrom(state, now);
  if (state.nextAt !== start) await tx.update(jobs).set({ nextAt: date(state.nextAt) }).where(eq(jobs.id, id));
  if (changed) await thin(tx, id);
  return changed;
}

/** Nothing is expected of it for now, and what it was told for is over. */
async function rest(tx: Tx, job: JobRow, now: number) {
  await close(tx, job.id, now, true);
  await tx.update(jobRuns).set({ state: "skipped", deadlineAt: null }).where(and(eq(jobRuns.jobId, job.id), eq(jobRuns.state, "running")));
  if (job.nextAt) await tx.update(jobs).set({ nextAt: null }).where(eq(jobs.id, job.id));
}

// ── What a person does with it ───────────────────────────────────────
export interface JobInput { name: string; schedule: Schedule; zone: string; grace: number }
export type Refused = "node" | "nodeLimit" | "limit" | "missing";

export async function addJob(nodeId: string, input: JobInput): Promise<{ id: string; key: string } | { error: Refused }> {
  const key = newKey(), made = await db.transaction(async tx => {
    // One at a time, so that two at once cannot pass the limit.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('dorack:jobs'))`);
    const [node] = await tx.select({ uid: nodes.uid }).from(nodes).where(and(eq(nodes.id, nodeId), isNull(nodes.archivedAt)));
    if (!node) return { error: "node" as const };
    const [count] = await tx.execute<{ all: number; own: number }>(sql`SELECT count(*)::int AS "all", (count(*) FILTER (WHERE node_uid = ${node.uid}))::int AS own FROM monitoring.jobs`);
    if (count.own >= JOBS_PER_NODE) return { error: "nodeLimit" as const };
    if (count.all >= JOBS) return { error: "limit" as const };
    const [row] = await tx.insert(jobs).values({ nodeUid: node.uid, ...input, keyHash: keyHash(key)! }).returning({ id: jobs.id });
    return row;
  });
  if ("error" in made) return made;
  emitEvent({ type: "jobs.changed" });
  return { id: made.id, key };
}

/** `was` is what the person who changes it had in front of them. When it is another one by now, nothing is changed. */
export async function changeJob(id: string, { paused, ...input }: Partial<JobInput> & { paused?: boolean }, was?: Partial<JobInput>, now = Date.now()): Promise<"done" | "missing" | "changed"> {
  const found = await db.transaction(async tx => {
    const [job] = await tx.select().from(jobs).where(eq(jobs.id, id)).for("update");
    if (!job) return "missing";
    if (was && (Object.keys(was) as (keyof JobInput)[]).some(key => !isDeepStrictEqual(was[key], job[key]))) return "changed";
    const other = (["schedule", "zone", "grace"] as const).some(key => input[key] !== undefined && !isDeepStrictEqual(input[key], job[key]));
    const rested = paused ?? !!job.pausedAt, set = { ...input, ...(other && { setAt: new Date(now) }), ...(paused !== undefined && { pausedAt: paused ? job.pausedAt ?? new Date(now) : null }) };
    const [row] = Object.keys(set).length ? await tx.update(jobs).set(set).where(eq(jobs.id, id)).returning() : [job];
    if (rested) await rest(tx, row, now);
    else if ((other || job.pausedAt) && row.firstAt) {
      // It goes on from now, by the times that count from now on. What began before the pause and never ended is not late.
      if (job.pausedAt) await tx.update(jobRuns).set({ state: "skipped", deadlineAt: null }).where(and(eq(jobRuns.jobId, id), eq(jobRuns.state, "running"), lte(jobRuns.deadlineAt, new Date(now))));
      await tx.update(jobs).set({ nextAt: date(nextFrom(ruled(row), now)) }).where(eq(jobs.id, id));
    }
    // What it is called is also what its events say.
    if (input.name && input.name !== job.name) await tx.execute(sql`UPDATE monitoring.events SET facts = facts || jsonb_build_object('program', ${input.name}::text) WHERE check_key = ${"job:" + id}`);
    return "done";
  });
  if (found === "done") emitEvent({ type: "jobs.changed" });
  return found;
}

/** The old address stops working at once. */
export async function renewKey(id: string): Promise<string | null> {
  const key = newKey(), [row] = await db.update(jobs).set({ keyHash: keyHash(key)! }).where(eq(jobs.id, id)).returning({ id: jobs.id });
  if (row) emitEvent({ type: "jobs.changed" });
  return row ? key : null;
}

/** What happened stays in the records. */
export const jobName = async (id: string) => (await db.select({ name: jobs.name }).from(jobs).where(eq(jobs.id, id)))[0]?.name ?? null;
export async function removeJob(id: string, now = Date.now()): Promise<boolean> {
  const gone = await db.transaction(async tx => {
    const [job] = await tx.select().from(jobs).where(eq(jobs.id, id)).for("update");
    if (!job) return false;
    await close(tx, id, now, true);
    await tx.delete(jobs).where(eq(jobs.id, id));
    return true;
  });
  if (gone) emitEvent({ type: "jobs.changed" });
  return gone;
}
