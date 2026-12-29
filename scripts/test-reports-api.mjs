// Pipe into a disposable Compose API container with the collector disabled.
// From hours, disks and events to the reports of weeks and months, and what happens to them later.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
const { db } = await import("./dist/db/index.js");
const { channels, diskUsage, disks, events, marks, monitoringSettings, nodes, notifySettings, processes, reportDeliveries, reports, usage } = await import("./dist/db/schema.js");
const { addDays, before, dayAt, dueAt, periodOf } = await import("./dist/usage/report-rules.js"), { makeReports, readReport, reportOf } = await import("./dist/usage/reports.js");
const { monitoringRoutes } = await import("./dist/routes/monitoring.js"), { notificationsRoutes } = await import("./dist/routes/notifications.js"), { sendReports } = await import("./dist/notify/runtime.js");
const { eq, inArray } = await import("drizzle-orm");
const HOUR = 3_600_000, DAY = 24 * HOUR, zone = "Asia/Seoul", key = randomUUID().slice(0, 8), started = performance.now();
const call = async (path, status = 200, method = "GET", data, routes = monitoringRoutes) => {
  const answer = await routes.request(path, { method, ...(data !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }) });
  assert.equal(answer.status, status, `${method} ${path}: ${answer.status}`);
  return answer.json();
};
// A Monday, two hours after the report of the week is due.
const now = dueAt(before(periodOf("week", dayAt(Date.now(), zone), zone), 1, zone)[0], 8, zone) + 2 * HOUR, week = before(periodOf("week", dayAt(now, zone), zone), 1, zone)[0], { from, to } = week;
// A mail server that takes everything, unless it is busy.
const smtp = await new Promise(ready => {
  const mails = [], open = new Set(), text = (body, type) => Buffer.from(body.match(new RegExp(`Content-Type: text/${type}[^]*?\n\n([^]*?)\n--`))[1], "base64").toString();
  const server = createServer(socket => {
    const say = line => socket.write(line + "\r\n");
    let rest = "", body = null, to = "";
    open.add(socket);
    socket.on("error", () => {}).on("data", chunk => {
      rest += chunk;
      for (let at; (at = rest.indexOf("\r\n")) >= 0;) {
        const line = rest.slice(0, at), verb = line.toUpperCase().split(/[\s:]/)[0];
        rest = rest.slice(at + 2);
        if (body !== null && line !== ".") { body += line + "\n"; continue; }
        if (body !== null) {
          const raw = body;
          mails.push({ to, id: raw.match(/^Message-ID:\s+(\S+)$/mi)[1], text: /base64/.test(raw) ? text(raw, "plain") : raw });
          body = null; say("250 taken"); continue;
        }
        if (verb === "RCPT") to = line.match(/<(.*)>/)[1];
        if (verb === "DATA") body = "";
        say(verb === "MAIL" && made.busy ? "451 later" : { DATA: "354 go on", QUIT: "221 bye" }[verb] ?? "250 ok");
      }
    });
    say("220 mail.example.com ESMTP");
  }), made = { mails, busy: false, close: () => { for (const one of open) one.destroy(); server.close(); } };
  server.listen(0, "127.0.0.1", () => ready(Object.assign(made, { port: server.address().port })));
});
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
  await db.insert(processes).values([{ nodeUid: data.uid, at: new Date(to - 1000), list: [{ name: "postgres", count: 9, cpu: 20, memory: 9e9 }, { name: "node", count: 1, cpu: 60, memory: 1e9 }] }]);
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
  assert.ok(!JSON.stringify((await db.select().from(reports).where(eq(reports.id, id)))[0].content).includes('"top":'));
  assert.ok(!(await readReport(id, () => false)).content.changes.some(change => change.top));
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

  // ── By mail ──
  const post = (path, data, status = 200, method = "POST") => call(path, status, method, data, notificationsRoutes);
  const account = { address: "alerts@example.com", host: "127.0.0.1", port: smtp.port, security: "none" }, readers = ["ada@example.com"];
  const plainOne = await post("/", { kind: "mail", name: "alerts alone", lang: "ko", tags: null, account, to: readers, zone }, 201);
  assert.deepEqual([plainOne.gets, (await db.select().from(channels))[0].gets], [["alerts"], null], "as before, unless somebody says so");
  for (const gets of [[], ["day"], "week", null]) assert.equal((await post("/" + plainOne.id, { kind: "mail", name: "x", lang: "ko", tags: null, gets }, 400, "PATCH")).error, "gets");
  assert.equal((await post("/", { kind: "ntfy", name: "x", lang: "ko", tags: null, gets: ["week"], address: "http://127.0.0.1:9", topic: "x" }, 400)).error, "gets");
  await db.delete(monitoringSettings);
  const all = await post("/", { kind: "mail", name: "reports", lang: "ko", tags: null, gets: ["month", "week"], to: readers, zone }, 201);
  const some = await post("/", { kind: "mail", name: "tagged", lang: "en", tags: ["home"], gets: ["alerts", "week"], to: ["lin@example.com"], zone: "Europe/Paris" }, 201), none = await post("/", { kind: "mail", name: "nothing", lang: "en", tags: ["nobody"], gets: ["week"], to: readers, zone }, 201);
  assert.deepEqual([all.gets, (await call("/reports")).zone], [["week", "month"], zone], "the first mail says which time zone it is, a later one does not change it");
  assert.deepEqual((await call("/", 200, "GET", undefined, notificationsRoutes)).reports, { on: true, hour: 8 });
  await db.update(nodes).set({ tags: ["home"] }).where(eq(nodes.uid, host.uid));

  const deliveries = async () => (await db.select().from(reportDeliveries)).map(row => [names[row.channelId], !!row.sentAt]).sort(), names = { [plainOne.id]: "alone", [all.id]: "all", [some.id]: "some", [none.id]: "none" };
  await db.delete(reports);
  await makeReports(now);
  const latest = (await call("/reports")).reports.find(one => one.kind === "week");
  assert.deepEqual(await deliveries(), [["all", false], ["none", false], ["some", false]], "the report of this week alone, for those who want it");
  // The first try fails. It goes on later, and then nothing goes out twice.
  smtp.busy = true;
  await sendReports();
  assert.deepEqual([smtp.mails.length, await deliveries()], [0, [["all", false], ["some", false]]], "nothing in it for these tags");
  smtp.busy = false;
  await sendReports();
  assert.equal(smtp.mails.length, 0, "not before its time");
  await db.update(channels).set({ nextTryAt: null });
  await sendReports();
  await sendReports();
  assert.deepEqual([smtp.mails.length, await deliveries()], [2, [["all", true], ["some", true]]]);
  const mailTo = who => smtp.mails.filter(mail => mail.to === who), [whole] = mailTo("ada@example.com"), [part] = mailTo("lin@example.com");
  assert.ok(/달라진 것/.test(whole.text) && whole.text.includes("- nas:") && whole.text.includes("- pve:"), whole.text);
  assert.ok(part.text.includes("- pve:") && !/\b(db|nas|switch)\b/.test(part.text), part.text);
  assert.ok((await db.select().from(channels)).every(row => row.failures === 0));

  // Because somebody asks for it: at once, once more, and as a mail of its own.
  const ask = (id, channel, status = 200) => call("/reports/" + id + "/mail", status, "POST", { channel });
  assert.deepEqual(await ask(latest.id, plainOne.id), { ok: true });
  await ask(latest.id, all.id);
  const ids = mailTo("ada@example.com").map(mail => mail.id);
  assert.deepEqual([ids.length, new Set(ids).size], [3, 3]);
  assert.equal((await ask(latest.id, none.id, 409)).error, "nothing");
  assert.equal((await ask(latest.id, randomUUID(), 404)).error, "missing");
  assert.equal((await ask(randomUUID(), all.id, 404)).error, "missing");
  await ask(latest.id, "x", 400);
  smtp.busy = true;
  assert.equal((await ask(latest.id, all.id, 502)).error, "server");
  smtp.busy = false;

  // Late by more than a day, nobody waits for it any more. What was deleted does not go out either.
  await db.delete(reports);
  assert.deepEqual(await deliveries(), []);
  await makeReports(now + DAY);
  assert.deepEqual([(await call("/reports")).reports.length > 0, await deliveries()], [true, []]);
  await db.delete(reports);
  await call("/settings", 200, "PATCH", { reports: { hour: 8 } });
  await makeReports(now);
  await call("/reports/" + (await call("/reports")).reports.find(one => one.day === latest.day).id, 200, "DELETE");
  await sendReports();
  assert.deepEqual([smtp.mails.length, await deliveries()], [4, []]);
  // The whole week can go by with neither a new event nor a single usage sample.
  const bridge = await add("bridge"), span = periodOf("week", "2023-05-01", zone), monthOf = periodOf("month", span.day, zone);
  const began = span.from - HOUR, recovered = span.to + HOUR;
  await db.insert(marks).values([
    { kind: "run", startedAt: new Date(began), endedAt: new Date(monthOf.to) },
    { nodeUid: bridge.uid, kind: "silent", startedAt: new Date(began), endedAt: new Date(recovered) },
  ]);
  const [lost] = await event(bridge, "lost", began, null);
  const outage = await reportOf(span, zone, span.to);
  assert.ok(outage, "a continuing outage alone warrants a report");
  assert.deepEqual(outage.servers.map(one => [one.uid, one.share, one.away]), [[bridge.uid, 0, 7 * DAY]]);
  assert.deepEqual(outage.events.map(one => [one.id, one.from, one.to]), [[lost.id, began, null]]);
  assert.deepEqual(outage.changes.map(one => one.why), ["open"]);

  // A late report still describes the state at the close. Only instants in [from, to) count.
  await db.update(events).set({ endedAt: new Date(recovered) }).where(eq(events.id, lost.id));
  await event(host, "lost", began, 60);
  const [boot] = await event(host, "boot", span.from, 0);
  const [nextBoot] = await event(host, "boot", span.to, 0);
  await hours(host, span.from, span.from + HOUR);
  const late = await reportOf(span, zone, monthOf.to);
  assert.deepEqual(late.events.map(one => [one.id, one.to]), [[boot.id, span.from], [lost.id, null]]);
  assert.equal(late.eventCount, 2);
  const monthly = await reportOf(monthOf, zone, monthOf.to);
  assert.equal(monthly.events.find(one => one.id === lost.id).to, recovered);
  assert.equal(monthly.servers.find(one => one.uid === bridge.uid).away, 7 * DAY + HOUR);
  // The silence is still known after the underlying events have been removed.
  await db.delete(events).where(inArray(events.id, [lost.id, nextBoot.id]));
  const nextWeek = await reportOf(periodOf("week", "2023-05-08", zone), zone);
  assert.equal(nextWeek.eventCount, 0);
  assert.equal(nextWeek.servers.find(one => one.uid === bridge.uid).away, HOUR);
  console.log(`Reports are made, kept and removed as they should be (${Math.round(performance.now() - started)} ms).`);
} finally {
  smtp.close();
  await db.delete(reports);
  await db.delete(channels);
  await db.delete(notifySettings);
  await db.delete(monitoringSettings);
  await db.delete(marks).where(eq(marks.kind, "run"));
  await db.delete(nodes).where(inArray(nodes.uid, mine));
}
process.exit(0);
