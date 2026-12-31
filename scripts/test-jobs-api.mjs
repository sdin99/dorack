// Pipe into a disposable Compose API container with the collector disabled.
// Jobs that say when they are done: the address they do it at, what is kept of
// them, what is made of a silence, and what arrives at a webhook.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request as ask } from "node:http";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
const { db } = await import("./dist/db/index.js"), { and, asc, desc, eq, gte, inArray, isNull, like, or, sql } = await import("drizzle-orm");
const { alerts, channels, events, jobDeliveries, jobRuns, jobs, marks, nodes, notifySettings, outages } = await import("./dist/db/schema.js");
const { heard, keyHash, lookAtJobs, RUNS } = await import("./dist/jobs/store.js"), { viewJobs } = await import("./dist/jobs/views.js");
const { listen, stopListening } = await import("./dist/jobs/listening.js");
const { sendJobs } = await import("./dist/notify/runtime.js"), { recordEvents } = await import("./dist/usage/record-events.js"), { causesOf } = await import("./dist/usage/causes.js");
const { eventsAbout, findEvents, latestEvents } = await import("./dist/usage/search.js"), { reportOf } = await import("./dist/usage/reports.js"), { periodOf } = await import("./dist/usage/report-rules.js");
const { jobsRoutes } = await import("./dist/routes/jobs.js"), { notificationsRoutes } = await import("./dist/routes/notifications.js");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, key = randomUUID().slice(0, 8);
const caller = routes => async (path, status = 200, method = "GET", data) => {
  const answer = await routes.request(path, { method, ...(data && { body: JSON.stringify(data), headers: { "Content-Type": "application/json" } }) });
  assert.equal(answer.status, status, method + " " + path + " " + await answer.clone().text());
  return answer.json();
};
const call = caller(jobsRoutes), notify = caller(notificationsRoutes), got = [], state = { status: 200 };
const server = createServer((request, response) => {
  let text = "";
  request.on("data", part => text += part).on("end", () => {
    if (state.status === 200) got.push({ path: request.url.slice(1), ...JSON.parse(text) });
    response.writeHead(state.status).end("OK");
  });
}).listen(0, "127.0.0.1");
await new Promise(done => server.once("listening", done));
const mine = [], add = async (name, tags = [], more = {}) => {
  const [row] = await db.insert(nodes).values({ id: name + "-" + key, name, type: "vm", status: "ok", tags, meta: {}, ...more }).returning();
  mine.push(row.uid);
  return row;
};
const daily = { every: "day", at: "02:00" }, input = { schedule: daily, zone: "Asia/Seoul", grace: 60 };
/** By the clock in Seoul, some days ago, so that the server itself never has anything to do with it. */
const start = Math.floor((Date.now() + 9 * HOUR) / DAY) * DAY - 9 * HOUR, at = (day, time) => { const [hour, minute] = time.split(":").map(Number); return start + day * DAY + (hour * 60 + minute) * MIN; };
const ok = { ok: true, code: 0 }, fail = code => ({ ok: false, code });
const make = async (node, name, more = {}) => {
  const { id, key } = await call("/", 201, "POST", { nodeId: node.id, name, ...input, ...more });
  await db.update(jobs).set({ setAt: new Date(start - DAY) }).where(eq(jobs.id, id));
  return { id, key, hash: keyHash(key), say: (signal, now) => heard(keyHash(key), signal, now) };
};
const runsOf = async id => (await db.select().from(jobRuns).where(eq(jobRuns.jobId, id)).orderBy(asc(jobRuns.position))).map(run => [run.state, run.trouble].filter(Boolean).join(" "));
const eventsOf = async id => (await db.select().from(events).where(eq(events.checkKey, "job:" + id)).orderBy(asc(events.startedAt), asc(events.createdAt ?? events.id)));
const viewOf = async id => (await viewJobs()).find(job => job.id === id);
// The server itself sends too, every few seconds. Nothing may go out but here.
const hold = () => db.update(channels).set({ nextTryAt: new Date(Date.now() + 30 * DAY) });
const send = async now => {
  got.length = 0;
  await db.update(channels).set({ nextTryAt: null, failures: 0 });
  await sendJobs(now);
  await hold();
  // At this very moment the server may be at it as well. Nothing else can send the same twice at once.
  return [...new Map(got.map(({ path, id, event, node, job }) => [path + id + event, [path, event, node.name, job.name]])).values()].sort();
};
const look = (now, since = 0) => lookAtJobs(since, now);
try {
  await db.delete(channels);
  await db.delete(notifySettings);
  await db.delete(jobs);

  // ── What the update makes of the connections that are there ──
  const update = readFileSync("./dist/db/migrations/0033_jobs.sql", "utf8").split("--> statement-breakpoint").at(-1), before = [null, ["alerts"], ["alerts", "disk", "week"], ["disk"], ["week", "month"]];
  await db.insert(channels).values(before.map((gets, i) => ({ kind: gets?.includes("week") ? "mail" : "webhook", name: String(i), secret: "x", lang: "en", gets, nextTryAt: new Date(Date.now() + DAY) })));
  await db.execute(sql.raw(update));
  assert.deepEqual((await db.select().from(channels).orderBy(channels.name)).map(row => row.gets), [["alerts", "jobs"], ["alerts", "jobs"], ["alerts", "disk", "week", "jobs"], ["disk"], ["week", "month"]]);
  assert.deepEqual((await notify("/")).channels.map(row => row.gets.join()).sort(), ["alerts,jobs", "alerts,jobs", "alerts,jobs,disk,week", "disk", "week,month"]);
  await db.delete(channels);

  const nas = await add("nas", ["home"]), host = await add("pve", ["work"]), guest = await add("guest", ["work"], { parentId: host.id });
  const connect = (name, gets, tags = null) => notify("/", 201, "POST", { kind: "webhook", name, lang: "ko", tags, address: `http://127.0.0.1:${server.address().port}/${name}`, gets });
  await connect("all", ["alerts", "jobs"]); await connect("home", ["jobs"], ["home"]); await connect("disks", ["disk"]);
  await hold();

  // ── Adding one ──
  const base = { nodeId: nas.id, name: "x", ...input };
  for (const [error, more] of [["name", { name: " " }], ["name", { name: "a\nb" }], ["name", { name: "x".repeat(101) }], ["schedule", { schedule: { every: "day" } }], ["zone", { zone: "Seoul" }], ["grace", { grace: 4 }], ["grace", { grace: 7 * 1440 + 1 }], ["grace", { grace: 1.5 }],
    ["often", { schedule: { every: "cron", line: "* * * * *" }, grace: 5 }], ["never", { schedule: { every: "cron", line: "0 0 30 2 *" } }], ["grace", { schedule: { every: "span", minutes: 30 } }]]) assert.equal((await call("/", 400, "POST", { ...base, ...more })).error, error);
  assert.equal((await call("/", 404, "POST", { ...base, nodeId: "nobody" })).error, "node");
  const checked = await call("/check", 200, "POST", { schedule: daily, zone: "Asia/Seoul", grace: 60 });
  assert.equal(checked.error, null);
  assert.deepEqual(checked.next.map(time => new Date(time).toISOString().slice(11, 16)), ["17:00", "17:00", "17:00"]);
  assert.deepEqual(await call("/check", 200, "POST", { schedule: { every: "cron", line: "x" }, zone: "UTC" }), { error: "schedule", next: [] });
  const dump = await make(nas, " DB 덤프 ");
  assert.match(dump.key, /^[a-km-np-z2-9]{26}$/);
  const [row] = await db.select().from(jobs).where(eq(jobs.id, dump.id));
  assert(!JSON.stringify(row).includes(dump.key) && !JSON.stringify(await call("/")).includes(dump.key), "the key is not kept");
  assert.deepEqual([(await viewOf(dump.id)).name, (await viewOf(dump.id)).state], ["DB 덤프", "waiting"]);

  // ── The address, as a job calls it ──
  const base2 = `http://127.0.0.1:${process.env.PORT ?? 3001}/api/agent/job/`;
  const post = async (path, method = "POST", body) => { const answer = await fetch(base2 + path, { method, body }); return [answer.status, await answer.text(), answer.headers.get("cache-control")]; };
  assert.deepEqual(await post(dump.key), [200, "OK\n", "no-store"]);
  assert.deepEqual([(await viewOf(dump.id)).state, await runsOf(dump.id)], ["ok", ["ok"]]);
  assert.deepEqual((await post(dump.key + "/log", "POST", "secret output"))[0], 200);
  assert.deepEqual(await runsOf(dump.id), ["ok"]);
  for (const [path, status] of [[dump.key + "/start", 200], [dump.key + "/3", 200], [dump.key + "/-1073741819", 200], [dump.key + "/fail", 200], [dump.key + "/x", 404], [dump.key + "/1/2", 401], [dump.key.slice(1), 404], ["", 401], ["%00", 404]]) assert.equal((await post(path))[0], status, path);
  assert.deepEqual((await db.select().from(jobRuns).where(eq(jobRuns.jobId, dump.id)).orderBy(asc(jobRuns.position))).map(run => [run.state, run.code]), [["ok", null], ["failed", 3], ["failed", -1073741819], ["failed", null]]);
  for (const method of ["GET", "PUT", "DELETE"]) assert.equal((await post(dump.key, method))[0], 405, method);
  // A program may send all it has written. None of it is read.
  assert.equal((await post(dump.key + "/0", "POST", "x".repeat(5_000_000)))[0], 200);
  const [status, text] = await post("a".repeat(26));
  assert.deepEqual([status, JSON.parse(text)], [404, { error: "not_found" }]);
  let blocked = 0;
  for (let i = 0; i < 40; i++) if ((await post("b".repeat(26)))[0] === 429) blocked++;
  assert(blocked >= 10, String(blocked));
  assert.equal((await post(dump.key))[0], 200, "a real one still gets through");
  const renewed = (await call(`/${dump.id}/key`, 200, "POST")).key;
  assert.equal((await post(dump.key))[0], 429, "the old address is unknown now");
  assert.equal((await post(renewed))[0], 200);
  let heardOf = 0;
  for (let i = 0; i < 40; i++) if ((await post(renewed))[0] === 200) heardOf++;
  assert(heardOf < 32, String(heardOf));
  // Without its own checks, Dorack tells nobody of a failure either.
  assert.equal(await db.$count(events, like(events.checkKey, "job:%")), 0);
  await call("/" + dump.id, 200, "DELETE");
  assert.equal((await post(renewed))[0], 429);
  assert.equal(await db.$count(jobRuns), 0);

  // ── Tried a minute before its time, and then it does run ──
  const tried = await make(nas, "사진 백업"), dues = async () => (await call(`/${tried.id}/runs`)).runs.map(run => [run.state, run.dueAt]);
  await tried.say(ok, at(0, "01:59"));
  assert.deepEqual(await dues(), [["ok", at(0, "02:00")]]);
  await tried.say(fail(1), at(0, "01:59") + 30_000);
  await tried.say(fail(1), at(0, "02:00") + 1000);
  assert.deepEqual(await dues(), [["failed", at(0, "02:00")], ["failed", null], ["ok", null]]);
  assert.deepEqual([(await viewOf(tried.id)).state, (await viewOf(tried.id)).nextAt], ["failed", at(1, "02:00")]);
  await call("/" + tried.id, 200, "DELETE");
  await db.delete(events).where(eq(events.checkKey, "job:" + tried.id));

  // ── From day to day ──
  const renew = await make(nas, "인증서 갱신");
  await renew.say(ok, at(0, "02:06"));
  await look(at(1, "02:59"));
  assert.deepEqual([await runsOf(renew.id), await send(at(1, "02:59"))], [["ok"], []]);
  await look(at(1, "03:00"));
  await look(at(1, "03:01"));
  assert.deepEqual(await runsOf(renew.id), ["ok", "missed open"]);
  assert.deepEqual(await send(at(1, "03:00")), [["all", "job_missed", "nas", "인증서 갱신"], ["home", "job_missed", "nas", "인증서 갱신"]]);
  assert.deepEqual([got[0].title, got[0].text, got[0].since, got[0].job.graceMinutes], ["nas · '인증서 갱신' 신호 없음", "오전 2:00 예정 · 1시간 안에 완료 신호가 오지 않았습니다.", new Date(at(1, "03:00")).toISOString(), 60]);
  const missedId = got[0].id;
  assert.deepEqual(await send(at(1, "03:05")), [], "once is enough");
  let [event] = await eventsOf(renew.id);
  assert.deepEqual([event.kind, event.nodeUid, event.startedAt.getTime(), event.endedAt, event.facts], ["jobMissed", nas.uid, at(1, "03:00"), null, { name: "nas", program: "인증서 갱신", due: at(1, "02:00"), grace: 60 }]);
  // The next day is no better, and that is no news.
  await look(at(2, "03:00"));
  assert.deepEqual([await runsOf(renew.id), await send(at(2, "03:00")), (await eventsOf(renew.id)).length], [["ok", "missed open", "missed"], [], 1]);
  const view = await viewOf(renew.id);
  assert.deepEqual([view.state, view.troubleSince, view.dueAt, view.doneAt, view.nextAt], ["missed", at(1, "03:00"), at(2, "02:00"), at(0, "02:06"), at(3, "02:00")]);
  await renew.say(ok, at(2, "10:00"));
  assert.deepEqual(await runsOf(renew.id), ["ok", "missed closed", "ok"]);
  assert.deepEqual(await send(at(2, "10:00")), [["all", "job_recovered", "nas", "인증서 갱신"], ["home", "job_recovered", "nas", "인증서 갱신"]]);
  assert.deepEqual([got[0].id, got[0].text, got[0].reason], [missedId, "완료 기한이 지난 지 1일 7시간 만에 완료", null]);
  [event] = await eventsOf(renew.id);
  assert.equal(event.endedAt.getTime(), at(2, "10:00"));

  // It fails, once more by hand, and then it works.
  await renew.say(fail(1), at(3, "02:06"));
  assert.deepEqual(await send(at(3, "02:06")), [["all", "job_failed", "nas", "인증서 갱신"], ["home", "job_failed", "nas", "인증서 갱신"]]);
  assert.deepEqual([got[0].text, got[0].job.exitCode, got[0].reason], ["방금부터 · 종료 코드 1", 1, { code: "exit", text: "종료 코드 1" }]);
  await renew.say(fail(2), at(3, "05:00"));
  assert.deepEqual(await send(at(3, "05:00")), []);
  assert.deepEqual([(await viewOf(renew.id)).code, (await viewOf(renew.id)).state, (await viewOf(renew.id)).troubleSince], [2, "failed", at(3, "02:06")]);
  await renew.say("start", at(3, "05:10"));
  assert.equal((await viewOf(renew.id)).state, "failed", "until it is completed");
  await renew.say(ok, at(3, "05:15"));
  assert.deepEqual([(await viewOf(renew.id)).state, (await viewOf(renew.id)).took], ["ok", 5 * 60_000]);
  assert.deepEqual((await send(at(3, "05:15"))).map(one => one[1]), ["job_recovered", "job_recovered"]);
  assert.equal(got[0].text, "실패한 지 3시간 9분 만에 완료");
  // Nothing was heard, and then it turns out that it failed: the same problem with another name.
  await look(at(4, "03:00"));
  assert.deepEqual((await send(at(4, "03:00"))).map(one => one[1]), ["job_missed", "job_missed"]);
  await renew.say(fail(7), at(4, "04:00"));
  const turned = (await eventsOf(renew.id)).at(-1);
  assert.deepEqual([await send(at(4, "04:00")), turned.kind, turned.facts.reason, turned.facts.due, turned.endedAt], [[], "jobFailed", { name: "exit", value: "7" }, undefined, null]);
  await renew.say(ok, at(4, "04:30"));
  assert.equal((await viewOf(renew.id)).took, null, "nothing said when it began");
  await send(at(4, "04:30"));

  // Nobody could be told. What is over by then is not told at all.
  state.status = 503;
  await renew.say(fail(1), at(5, "02:06"));
  assert.deepEqual(await send(at(5, "02:06")), []);
  await renew.say(ok, at(5, "02:30"));
  state.status = 200;
  assert.deepEqual(await send(at(5, "02:31")), []);

  // ── The server itself was away ──
  const clean = await make(guest, "이미지 정리"), [silence] = await db.insert(marks).values({ nodeUid: host.uid, kind: "silent", cause: "host", startedAt: new Date(at(1, "01:00")) }).returning();
  await clean.say(ok, at(0, "02:01"));
  await look(at(1, "03:00"));
  assert.deepEqual([await runsOf(clean.id), await send(at(1, "03:00")), (await viewOf(clean.id)).state, (await viewOf(clean.id)).troubleSince], [["ok", "missed held"], [], "missed", null]);
  await db.update(marks).set({ endedAt: new Date(at(1, "09:00")) }).where(eq(marks.id, silence.id));
  await look(at(1, "09:59"));
  assert.deepEqual([await runsOf(clean.id), await send(at(1, "09:59"))], [["ok", "missed held"], []]);
  await look(at(1, "10:00"));
  assert.deepEqual([await runsOf(clean.id), await send(at(1, "10:00"))], [["ok", "missed open"], [["all", "job_missed", "guest", "이미지 정리"]]]);
  await clean.say(ok, at(1, "10:30"));
  await send(at(1, "10:30"));
  // It makes up for it in time, so nobody hears of it.
  await db.update(marks).set({ startedAt: new Date(at(2, "01:00")), endedAt: new Date(at(2, "09:00")) }).where(eq(marks.id, silence.id));
  await look(at(2, "03:00"));
  await clean.say(ok, at(2, "09:20"));
  assert.deepEqual([await runsOf(clean.id), await send(at(2, "09:20")), (await eventsOf(clean.id)).length], [["ok", "ok closed", "ok"], [], 1]);
  // An agent that somebody stopped is no reason. A check of the host that failed is.
  await db.update(marks).set({ cause: "agent", startedAt: new Date(at(3, "01:00")), endedAt: null }).where(eq(marks.id, silence.id));
  await look(at(3, "03:00"));
  assert.equal((await runsOf(clean.id)).at(-1), "missed open");
  await clean.say(ok, at(3, "03:30"));
  await db.delete(marks).where(eq(marks.id, silence.id));
  const [down] = await db.insert(alerts).values({ severity: "err", title: "x", nodeId: host.id, nodeUid: host.uid, checkKey: "infra", eventKind: "opened", incidentId: randomUUID(), createdAt: new Date(at(4, "02:30")), closedAt: new Date(at(4, "02:40")) }).returning();
  await look(at(4, "03:00"));
  assert.equal((await runsOf(clean.id)).at(-1), "missed held");
  // The next one is missing as well, now without a reason. That one is what people hear of.
  await look(at(5, "03:00"));
  assert.deepEqual((await runsOf(clean.id)).slice(-2), ["missed", "missed open"]);
  await clean.say(ok, at(5, "04:00"));
  await db.delete(alerts).where(eq(alerts.id, down.id));

  // ── Dorack was away, somebody works on it, or it is paused ──
  await look(at(6, "03:00"), at(6, "02:20"));
  assert.deepEqual([(await runsOf(clean.id)).at(-1), (await viewOf(clean.id)).state], ["unknown", "unknown"]);
  await look(at(7, "03:00"), at(6, "02:20"));
  assert.equal((await runsOf(clean.id)).at(-1), "missed open");
  await clean.say(ok, at(7, "04:00"));
  await db.update(nodes).set({ meta: { maintenance: { since: at(8, "01:00") } } }).where(eq(nodes.uid, guest.uid));
  await clean.say(fail(1), at(7, "15:00"));
  assert.deepEqual([(await runsOf(clean.id)).at(-1), (await viewOf(clean.id)).state], ["failed", "maintenance"]);
  await look(at(8, "03:00"));
  await db.update(nodes).set({ meta: {} }).where(eq(nodes.uid, guest.uid));
  assert.deepEqual([(await runsOf(clean.id)).at(-1), (await viewOf(clean.id)).state], ["skipped", "failed"]);
  await clean.say(ok, at(8, "04:00"));
  assert.equal((await runsOf(clean.id)).at(-1), "ok");
  await clean.say(fail(1), at(9, "02:01"));
  await send(at(9, "02:01"));
  await call("/" + clean.id, 200, "PATCH", { paused: true });
  assert.deepEqual([(await viewOf(clean.id)).state, (await runsOf(clean.id)).at(-1), await send(Date.now()), (await viewOf(clean.id)).nextAt], ["paused", "failed closed", [], null]);
  await look(at(12, "03:00"));
  assert.equal((await runsOf(clean.id)).at(-1), "failed closed");
  await call("/" + clean.id, 200, "PATCH", { paused: false });
  const resumed = await viewOf(clean.id);
  assert(resumed.nextAt > Date.now() && resumed.nextAt <= Date.now() + DAY, String(resumed.nextAt));
  assert.equal((await call("/" + clean.id, 400, "PATCH", { schedule: daily, zone: "UTC", grace: 1 })).error, "grace");
  await call("/" + clean.id, 200, "PATCH", { name: "청소", schedule: { every: "span", minutes: 60 }, zone: "UTC", grace: 30 });
  const changed = await viewOf(clean.id), named = (await eventsOf(clean.id)).map(one => one.facts.program);
  assert.deepEqual([changed.name, changed.zone, changed.grace, new Set(named)], ["청소", "UTC", 30, new Set(["청소"])]);
  assert(Math.abs(changed.nextAt - Date.now() - HOUR) < MIN);
  // This one now goes by the real clock, and early in the day the times below are ahead of it.
  await call("/" + clean.id, 200, "PATCH", { paused: true });
  // Two people with the same job open: the second one is told, and nothing is lost.
  const was = { name: "청소", schedule: { every: "span", minutes: 60 }, zone: "UTC", grace: 30 };
  await call("/" + clean.id, 200, "PATCH", { ...was, grace: 20, was });
  assert.equal((await call("/" + clean.id, 409, "PATCH", { ...was, name: "정리", was })).error, "changed");
  assert.deepEqual((({ name, grace }) => ({ name, grace }))((await call("")).jobs.find(job => job.id === clean.id)), { name: "청소", grace: 20 });
  assert.equal((await call("/" + clean.id, 400, "PATCH", { name: "x", was: { name: "" } })).error, "was");
  await call("/" + clean.id, 200, "PATCH", { ...was, was: { ...was, grace: 20 } });
  await call("/" + randomUUID(), 404, "PATCH", { name: "x" });

  // Every so often, counted from the end. One problem is told of once, however long it lasts.
  const sweep = await make(nas, "세션 정리", { schedule: { every: "span", minutes: 60 }, grace: 10 });
  await sweep.say(ok, at(0, "10:00"));
  await look(at(0, "11:10"));
  await look(at(0, "15:00"));
  assert.deepEqual([await runsOf(sweep.id), (await viewOf(sweep.id)).nextAt], [["ok", "missed open"], null]);
  await sweep.say(ok, at(0, "15:30"));
  assert.equal((await viewOf(sweep.id)).nextAt, at(0, "16:30"));
  await look(at(0, "16:45"), at(0, "16:35"));
  assert.deepEqual([(await runsOf(sweep.id)).at(-1), (await viewOf(sweep.id)).nextAt], ["unknown", at(0, "17:45")]);

  // ── What stays ──
  const [first] = await db.select().from(jobRuns).where(eq(jobRuns.jobId, sweep.id)).orderBy(asc(jobRuns.position));
  await db.insert(jobRuns).values(Array.from({ length: RUNS + 30 }, (_, i) => ({ jobId: sweep.id, state: "failed", code: 1, endedAt: new Date(at(1, "00:00") + i) })));
  await sweep.say(fail(9), at(1, "12:00"));
  const kept = await db.select().from(jobRuns).where(eq(jobRuns.jobId, sweep.id)).orderBy(desc(jobRuns.position));
  assert.deepEqual([kept.length, kept[0].code, kept.filter(run => run.state === "ok").length, kept.some(run => run.id === first.id)], [RUNS + 1, 9, 1, false]);
  assert.equal((await call(`/${sweep.id}/runs`)).runs.length, RUNS + 1);

  // ── In the records, and not in reports or for an AI ──
  const now = Date.now(), [open] = (await eventsOf(sweep.id)).slice(-1);
  assert.equal(open.endedAt, null);
  await recordEvents(now);
  assert.equal((await eventsOf(sweep.id)).at(-1).id, open.id, "nobody takes it for a check that is gone");
  // Nor when it is over, on a day without any other failure.
  const [over] = await db.insert(events).values({ nodeUid: nas.uid, checkKey: "job:" + randomUUID(), kind: "jobFailed", startedAt: new Date(now - HOUR), endedAt: new Date(now - MIN), facts: { name: "nas", program: "x" } }).returning();
  assert.equal(await db.$count(outages, or(isNull(outages.closedAt), gte(outages.closedAt, new Date(now - 26 * HOUR)))), 0);
  await recordEvents(now);
  assert.equal(await db.$count(events, eq(events.id, over.id)), 1, "what is over stays in the records");
  await db.delete(events).where(eq(events.id, open.id));
  await look(now);
  const again = (await eventsOf(sweep.id)).at(-1);
  assert.deepEqual([again.kind, again.startedAt.getTime(), (await db.select().from(jobRuns).where(and(eq(jobRuns.jobId, sweep.id), eq(jobRuns.trouble, "open"))))[0].eventId], ["jobFailed", open.startedAt.getTime(), again.id]);
  const range = [at(-1, "00:00"), at(12, "00:00")];
  assert((await latestEvents(100)).some(one => one.kind === "jobFailed"));
  assert.equal((await findEvents(...range, { text: ["인증서 갱신"], kind: ["jobMissed"] }, 50)).events.length, 2);
  assert.deepEqual((await eventsAbout([nas.uid, guest.uid], ...range, 100, 0)).filter(one => one.kind.startsWith("job")), []);
  const week = periodOf("week", new Date(at(1, "12:00") + 9 * HOUR).toISOString().slice(0, 10), "Asia/Seoul"), report = await reportOf(week, "Asia/Seoul", at(20, "00:00"));
  assert.deepEqual((report?.events ?? []).filter(one => one.kind.startsWith("job")), []);
  assert.deepEqual(causesOf({ kind: "jobFailed" }), []);

  // ── A node that is put away, and the limits ──
  await db.update(nodes).set({ archivedAt: new Date() }).where(eq(nodes.uid, nas.uid));
  assert.equal(await sweep.say(ok, now), false);
  await look(now);
  assert.deepEqual([await viewOf(sweep.id), await db.$count(jobRuns, and(eq(jobRuns.jobId, sweep.id), eq(jobRuns.trouble, "open"))), await send(now)], [undefined, 0, []]);
  await db.update(nodes).set({ archivedAt: null }).where(eq(nodes.uid, nas.uid));
  await look(now);
  assert((await viewOf(sweep.id)).nextAt > now);
  for (let i = 2; i < 20; i++) await make(nas, "job " + i);
  assert.equal((await call("/", 409, "POST", { ...base })).error, "nodeLimit");
  await call("/" + sweep.id, 200, "DELETE");
  assert((await eventsOf(sweep.id)).every(one => one.endedAt), "what happened stays, and it is over");
  await db.delete(nodes).where(eq(nodes.uid, nas.uid));
  assert.equal(await db.$count(jobs, eq(jobs.nodeUid, nas.uid)), 0);

  // ── How long Dorack has been listening ──
  const T = 1_800_000_000_000, rounds = [], round = async since => { rounds.push(since - T); };
  await listen(round, T); await listen(round, T + 5_000); await listen(round, T + 40_000); await listen(round, T + 45_000);
  await assert.rejects(listen(async () => { throw new Error("no database"); }, T + 60_000));
  await listen(round, T + 71_000);
  assert.deepEqual(rounds, [0, 0, 40_000, 40_000, 71_000]);
  await stopListening();
  await listen(round, T + 90_000);
  await stopListening();
  await listen(round, T + 200_000);
  assert.deepEqual(rounds.slice(-2), [71_000, 200_000], "a short restart loses nothing");
  await listen(round, T + 100_000);
  assert.equal(rounds.at(-1), 100_000, "the clock was set back");
  await stopListening();
  console.log("ok: signals of jobs, their runs, what is told of them, and what is not");
} finally {
  await db.delete(channels);
  if (mine.length) {
    await db.delete(events).where(inArray(events.nodeUid, mine));
    await db.delete(nodes).where(inArray(nodes.uid, mine));
  }
  server.close();
  setTimeout(() => process.exit(process.exitCode ?? 0), 100);
}
