// Pipe into a disposable Compose API container with the collector disabled.
// From hours, disks and events to the reports of weeks and months, and what happens to them later.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
const { db } = await import("./dist/db/index.js");
const { diskUsage, disks, events, marks, monitoringSettings, nodes, processes, reports, usage } = await import("./dist/db/schema.js");
const { addDays, before, dayAt, dueAt, periodOf } = await import("./dist/usage/report-rules.js"), { makeReports, readReport, reportOf } = await import("./dist/usage/reports.js");
const { monitoringRoutes } = await import("./dist/routes/monitoring.js");
const { eq, inArray } = await import("drizzle-orm");
const HOUR = 3_600_000, DAY = 24 * HOUR, zone = "Asia/Seoul", key = randomUUID().slice(0, 8), started = performance.now();
const call = async (path, status = 200, method = "GET", data) => {
  const answer = await monitoringRoutes.request(path, { method, ...(data !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }) });
  assert.equal(answer.status, status, `${method} ${path}: ${answer.status}`);
  return answer.json();
};
// A Monday, two hours after the report of the week is due.
const now = dueAt(before(periodOf("week", dayAt(Date.now(), zone), zone), 1, zone)[0], 8, zone) + 2 * HOUR, week = before(periodOf("week", dayAt(now, zone), zone), 1, zone)[0], { from, to } = week;
const mine = [], add = async (name, more = {}) => {
  const [row] = await db.insert(nodes).values({ id: name + "-" + key, name, type: "vm", status: "ok", meta: { probe: { type: "system", transport: "agent" } }, ...more }).returning();
  mine.push(row.uid);
  return row;
};
const hours = async (node, first, last, of) => {
  const rows = Array.from({ length: (last - first) / HOUR }, (_, i) => ({ step: 60, nodeUid: node.uid, at: new Date(first + i * HOUR), gpu: 0, busy: 10, busyMax: 40, memory: 48, memoryMax: 55, memoryTotal: 16, disk: 50, diskTotal: 100, ...of?.(first + i * HOUR) }));
  for (let i = 0; i < rows.length; i += 2000) await db.insert(usage).values(rows.slice(i, i + 2000));
};
const event = (node, kind, start, minutes, more = {}) => db.insert(events).values({ nodeUid: node.uid, kind, startedAt: new Date(start), endedAt: minutes === null ? null : new Date(start + minutes * 60_000), facts: { name: node.name, ...more.facts }, ...(more.checkKey && { checkKey: more.checkKey }), ...(more.causes && { causes: more.causes }), ...(more.label && { label: more.label }) }).returning();
try {
  await db.insert(marks).values({ kind: "run", startedAt: new Date(from - 200 * DAY), endedAt: new Date(now) });
  const host = await add("pve", { type: "host", meta: { probe: { type: "system", transport: "agent" }, orderIdx: 2000 } }), data = await add("db", { parentId: host.id }), nas = await add("nas", { type: "host", meta: { probe: { type: "system", transport: "agent" }, orderIdx: 1000 } });
  const fresh = await add("fresh"), off = await add("off"), plain = await add("switch", { type: "switch", meta: {} }), old = await add("old", { archivedAt: new Date(to + HOUR) });
  const wednesday = from + 2 * DAY;
  await hours(host, from - 100 * DAY, now - 2 * HOUR);
  await hours(data, from - 100 * DAY, now - 2 * HOUR, at => ({ memory: at >= wednesday && at < to ? 68 : 48 }));
  await hours(nas, from - 100 * DAY, now - 2 * HOUR, at => ({ memoryTotal: at >= wednesday ? 8 : 4, memory: at >= wednesday ? 30 : 60, disk: 40 }));
  await hours(fresh, to - 2 * DAY, to);
  await hours(old, from, to);
  await db.insert(processes).values([{ nodeUid: data.uid, at: new Date(to - DAY), list: [{ name: "postgres", count: 9, cpu: 20, memory: 9e9 }, { name: "node", count: 1, cpu: 60, memory: 1e9 }] }]);
  const [backup] = await db.insert(disks).values([{ nodeUid: nas.uid, path: "/", system: true, seenAt: new Date(now) }, { nodeUid: nas.uid, path: "/backup", system: false, seenAt: new Date(now) }]).returning().then(rows => rows.filter(row => !row.system));
  await db.insert(diskUsage).values(Array.from({ length: 40 * 24 }, (_, i) => ({ diskId: backup.id, step: 60, at: new Date(to - (i + 1) * HOUR), used: 90 - (i + 1) / 24 * .3, total: 400 })));
  await db.insert(marks).values([{ nodeUid: off.uid, kind: "silent", startedAt: new Date(from - DAY), endedAt: null }, { nodeUid: nas.uid, kind: "silent", startedAt: new Date(to - 3 * DAY), endedAt: new Date(to - 3 * DAY + 5 * 60_000) }]);
  const [night] = await event(nas, "lost", to - 3 * DAY, 5, { facts: { others: [{ uid: data.uid, name: "db", program: "PostgreSQL" }], boot: to - 3 * DAY + 60_000 }, causes: [{ key: "memory", sure: false, why: [] }] });
  await event(host, "stopped", to - 2 * DAY, 490);
  await event(plain, "failed", to - DAY, 90, { checkKey: "infra", facts: { reason: { name: "timeout" } } });
  await event(host, "lost", from - 3 * DAY, 300);

  // Nothing is made before anybody said which time zone it is.
  await db.delete(monitoringSettings);
  await makeReports(now);
  assert.deepEqual((({ on, hour, zone, reports, enabled }) => ({ on, hour, zone, reports, enabled }))(await call("/reports")), { on: true, hour: 8, zone: null, reports: [], enabled: false });
  for (const wrong of [{ hour: 24 }, { hour: 1.5 }, { zone: "Mars/Olympus" }, { on: "yes" }]) await call("/settings", 400, "PATCH", { reports: wrong });
  await call("/settings", 400, "PATCH", {});
  assert.deepEqual((await call("/settings", 200, "PATCH", { reports: { zone } })).reports, { on: true, hour: 8, zone });
  assert.equal((await call("/settings")).keepDays, 365, "the other setting stays");

  await makeReports(now);
  const list = (await call("/reports")).reports, weeks = list.filter(one => one.kind === "week").map(one => one.day);
  assert.deepEqual(weeks, [0, 1, 2, 3].map(n => addDays(week.day, -7 * n)));
  assert.equal(list.filter(one => one.kind === "month").length, 1);
  const { id, count } = list.find(one => one.day === week.day && one.kind === "week"), saved = await call("/reports/" + id), report = saved.content, by = name => report.servers.find(one => one.name === name);
  assert.deepEqual([saved.kind, saved.day, saved.zone, report.eventCount, report.deaf], ["week", week.day, zone, 3, 0]);
  // As in the inventory. A switch has no usage, and what is archived by now comes last.
  assert.deepEqual(report.servers.map(one => [one.name, one.depth]), [["nas", 0], ["pve", 0], ["db", 1], ["fresh", 0], ["off", 0], ["old", 0]]);
  assert.deepEqual([by("db").cpu, by("db").mem], [{ mean: 10, max: 40, by: 0 }, { mean: 62, max: 55, by: 14 }]);
  assert.deepEqual([by("nas").disk, by("nas").mem.by, by("nas").away], [{ name: "/backup", used: 90, by: 2.1 }, null, 5 * 60_000]);
  assert.deepEqual([by("fresh").share.toFixed(2), by("fresh").mem.by, by("off").cpu, by("off").away], ["0.29", null, null, 7 * DAY]);
  assert.deepEqual(report.changes.map(one => [one.name, one.why ?? one.what]), [["nas", "full"], ["nas", "others"], ["db", "usage"], ["switch", "long"], ["nas", "total"]]);
  const [full, others, usageOf, , total] = report.changes;
  assert.ok(full.disk === "/backup" && Math.abs((full.full - to) / DAY - 33.6) < 1 && Math.abs(full.perDay - .3) < .01 && full.line.length === 31 && full.left === 40.1, JSON.stringify(full));
  assert.deepEqual([usageOf.from, usageOf.mean, usageOf.usual, usageOf.since, usageOf.top, usageOf.now.length, usageOf.before.length], [48, 62, { mean: 48, of: 4 }, wednesday, "postgres", 56, 56]);
  assert.deepEqual([total.of, total.from, total.total], ["mem", 4, 8]);
  assert.deepEqual([others.id, others.rows[0].name, others.rows[0].to - others.rows[0].from, count], [night.id, "nas", 5 * 60_000, 5]);
  assert.deepEqual(report.events.map(one => [one.name, one.kind, one.label]), [["switch", "failed", null], ["pve", "stopped", null], ["nas", "lost", null]]);
  const month = (await call("/reports/" + list.find(one => one.kind === "month").id)).content, bars = month.servers.find(one => one.name === "pve").cpu.parts;
  assert.ok(bars.length >= 4 && bars.length <= 5 && bars.every(value => value === 10));

  // It is made once. Later it stays as it was, except for what somebody says about an event.
  await call("/settings", 200, "PATCH", { reports: { zone } });
  await db.delete(usage).where(inArray(usage.nodeUid, mine));
  await makeReports(now);
  assert.deepEqual((await call("/reports/" + id)).content, report);
  await call("/events/" + night.id, 200, "PATCH", { label: "planned" });
  assert.deepEqual((await call("/reports/" + id)).content.events.map(one => one.label), [null, null, "planned"]);
  await db.delete(events).where(eq(events.id, night.id));
  assert.equal((await call("/reports/" + id)).content.events.length, 3, "a report outlives its events");

  // One that was deleted does not come back.
  await call("/reports/" + id, 200, "DELETE");
  await call("/reports/" + id, 404, "DELETE");
  await call("/reports/" + id, 404);
  await call("/settings", 200, "PATCH", { reports: { hour: 9 } });
  await makeReports(now);
  assert.ok(!(await call("/reports")).reports.some(one => one.id === id || one.kind === "week" && one.day === week.day));
  assert.equal(await readReport(id), null);

  // Not before its hour, not while it is switched off, and not from nothing.
  await db.delete(reports);
  await hours(host, from - 8 * DAY, to);
  await call("/settings", 200, "PATCH", { reports: { on: false } });
  await makeReports(now);
  assert.equal((await call("/reports")).reports.length, 0);
  await call("/settings", 200, "PATCH", { reports: { on: true, hour: 11 } });
  await makeReports(now);
  assert.deepEqual((await call("/reports")).reports.filter(one => one.kind === "week").map(one => one.day), [addDays(week.day, -7), addDays(week.day, -14)]);
  assert.equal(await reportOf(periodOf("week", "2001-01-01", zone), zone), null);
  console.log(`Reports are made, kept and removed as they should be (${Math.round(performance.now() - started)} ms).`);
} finally {
  await db.delete(reports);
  await db.delete(monitoringSettings);
  await db.delete(marks).where(eq(marks.kind, "run"));
  await db.delete(nodes).where(inArray(nodes.uid, mine));
}
process.exit(0);
