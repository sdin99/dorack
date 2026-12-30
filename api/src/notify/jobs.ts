// Who hears of which job. What there is to say is decided in jobs/, and the
// messages are sent by runtime.ts.

import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { channels, jobDeliveries, jobRuns, jobs, nodes } from "../db/schema.js";
import { notAtWork } from "./disks.js";
import { wanted } from "./message.js";
import { getsOf } from "./send.js";

/** Everybody who wants to know, also a channel that is only new. */
export async function announceJobs() {
  const open = await db.select({ id: jobRuns.id, tags: nodes.tags, told: sql<string[]>`ARRAY(SELECT channel_id FROM monitoring.job_deliveries d WHERE d.run_id = ${jobRuns.id})` })
    .from(jobRuns).innerJoin(jobs, eq(jobs.id, jobRuns.jobId)).innerJoin(nodes, eq(nodes.uid, jobs.nodeUid)).where(and(eq(jobRuns.trouble, "open"), isNull(nodes.archivedAt), notAtWork));
  if (!open.length) return;
  const people = (await db.select().from(channels)).filter(channel => getsOf(channel).includes("jobs"));
  const rows = open.flatMap(({ id, tags, told }) => people.filter(channel => !told.includes(channel.id) && wanted(channel, { tags })).map(channel => ({ runId: id, channelId: channel.id })));
  if (rows.length) await db.insert(jobDeliveries).values(rows).onConflictDoNothing();
}

/** What a channel has still to hear. */
export const waitingJobs = () => db.select({ channel: channels, delivery: jobDeliveries, run: jobRuns, job: { id: jobs.id, name: jobs.name, zone: jobs.zone, grace: jobs.grace },
  node: { id: nodes.id, uid: nodes.uid, name: nodes.name, tags: nodes.tags } }).from(jobDeliveries)
  .innerJoin(channels, eq(channels.id, jobDeliveries.channelId)).innerJoin(jobRuns, eq(jobRuns.id, jobDeliveries.runId)).innerJoin(jobs, eq(jobs.id, jobRuns.jobId)).innerJoin(nodes, eq(nodes.uid, jobs.nodeUid))
  .where(and(isNull(nodes.archivedAt), notAtWork, or(isNull(jobDeliveries.openedSentAt), and(isNull(jobDeliveries.closedSentAt), isNotNull(jobRuns.closedAt))), or(isNull(channels.nextTryAt), sql`${channels.nextTryAt} <= now()`)))
  .orderBy(jobRuns.openedAt, jobRuns.position);
export type JobWaiting = Awaited<ReturnType<typeof waitingJobs>>[number];

/** What one channel was told, or is to be told, of a run. */
export const ofRun = (channelId: string, runId: string) => and(eq(jobDeliveries.channelId, channelId), eq(jobDeliveries.runId, runId));
