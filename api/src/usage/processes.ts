// Names and service names live only in monitoring.processes. Long-lived
// events and reports look them up at read time, even between cleanups.
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { KEEP_PROCESSES_DAYS } from "./samples.js";

const cutoff = sql`now() - make_interval(hours => ${KEEP_PROCESSES_DAYS * 24}::int)`;
export async function pruneProcesses() {
  await db.execute(sql`DELETE FROM monitoring.processes WHERE at <= ${cutoff}`);
}

type Request = { uid: string; from: number };
type Reading = { uid: string; at: number; list: unknown[] };
// The same server can occur at several different times in one page of events.
export async function beforeEvents(requests: Request[]) {
  const found = new Map<number, Reading>();
  if (!requests.length) return found;
  const wanted = requests.map(({ uid, from }, i) => sql`(${i}::int, ${uid}::uuid, ${new Date(from).toISOString()}::timestamptz)`);
  const rows = await db.execute<{ i: number; uid: string; at: string; list: unknown[] }>(sql`
    SELECT q.i, q.uid, p.at::text AS at, p.list FROM (VALUES ${sql.join(wanted, sql`, `)}) AS q(i, uid, started)
    CROSS JOIN LATERAL (
      SELECT at, list FROM monitoring.processes WHERE node_uid = q.uid AND at > ${cutoff}
        AND at BETWEEN q.started - interval '5 minutes' AND q.started ORDER BY at DESC LIMIT 1
    ) p ORDER BY q.i`);
  for (const { i, uid, at, list } of rows) found.set(i, { uid, at: Date.parse(at), list });
  return found;
}

// One query for all changes in a report, or both metrics in an AI response.
export async function busiest(requests: (Request & { of: "cpu" | "mem" })[], to: number, limit = 1) {
  const found = requests.map((): string[] => []);
  if (!requests.length) return found;
  const wanted = requests.map(({ uid, from, of }, i) =>
    sql`(${i}::int, ${uid}::uuid, ${new Date(from).toISOString()}::timestamptz, ${of === "cpu" ? "cpu" : "memory"}::text)`);
  const rows = await db.execute<{ i: number; name: string }>(sql`
    SELECT q.i, ranked.name FROM (VALUES ${sql.join(wanted, sql`, `)}) AS q(i, uid, since, metric)
    CROSS JOIN LATERAL (
      SELECT left(p->>'name', 64) AS name, sum((p->>q.metric)::float8) AS total
      FROM monitoring.processes, jsonb_array_elements(list) p
      WHERE node_uid = q.uid AND at > ${cutoff} AND at >= q.since AND at < ${new Date(to).toISOString()}::timestamptz
      GROUP BY 1 ORDER BY total DESC NULLS LAST, name LIMIT ${limit}
    ) ranked ORDER BY q.i, ranked.total DESC NULLS LAST, ranked.name`);
  for (const { i, name } of rows) if (name) found[i].push(name);
  return found;
}
