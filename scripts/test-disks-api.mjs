// Pipe into a disposable Compose API container with the collector disabled.
// The disks of a server from the readings to the pages: saved, thinned out,
// read again, gone, and named in what may have caused an event.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
const { db } = await import("./dist/db/index.js");
const { diskUsage, disks, events, marks, nodes, usage } = await import("./dist/db/schema.js");
const { exported } = await import("./dist/usage/export.js");
const { diskLanes, disksOfServer, highDisks, saveDisks, tidyDisks } = await import("./dist/usage/disk-history.js"), { DiskTimes } = await import("./dist/usage/disks.js");
const { recordCauses } = await import("./dist/usage/record-causes.js"), { recordEvents } = await import("./dist/usage/record-events.js"), { keepMinutes } = await import("./dist/usage/keep-minutes.js");
const { usageRoutes } = await import("./dist/routes/usage.js"), { monitoringRoutes } = await import("./dist/routes/monitoring.js");
const { and, eq, inArray } = await import("drizzle-orm");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, now = Math.floor(Date.now() / MIN) * MIN, at = minutes => new Date(now + minutes * MIN), key = randomUUID().slice(0, 8);
const get = async (routes, path) => { const answer = await routes.request(path); assert.equal(answer.status, 200, path); return answer.json(); };
const mine = [], add = async name => {
  const [row] = await db.insert(nodes).values({ id: name + "-" + key, name, type: "vm", status: "ok", meta: { probe: { type: "system", transport: "agent" } } }).returning();
  mine.push(row.uid);
  return row.uid;
};
const disk = (path, used, total = 500, more = {}) => ({ path, used, total, ...more });
try {
  await db.insert(marks).values({ kind: "run", startedAt: at(-400 * 1440), endedAt: at(0) });
  const nas = await add("nas"), old = await add("old"), web = await add("web");

  // Saved as it was said, once for each ten minutes. A node that is gone holds nothing up.
  const times = new DiskTimes(), said = used => [disk("/", 40, 100, { system: true }), disk("/srv/photo", used, 8000, { label: "photos" }), disk("/boot", 60, 1), { path: "/home", state: "hidden" }];
  for (let m = -200; m <= 0; m += 5) times.add(nas, said(80 + (m + 200) / 20), now + m * MIN);
  times.add(randomUUID(), said(50), now - 30 * MIN);
  const rows = times.take(now);
  await saveDisks(rows);
  await saveDisks(rows);
  const known = await db.select().from(disks).where(eq(disks.nodeUid, nas));
  assert.deepEqual(known.map(row => [row.path, row.label, row.system]).sort(), [["/", null, true], ["/boot", null, false], ["/srv/photo", "photos", false]]);
  const photo = known.find(row => row.path === "/srv/photo").id, counted = async (id, step) => (await db.select().from(diskUsage).where(and(eq(diskUsage.diskId, id), eq(diskUsage.step, step)))).length;
  assert.ok(await counted(photo, 10) >= 19 && await counted(photo, 10) <= 21);
  assert.equal(await counted(known.find(row => row.system).id, 10), 0, "the disk of the system stays where it was");
  await db.insert(usage).values(Array.from({ length: 200 }, (_, i) => ({ step: 1, nodeUid: nas, at: at(i - 200), gpu: 0, busy: 10, memory: 50, disk: 40, diskTotal: 100 })));

  // In the history every disk has a line of its own, without holes between the rows of ten minutes.
  const day = await get(usageRoutes, `/${nas}?range=24h`), lines = day.series.filter(one => one.key === "disk");
  assert.deepEqual(lines.map(one => [one.path, one.label ?? null]), [["/", null], ["/boot", null], ["/srv/photo", "photos"]]);
  assert.ok(lines.every(one => one.mean.length === day.at.length));
  assert.ok(lines[2].mean.slice(1, -3).every(value => value >= 80 && value <= 90), JSON.stringify(lines[2].mean));
  assert.equal(lines[2].total[2], 8000);
  assert.deepEqual((await get(usageRoutes, `/${web}?range=24h`)).series, []);

  // Thinned out to hours and days, and nothing stays for longer than it should.
  await db.insert(disks).values({ nodeUid: old, path: "/data", system: false, seenAt: at(0) });
  const [{ id: data }] = await db.select().from(disks).where(eq(disks.nodeUid, old)), noon = Math.floor(now / DAY) * DAY + 12 * HOUR;
  await db.insert(diskUsage).values([...Array.from({ length: 9 * 144 }, (_, i) => ({ diskId: data, step: 10, at: new Date(Math.floor(now / (10 * MIN)) * 10 * MIN - (i + 1) * 10 * MIN), used: 90 - i / 144, total: 1000 })),
    ...Array.from({ length: 100 }, (_, i) => ({ diskId: data, step: 60, at: new Date(Math.floor(now / HOUR) * HOUR - (i + 9) * DAY), used: 80 - i / 5, total: 1000 })),
    ...Array.from({ length: 400 }, (_, i) => ({ diskId: data, step: 1440, at: new Date(noon - (i + 9) * DAY), used: 80 - i / 5, total: 1000 }))]);
  await db.insert(usage).values(Array.from({ length: 365 }, (_, i) => ({ step: 60, nodeUid: old, at: new Date(Math.floor(now / HOUR) * HOUR - (i + 1) * DAY), gpu: 0, busy: 5, disk: 20, diskTotal: 50 })));
  await tidyDisks(true, 365);
  assert.ok(Math.abs(await counted(data, 10) - 8 * 144) <= 1);
  assert.ok(await counted(data, 60) > 9 * 24 && await counted(data, 60) < 9 * 24 + 90);
  assert.ok(await counted(data, 1440) >= 364 && await counted(data, 1440) <= 367, String(await counted(data, 1440)));
  const month = await get(usageRoutes, `/${old}?range=30d`), year = await get(usageRoutes, `/${old}?range=1y&tz=Asia/Seoul`), lineOf = range => range.series.find(one => one.path === "/data").mean;
  assert.ok(lineOf(month).filter(value => value !== null).length >= 28);
  const long = lineOf(year);
  assert.ok(long.filter(value => value !== null).length >= 360, `${long.filter(value => value !== null).length} days of ${long.length}`);
  assert.ok(long.slice(20, -20).every((value, i, all) => !i || value === null || all[i - 1] === null || value >= all[i - 1] - .6), "it only grew");

  // Worth a look: nearly full, or filling up. A large one with a lot left is not.
  await db.insert(diskUsage).values(Array.from({ length: 20 * 24 }, (_, i) => ({ diskId: photo, step: 60, at: new Date(Math.floor(now / HOUR) * HOUR - (i + 4) * HOUR), used: 91 - i / 48, total: 8000 }))).onConflictDoNothing();
  const latest = new Map([[nas, { sample: { disk: 40, diskTotal: 100, disks: said(91) } }], [web, { sample: { disk: 92, diskTotal: 4000, disks: [disk("/", 92, 4000, { system: true }), disk("/var", 97, 9000), disk("/opt", 92, 50)] } }], [old, { sample: { disk: 91, diskTotal: 50 } }]]);
  const high = await highDisks(latest, now), brief = uid => high.filter(one => one.uid === uid).map(one => [one.name ?? "", one.value, one.left]);
  assert.deepEqual(brief(web), [["/var", 97, 270], ["/opt", 92, 4]], "a large disk at 92 percent has a lot left");
  assert.deepEqual(brief(old), [["", 91, 4.5]], "an older agent reports the one of the system only");
  assert.deepEqual(brief(nas), [["/srv/photo", 91, 720]]);
  const full = high.find(one => one.uid === nas);
  assert.ok(full.fullAt > now + 10 * DAY && full.fullAt < now + 30 * DAY && full.since > now - 3 * DAY, JSON.stringify(full));

  // One server: the fullest first, then what is not known, then what is no longer there.
  await saveDisks([{ node_uid: nas, path: "/mnt/usb", label: "backup", system: false, at: at(-2 * 1440).toISOString(), seen: at(-2 * 1440 + 3).toISOString(), used: 30, total: 900 },
    { node_uid: nas, path: "/mnt/older", label: null, system: false, at: at(-9 * 1440).toISOString(), seen: at(-9 * 1440).toISOString(), used: 30, total: 900 }]);
  const all = await disksOfServer(nas, latest.get(nas).sample, now);
  assert.deepEqual(all.map(one => [one.path, one.state ?? one.used]), [["/srv/photo", 91], ["/boot", 60], ["/", 40], ["/home", "hidden"], ["/mnt/usb", null]]);
  assert.equal(all[0].fullAt, full.fullAt);
  assert.equal(all.at(-1).goneSince, now - 2 * DAY + 3 * MIN);
  assert.deepEqual((await disksOfServer(old, latest.get(old).sample, now)).map(one => one.path), [""], "without a list nobody knows what is gone");

  // The lines of all servers show the fullest disk, whichever that is, up to now.
  const lanes = (from, grain, source) => diskLanes(now + from, now, grain, source, latest).then(rows => rows.filter(row => row.uid === nas));
  const fine = await lanes(-120 * MIN, 1, 1);
  assert.ok(new Set(fine.map(row => row.i)).size >= 118 && fine.every(row => row.v >= 80), String(fine.length));
  assert.ok((await lanes(-20 * DAY, 360, 60)).length >= 70);
  const history = await get(monitoringRoutes, `/history?from=${now - 120 * MIN}&to=${now}&every=5&metric=disk`);
  assert.ok(history.servers[nas].slice(0, 20).every(value => value >= 84), JSON.stringify(history.servers[nas]));

  // A disk that was full just before is named, and its line is kept with the event.
  await db.insert(usage).values(Array.from({ length: 100 }, (_, i) => ({ step: 1, nodeUid: web, at: at(i - 160), gpu: 0, busy: 10, memory: 50, disk: 30, diskTotal: 100 })));
  await db.insert(usage).values(Array.from({ length: 120 }, (_, i) => ({ step: 60, nodeUid: web, at: new Date(Math.floor(now / HOUR) * HOUR - (i + 5) * HOUR), gpu: 0, busy: 10, memory: 50, disk: 30, diskTotal: 100 })));
  await db.insert(disks).values([{ nodeUid: web, path: "/var/lib/data", system: false, seenAt: at(-61) }, { nodeUid: web, path: "/archive", system: false, seenAt: at(-61) }]);
  const ids = new Map((await db.select().from(disks).where(eq(disks.nodeUid, web))).map(row => [row.path, row.id])), bin = minutes => new Date(Math.floor((now + minutes * MIN) / (10 * MIN)) * 10 * MIN);
  for (const [path, usual, last] of [["/var/lib/data", 70, 100], ["/archive", 99.5, 99.5]]) await db.insert(diskUsage).values([
    ...Array.from({ length: 100 }, (_, i) => ({ diskId: ids.get(path), step: 60, at: new Date(Math.floor(now / HOUR) * HOUR - (i + 5) * HOUR), used: usual, total: 100 })), ...[-90, -80, -70].map(m => ({ diskId: ids.get(path), step: 10, at: bin(m), used: last, total: 100 }))]);
  await db.insert(marks).values({ nodeUid: web, kind: "silent", startedAt: at(-60), endedAt: at(-50) });
  for (const work of [recordEvents, recordCauses, keepMinutes]) await work(now);
  const [event] = await db.select().from(events).where(eq(events.nodeUid, web));
  assert.deepEqual([event.causes[0].key, event.causes[0].why[0]], ["disk", { key: "disk", value: 100, usual: 70, name: "/var/lib/data" }]);
  assert.equal(event.facts.machine.disk, "/var/lib/data");
  const kept = event.kept.spans[0].lines.filter(line => line.key === "disk");
  assert.deepEqual(kept.map(line => line.name ?? null), [null, "/var/lib/data"]);
  assert.ok(kept[1].v.includes(100));

  // What has nothing left to show goes after a week.
  await db.delete(diskUsage).where(inArray(diskUsage.diskId, (await db.select().from(disks).where(eq(disks.path, "/mnt/older"))).map(row => row.id)));
  await tidyDisks(false, 0);
  assert.equal((await db.select().from(disks).where(and(eq(disks.nodeUid, nas), eq(disks.path, "/mnt/older")))).length, 0);
  assert.equal((await db.select().from(disks).where(and(eq(disks.nodeUid, nas), eq(disks.path, "/mnt/usb")))).length, 1);
  // The system and data disks have different sampling and retention schedules.
  const csvNode = await add("csv"), recent = Math.floor(now / (10 * MIN)) * 10 * MIN - 10 * MIN;
  const [extra] = await db.insert(disks).values([
    { nodeUid: csvNode, path: "/data", system: false, seenAt: at(0) },
    { nodeUid: csvNode, path: "/", system: true, seenAt: at(0) },
  ]).returning();
  await db.insert(usage).values({ nodeUid: csvNode, at: new Date(recent), gpu: 0, step: 1, disk: 23.4, diskTotal: 100 });
  await db.insert(diskUsage).values([
    [10, recent, 91], [60, noon - 15 * DAY, 62], [1440, noon - 15 * DAY, 99], [1440, noon - 120 * DAY, 35],
  ].map(([step, time, used]) => ({ diskId: extra.id, step, at: new Date(time), used, total: 120 })));
  const csv = async (from, to = now, lang = "en", sign = ",") => {
    const body = await new Response(exported("disks", { from, to, conditions: { server: [csvNode] }, zone: "UTC", lang })).text();
    return body.trim().split("\r\n").slice(1).map(line => line.split(sign).slice(1).join(sign));
  };
  const latestRows = ["csv,/,23.4,100", "csv,/data,91,120"];
  assert.deepEqual(await csv(now - 2 * HOUR), latestRows);
  assert.deepEqual(await csv(now - 7 * DAY), latestRows);
  assert.deepEqual(await csv(now - 121 * DAY), [latestRows[0], "csv,/data,35,120", "csv,/data,62,120", latestRows[1]]);
  assert.deepEqual(await csv(now - 2 * HOUR, recent), [], "the end of the export is exclusive");
  assert.deepEqual(await csv(now - 2 * HOUR, now, "de", ";"), ["csv;/;23,4;100", "csv;/data;91;120"], "as Excel in German reads it");
  console.log("disks in the database: ok");
} finally {
  if (mine.length) await db.delete(nodes).where(inArray(nodes.uid, mine));
  await db.delete(marks).where(eq(marks.kind, "run"));
}
process.exit();
