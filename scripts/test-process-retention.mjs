// Run in a migrated, disposable API container before the collector starts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "./dist/db/index.js";
import { keepMinutes } from "./dist/usage/keep-minutes.js";
import { busiest, pruneProcesses } from "./dist/usage/processes.js";
import { eventDetail, eventsAbout } from "./dist/usage/search.js";
import { readReport } from "./dist/usage/reports.js";
import { dayAt, periodOf } from "./dist/usage/report-rules.js";

assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
const { agents, events, nodes, processes, reports, usage } = schema;
const hour = 3600_000, day = 24 * hour, now = Date.now(), old = now - 9 * day, recent = now - hour;
const [node] = await db.insert(nodes).values({ id: randomUUID(), name: "demo", type: "vm" }).returning();
const uid = node.uid, name = node.name;
const insertSample = (at, task, cpu) => db.insert(processes).values({ nodeUid: uid, at: new Date(at),
  list: [{ name: task, service: task, count: 1, cpu, memory: 100 }] });
let reportId;
try {
  await insertSample(old, "old-task", 99);
  await insertSample(recent, "recent-task", 10);
  const lost = at => ({ nodeUid: uid, kind: "lost", facts: { name }, startedAt: new Date(at), endedAt: new Date(at + 60_000) });
  const kept = { servers: [{ uid, name }], spans: [{ from: old, lines: [{ uid, key: "cpu", v: [99] }] }] };
  const [past, fresh] = await db.insert(events).values([
    { ...lost(old), keptUntil: new Date(old + hour), kept: { ...kept, processes: [{ uid, at: old, list: [{ name: "old-task" }] }] } },
    lost(recent),
  ]).returning();
  await db.insert(usage).values({ nodeUid: uid, at: new Date(Math.floor(recent / 60_000) * 60_000), step: 1, gpu: 0, busy: 10 });
  await keepMinutes(now);
  const [copy] = await db.select().from(events).where(eq(events.id, fresh.id));
  assert.ok(copy.kept && !("processes" in copy.kept));
  assert.equal((await eventDetail(fresh.id)).kept.processes[0].list[0].name, "recent-task");
  assert.equal((await eventDetail(past.id)).kept.processes, undefined);
  const history = allowed => eventsAbout([uid], old - hour, now, 10, 0, allowed);
  assert.deepEqual((await history(false)).map(e => e.processes), [undefined, undefined]);
  const visible = await history(true);
  assert.equal(visible[0].processes[0].list[0].name, "recent-task");
  assert.equal(visible[1].processes, undefined);
  // Even before the next purge, an interval spanning both ages only sees the fresh part.
  assert.deepEqual(await busiest([{ uid, from: old, of: "cpu" }], now, 3), [["recent-task"]]);

  const [agent] = await db.insert(agents).values({ nodeUid: uid, publicKey: randomUUID(),
    report: { version: "demo", processes: { state: "on", top: [{ name: "old-task" }] } } }).returning();
  const week = periodOf("week", dayAt(old, "UTC"), "UTC");
  const changes = [{ uid, name, what: "usage", of: "cpu", from: 10, mean: 60, since: null }, { uid, name, what: "total", of: "mem", from: 4, total: 8 }];
  const [report] = await db.insert(reports).values({ kind: "week", day: week.day, zone: "UTC", madeAt: new Date(),
    content: { events: [], servers: [], changes: [{ ...changes[0], top: "old-task" }, changes[1]] } }).returning();
  reportId = report.id;
  assert.deepEqual((await readReport(reportId)).content.changes, changes);

  // Apply the upgrade to old-format rows. Readings, order and collection settings survive.
  const migration = await readFile("./dist/db/migrations/0030_process_retention.sql", "utf8");
  await db.transaction(async tx => {
    for (const statement of migration.split("--> statement-breakpoint")) await tx.execute(sql.raw(statement));
  });
  const row = async (table, id) => (await db.select().from(table).where(eq(table.id, id)))[0];
  assert.deepEqual((await row(events, past.id)).kept, kept);
  assert.deepEqual((await row(agents, agent.id)).report, { version: "demo", processes: { state: "on" } });
  assert.deepEqual((await row(reports, reportId)).content.changes, changes);
  const samples = () => db.select().from(processes).where(eq(processes.nodeUid, uid));
  assert.equal((await samples()).length, 1);
  await insertSample(old, "late-task", 80);
  await pruneProcesses();
  assert.deepEqual((await samples()).map(row => row.list[0].name), ["recent-task"]);
  console.log("ok: process retention on upgrade, between cleanups and with collection off");
} finally {
  if (reportId) await db.delete(reports).where(eq(reports.id, reportId));
  await db.delete(nodes).where(eq(nodes.uid, uid));
  await db.$client.end();
}
