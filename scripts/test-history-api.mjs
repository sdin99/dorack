// Pipe into a disposable Compose API container with the collector disabled.
// From marks, outages and values to events, their causes, and every search on them.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
const { db } = await import("./dist/db/index.js");
const { saveDisks } = await import("./dist/usage/disk-history.js");
const { alerts, edges, events, marks, nodes, outages, processes, usage } = await import("./dist/db/schema.js");
const { recordEvents } = await import("./dist/usage/record-events.js"), { recordCauses } = await import("./dist/usage/record-causes.js"), { keepMinutes } = await import("./dist/usage/keep-minutes.js");
const { monitoringRoutes } = await import("./dist/routes/monitoring.js");
const { eq, inArray } = await import("drizzle-orm");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, now = Math.floor(Date.now() / MIN) * MIN, at = minutes => new Date(now + minutes * MIN), key = randomUUID().slice(0, 8);
const call = async (path, status = 200, method = "GET", data) => {
  const answer = await monitoringRoutes.request(path, { method, ...(data !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }) });
  assert.equal(answer.status, status, `${method} ${path}: ${answer.status}`);
  return answer.json();
};
const range = (from = -DAY, to = MIN) => `from=${now + from}&to=${now + to}`;
const find = async (conditions = "", from, to) => { const found = await call(`/events/find?${range(from, to)}${conditions && "&" + conditions}`); return { ...found, ids: found.events.filter(one => mine.includes(one.uid)).map(one => one.kind + " " + one.facts.name) }; };
const mine = [], add = async (name, more = {}) => {
  const [row] = await db.insert(nodes).values({ id: name + "-" + key, name: name + "-" + key, type: "vm", status: "ok", meta: { probe: { type: "system", transport: "agent" } }, ...more }).returning();
  mine.push(row.uid);
  return row;
};
const minutes = (node, from, to, of, step = 1) => db.insert(usage).values(Array.from({ length: (to - from) / step }, (_, i) => ({ step, nodeUid: node.uid, at: at(from + i * step), gpu: 0, disk: 50, diskTotal: 100, memoryTotal: 16, ...of(i * step) })));
try {
  const host = await add("pve", { type: "host" }), nas = await add("nas", { type: "host", tags: ["storage" + key] }), web = await add("web", { parentId: host.id, tags: ["prod" + key] }), app = await add("shop", { type: "app", parentId: web.id, meta: {} });
  await db.insert(edges).values({ sourceId: web.id, targetId: nas.id, type: "dataflow" });
  await db.insert(marks).values({ kind: "run", startedAt: at(-50 * 1440), endedAt: at(0) });
  // Its memory filled up within half an hour, then it was gone for six minutes and came back after a restart.
  await minutes(nas, -10 * 1440, -1440, () => ({ busy: 10, memory: 50 }), 60);
  await minutes(nas, -150, -90, i => ({ busy: 20, memory: 50 + Math.max(0, i - 25) * 1.4 }));
  await minutes(nas, -84, 0, () => ({ busy: 10, memory: 45 }));
  await minutes(web, -150, 0, () => ({ busy: 30, memory: 40 }));
  await db.insert(processes).values({ nodeUid: nas.uid, at: at(-92), list: [{ name: "photos", count: 2, cpu: 30, memory: 2 ** 33 }] });
  const [silence] = await db.insert(marks).values({ nodeUid: nas.uid, kind: "silent", startedAt: at(-90), endedAt: at(-84) }).returning();
  await db.insert(marks).values([{ nodeUid: nas.uid, kind: "boot", startedAt: at(-85), endedAt: at(-85) }, { nodeUid: web.uid, kind: "maintenance", startedAt: at(-30), endedAt: at(-20) }]);
  const others = [{ uid: app.uid, name: app.name, tags: [], program: "Immich" }];
  const [outage] = await db.insert(outages).values({ nodeUid: nas.uid, checkKey: "infra", createdAt: at(-87), recoveredAt: at(-83), closedAt: at(-82),
    opened: { cause: { uid: nas.uid, id: nas.id, name: nas.name, tags: [] }, since: now - 89 * MIN, reason: { name: "agentLost" }, others, runbooks: [] } }).returning();
  const failed = (node, checkKey, from, to) => ({ severity: "err", title: "x", detail: checkKey === "immich" ? "Immich" : null, nodeId: node.id, nodeUid: node.uid, checkKey, eventKind: "opened", createdAt: at(from), closedAt: at(to), outageId: outage.id });
  await db.insert(alerts).values([failed(nas, "infra", -88, -83), failed(app, "immich", -88, -82)]);
  const once = async () => { await recordEvents(now); await recordCauses(now); await keepMinutes(now); };
  await once();
  const before = await db.select().from(events).where(inArray(events.nodeUid, mine)).orderBy(events.startedAt);
  assert.deepEqual(before.map(row => [row.nodeUid === nas.uid ? "nas" : "web", row.kind, (row.startedAt - now) / MIN, (row.endedAt - now) / MIN]), [["nas", "lost", -90, -84], ["web", "maintenance", -30, -20]]);
  await once();
  assert.deepEqual(await db.select().from(events).where(inArray(events.nodeUid, mine)).orderBy(events.startedAt), before, "a second look changes nothing");
  assert.equal(before[0].markId, silence.id);
  // Right after it began, the minute that says the most is not saved yet.
  await db.insert(marks).values({ nodeUid: app.uid, kind: "silent", startedAt: at(-1), endedAt: at(-.5) });
  const causes = async () => (await db.select().from(events).where(eq(events.nodeUid, app.uid)))[0].causes;
  await once();
  assert.equal(await causes(), null);
  await recordCauses(now + MIN);
  assert.ok(Array.isArray(await causes()));
  await db.delete(marks).where(eq(marks.nodeUid, app.uid));
  await db.delete(events).where(eq(events.nodeUid, app.uid));
  // What nobody can tell any more, since it is older than the values by the minute.
  await db.insert(events).values({ nodeUid: nas.uid, kind: "boot", startedAt: at(-40 * 1440), endedAt: at(-40 * 1440), facts: { name: "nas-old" } });

  // Every way to find it. An app counts for the server under it, and what failed along with it counts too.
  const lost = "lost " + nas.name, pause = "maintenance " + web.name;
  assert.deepEqual((await find()).ids, [pause, lost]);
  for (const [query, expected] of [["server=" + nas.uid, [lost]], ["server=" + web.uid, [pause, lost]], [`server=${nas.uid}&server=${web.uid}`, [pause, lost]], ["server=" + randomUUID(), []], ["tag=storage" + key, [lost]], ["tag=prod" + key, [pause]], ["tag=nothing", []],
    [`kind=lost&text=${key}`, [lost]], [`kind=lost&kind=maintenance&text=${key}`, [pause, lost]], [`cause=memory&text=${key}`, [lost]], ["cause=disk&server=" + nas.uid, []], ["label=outage&server=" + nas.uid, []], ["text=NAS-" + key, [lost]], ["text=immich&server=" + nas.uid, [lost]], ["text=100%25", []], [`text=${key}&kind=lost&tag=prod${key}`, []]])
    assert.deepEqual((await find(query)).ids, expected, query);
  // The page says what the words mean in the reader's language. Without words there is nothing to mean.
  const unknown = "text=zz" + randomUUID();
  for (const [means, expected] of [["memory", [lost]], ["lost", [lost]], ["boot", [lost]], ["maintenance", [pause]], ["disk", []], ["memory&means=maintenance", [pause, lost]]])
    assert.deepEqual((await find(`${unknown}&means=${means}&server=${nas.uid}&server=${web.uid}`)).ids, expected, means);
  assert.deepEqual((await find(`means=disk&server=${nas.uid}`)).ids, [lost]);
  const meant = async query => (await call(`/events/choices?${range()}&server=${nas.uid}&typed=zz${randomUUID()}${query}`)).typed;
  assert.deepEqual([await meant(""), await meant("&typedMeans=memory"), await meant("&typedMeans=disk")], [0, 1, 0]);
  const byServer = await find("server=" + nas.uid);
  assert.deepEqual([byServer.count, byServer.beyond, byServer.first, byServer.servers], [1, 1, now - 40 * DAY, [nas.uid]]);
  assert.equal(byServer.events[0].cause.key, "memory");
  assert.equal("machine" in byServer.events[0].facts, false, "a list needs no values");
  assert.deepEqual((await find("server=" + nas.uid, -DAY, -100 * MIN)).ids, [], "before it began");
  assert.deepEqual((await find("server=" + nas.uid, -86 * MIN, -85 * MIN)).ids, [lost], "in the middle of it");
  const choices = await call(`/events/choices?${range()}&typed=immich`);
  assert.deepEqual([choices.server[nas.uid], choices.server[web.uid], choices.server[app.uid], choices.tag["storage" + key], choices.cause.memory >= 1, choices.typed >= 1], [1, 2, undefined, 1, true, true]);
  const days = await call(`/events/days?${range(-60 * DAY)}&tz=Asia/Seoul&server=${nas.uid}`), seoul = date => new Date(+date + 9 * HOUR).toISOString().slice(0, 10);
  assert.deepEqual(days.days, [seoul(at(-40 * 1440)), seoul(at(-90))]);
  assert.ok(days.oldest <= now - 40 * DAY);

  // The event itself, with the minutes of the servers around it.
  const id = before[0].id, detail = await call("/events/" + id);
  assert.deepEqual([detail.causes[0].key, detail.causes[0].sure, detail.causes[0].why.map(why => why.key)], ["memory", false, ["mem", "grew", "boot"]]);
  assert.deepEqual(detail.steps.map(step => [(step.at - now) / MIN, step.key]), [[-91, "last"], [-90, "lost"], [-88, "alsoFailed"], [-85, "booted"], [-84, "back"], [-82, "alsoBack"]]);
  assert.deepEqual([detail.own, detail.kept.servers.map(one => one.name)], [nas.uid, [nas.name, web.name]]);
  assert.equal(detail.kept.processes[0].list[0].name, "photos");
  assert.ok(!JSON.stringify((await db.select().from(events).where(eq(events.id, id)))[0].kept).includes("photos"));
  assert.deepEqual(detail.kept.spans.map(span => (span.from - now) / MIN), [-150]);
  assert.deepEqual([...new Set(detail.marks.filter(mark => mark.uid === nas.uid).map(mark => mark.kind))].sort(), ["boot", "failed", "silent"]);
  assert.deepEqual([detail.before.count, detail.after.count], [0, 0]);
  // Once it is copied, it stays although the minutes are gone.
  await db.delete(usage).where(eq(usage.nodeUid, nas.uid));
  assert.deepEqual((await call("/events/" + id)).kept, detail.kept);
  await minutes(nas, -120, 0, () => ({ busy: 50, memory: 45 }));

  // Only a person says that it was an outage. It is still there after the next look.
  assert.equal((await call("/events/" + id, 200, "PATCH", { label: "outage" })).label, "outage");
  await once();
  assert.deepEqual((await find("label=outage&server=" + nas.uid)).ids, [lost]);
  await call("/events/" + id, 400, "PATCH", { label: "party" });
  await call("/events/" + id, 400, "PATCH", {});
  await call("/events/" + id, 200, "PATCH", { label: null });
  assert.deepEqual((await find("label=outage&server=" + nas.uid)).ids, []);
  await call("/events/" + randomUUID(), 404);
  await call("/events/" + randomUUID(), 404, "PATCH", { label: null });

  // The lines. A step is whole, and a hole stays one.
  const history = await call(`/history?from=${now - 2 * HOUR}&to=${now}&every=5&metric=cpu`);
  assert.equal(history.servers[nas.uid].length, 24);
  assert.ok(history.servers[nas.uid].every(value => value === 50));
  assert.deepEqual(history.marks.filter(mark => mark.uid === nas.uid).map(mark => mark.kind).sort(), ["boot", "failed", "silent"]);
  for (const wrong of ["", `from=${now}&to=${now}&every=10`, `from=1.5&to=${now}&every=10`, `from=${now - DAY}&to=${now}&every=7`, `from=${now - 30 * DAY}&to=${now}&every=1`, `from=${now - DAY}&to=${now}&every=10&metric=secret`]) await call("/history?" + wrong, 400);
  for (const wrong of ["server=x", "server=" + nas.uid + "'--", "text=" + "a".repeat(201), Array(31).fill("tag=a").join("&"), "text=a&" + Array(31).fill("means=a").join("&"), "limit=0", "limit=1001"]) await call(`/events/find?${range()}&${wrong}`, 400);
  assert.deepEqual((await find("text=%27%3B--")).ids, []);

  // The same as a file. Names stay names in a spreadsheet, and hours are those of the reader.
  const [{ id: risky }] = await db.insert(nodes).values({ id: "sum-" + key, name: '=SUM(1,"2")' + key, type: "vm", status: "ok", meta: { probe: { type: "system", transport: "agent" } } }).returning();
  const odd = (await db.select().from(nodes).where(eq(nodes.id, risky)))[0];
  mine.push(odd.uid);
  await minutes(odd, -20, 0, i => ({ busy: i % 2 ? 10 : 30, busyMax: 40, memory: 50, netIn: 1234.6 }));
  // Write a finished ten-minute interval through the collector, including the system path.
  const diskAt = new Date(Math.floor(now / (10 * MIN)) * 10 * MIN - 10 * MIN);
  const sample = { node_uid: odd.uid, at: diskAt.toISOString(), seen: at(0).toISOString() };
  await saveDisks([{ ...sample, path: "/data", system: false, used: 71.26, total: 200 }, { ...sample, path: "C:", system: true, used: 50, total: 100 }]);
  const file = async (kind, query, status = 200) => {
    const answer = await monitoringRoutes.request(`/export/${kind}.csv?${query}`);
    assert.equal(answer.status, status, kind + query);
    const bytes = new Uint8Array(await answer.arrayBuffer());
    if (status === 200) assert.deepEqual([[...bytes.slice(0, 3)], answer.headers.get("content-type"), answer.headers.get("cache-control")], [[0xef, 0xbb, 0xbf], "text/csv; charset=utf-8", "no-store"]);
    return { rows: new TextDecoder().decode(bytes).split("\r\n").slice(0, -1), name: answer.headers.get("content-disposition") };
  };
  const last = `from=${now - 20 * MIN}&to=${now}&tz=Asia/Seoul`, usageFile = await file("usage", last + "&server=" + odd.uid), hour = date => new Date(+date + 9 * HOUR).toISOString().slice(0, 16).replace("T", " ");
  assert.equal(usageFile.rows.length, 21);
  assert.equal(usageFile.rows[0], "Time (Asia/Seoul),Server,CPU average (%),CPU highest (%),Memory average (%),Memory highest (%),Memory size (GB),Network received (B/s),Network sent (B/s),Disk read (B/s),Disk written (B/s)");
  assert.equal(usageFile.rows[1], `${hour(at(-20))},"'=SUM(1,""2"")${key}",30,40,50,50,16,1235,,,`);
  assert.match(usageFile.name, new RegExp(`^attachment; filename="dorack-usage-${hour(at(-20)).slice(0, 10)}(_[\\d-]+)?\\.csv"$`));
  // Of days that lie further back there is an average of ten minutes or of an hour.
  const averaged = (await file("usage", `from=${now - 2 * DAY}&to=${now}&server=${odd.uid}&lang=ko`)).rows;
  assert.ok(averaged.length <= 4 && averaged[0].startsWith("시각 (UTC),서버,CPU 평균 (%)") && averaged.slice(1).every(row => /T?\d\d:\d0,/.test(row)), averaged.join("\n"));
  assert.deepEqual((await file("disks", last + "&server=" + odd.uid)).rows.filter(row => !row.includes(",C:,50,100")), ["Time (Asia/Seoul),Server,Disk,Used (%),Disk size (GB)", `${hour(diskAt)},"'=SUM(1,""2"")${key}",/data,71.3,200`]);
  // Asked for by an event, the servers are those where it was.
  const names = rows => [...new Set(rows.slice(1).map(row => row.split(",")[1]))];
  assert.deepEqual(names((await file("usage", `from=${now - DAY}&to=${now}&kind=maintenance&tag=prod${key}`)).rows), [web.name]);
  assert.deepEqual(names((await file("usage", `from=${now - DAY}&to=${now}&text=${web.name}&kind=maintenance`)).rows), [web.name]);
  assert.deepEqual((await file("usage", last + "&tag=none" + key)).rows.length, 1);
  const eventFile = (await file("events", `${range()}&tz=Asia/Seoul&server=${nas.uid}`)).rows;
  assert.deepEqual(eventFile, ["Start (Asia/Seoul),End,Minutes,Node,Event,Reason,Restarted at,Also failed,Possible cause,Certainty,Marked as",
    `${hour(at(-90))},${hour(at(-84))},6,${nas.name},Disconnected,,${hour(at(-85))},${app.name} Immich,Out of memory,Likely,`]);
  await file("secrets", last, 404);
  await file("usage", "from=1", 400);
  console.log("ok: events from their marks to a search");
} finally {
  await db.delete(marks).where(eq(marks.kind, "run"));
  await db.delete(alerts).where(inArray(alerts.nodeUid, mine));
  await db.delete(outages).where(inArray(outages.nodeUid, mine));
  for (const uid of mine.reverse()) await db.delete(nodes).where(eq(nodes.uid, uid));
  assert.deepEqual(await db.select().from(events).where(inArray(events.nodeUid, mine)), [], "an event goes with its node");
  await db.$client.end();
}
