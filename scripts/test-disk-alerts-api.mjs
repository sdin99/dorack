// Pipe into a disposable Compose API container with the collector disabled.
// Who is told of a disk that is nearly full, and when: from the readings to
// what arrives at a webhook. Then the signal and the settings around them.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
const { db } = await import("./dist/db/index.js"), { and, eq, inArray, isNull } = await import("drizzle-orm");
const { channels, diskAlerts, diskDeliveries, nodes, notifySettings, usage } = await import("./dist/db/schema.js");
const { disksSoon, watchDisks } = await import("./dist/notify/disks.js"), { sendDisks } = await import("./dist/notify/runtime.js");
const { beat } = await import("./dist/notify/pulse.js"), { versionView } = await import("./dist/notify/version.js");
const { notificationsRoutes } = await import("./dist/routes/notifications.js"), { noteForBackup, updateBackup } = await import("./dist/lib/update-backup.js");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, key = randomUUID().slice(0, 8), T0 = Math.floor(Date.now() / MIN) * MIN;
const call = async (path, status = 200, method = "GET", data) => {
  const answer = await notificationsRoutes.request(path, { method, ...(data && { body: JSON.stringify(data), headers: { "Content-Type": "application/json" } }) });
  assert.equal(answer.status, status, method + " " + path + " " + await answer.clone().text());
  return answer.json();
};
const got = [], state = { status: 200, text: "OK" };
const server = createServer((request, response) => {
  let text = "";
  request.on("data", part => text += part).on("end", () => {
    if (state.status === 200) got.push({ path: request.url, ...(text && JSON.parse(text)) });
    response.writeHead(state.status).end(state.text);
  });
}).listen(0, "127.0.0.1");
await new Promise(done => server.once("listening", done));
const base = `http://127.0.0.1:${server.address().port}`, mine = [];
const add = async (name, tags) => {
  const [row] = await db.insert(nodes).values({ id: name + "-" + key, name, type: "vm", status: "ok", tags, meta: { probe: { type: "system", transport: "agent" } } }).returning();
  mine.push(row.uid);
  return row;
};
const connect = (name, more = {}) => call("/", 201, "POST", { kind: "webhook", name, lang: "en", tags: null, address: `${base}/${name}`, ...more });
const disk = (path, used, total = 500, more = {}) => ({ path, used, total, ...more });
let now = T0, silent = new Set();
const said = {};
// The server itself sends too, every few seconds. Nothing may go out but here.
const hold = () => db.update(channels).set({ nextTryAt: new Date(T0 + 30 * DAY) });
/** Minutes go by with what the servers said last. */
async function pass(minutes) {
  got.length = 0;
  for (let i = 0; i < minutes; i++) {
    now += MIN;
    const latest = new Map(Object.entries(said).map(([uid, disks]) => [uid, { at: now, sample: { disks } }]));
    await watchDisks(now, { latest, silences: new Map([...silent].map(uid => [uid, {}])) });
    if (!await db.$count(diskDeliveries, isNull(diskDeliveries.closedSentAt))) continue;
    await db.update(channels).set({ nextTryAt: null, failures: 0 });
    await sendDisks(now);
    await hold();
  }
  return got.map(({ path, event, node, disks }) => [path.slice(1), event, node.name, disks.map(one => one.path).join()]).sort();
}
try {
  await db.delete(channels);
  await db.delete(notifySettings);
  const nas = await add("nas", ["home"]), pve = await add("pve", ["work"]), work = await add("being-moved", []);
  await db.update(nodes).set({ meta: { ...work.meta, maintenance: { since: T0 } } }).where(eq(nodes.uid, work.uid));

  // A connection from before gets what it got. A new one says what it wants.
  const old = await connect("old"), all = await connect("all", { gets: ["disk", "alerts"] }), home = await connect("home", { gets: ["disk"], tags: ["home"] });
  await hold();
  assert.deepEqual([old.gets, all.gets, home.gets], [["alerts"], ["alerts", "disk"], ["disk"]]);
  assert.deepEqual((await db.select().from(channels).where(eq(channels.id, old.id)))[0].gets, null);
  for (const gets of [[], ["week"], ["alerts", "month"], ["other"]]) assert.equal((await call("/", 400, "POST", { kind: "webhook", name: "x", lang: "en", tags: null, address: base, gets })).error, "gets");

  // Two disks of a server fill up together, and one of another server. The one that is being worked on says nothing.
  said[nas.uid] = [disk("/", 40, 100, { system: true }), disk("/srv/photo", 96, 4000), disk("/srv/backup", 92), { path: "/home", state: "hidden" }];
  said[pve.uid] = [disk("/", 97, 100, { system: true })];
  said[work.uid] = [disk("/", 99, 100, { system: true })];
  assert.deepEqual(await pass(10), []);
  assert.deepEqual(await pass(2), [["all", "disk_low", "nas", "/srv/photo,/srv/backup"], ["all", "disk_low", "pve", "/"], ["home", "disk_low", "nas", "/srv/photo,/srv/backup"]].map(row => [...row.slice(0, 3), row[3].split(",").sort().join()]));
  const first = got.find(one => one.path === "/home").id;
  assert.deepEqual(await pass(30), [], "once is enough");

  // One of them has room again. It is said to belong to the first message.
  said[nas.uid][2] = disk("/srv/backup", 50);
  assert.deepEqual(await pass(9), []);
  assert.deepEqual(await pass(3), [["all", "disk_recovered", "nas", "/srv/backup"], ["home", "disk_recovered", "nas", "/srv/backup"]]);
  assert.equal(got.find(one => one.path === "/home").id, first);
  assert.equal(got[0].disks[0].usedPercent, 50);

  // Somebody chooses it only now, and hears of what is nearly full already.
  await call("/" + old.id, 200, "PATCH", { kind: "webhook", name: "old", lang: "en", tags: null, gets: ["alerts", "disk"] });
  assert.deepEqual(await pass(2), [["old", "disk_low", "nas", "/srv/photo"], ["old", "disk_low", "pve", "/"]]);
  // And somebody else no longer wants to.
  await call("/" + home.id, 200, "PATCH", { kind: "webhook", name: "home", lang: "en", tags: ["home"], gets: ["alerts"] });

  // While a server is silent or being worked on, nothing is said about it, and it is not forgotten.
  silent = new Set([nas.uid]);
  said[nas.uid][1] = disk("/srv/photo", 60, 4000);
  await db.update(nodes).set({ meta: { ...pve.meta, maintenance: { since: T0 } } }).where(eq(nodes.uid, pve.uid));
  said[pve.uid] = [disk("/", 30, 100, { system: true })];
  assert.deepEqual(await pass(30), []);
  silent = new Set();
  await db.update(nodes).set({ meta: pve.meta }).where(eq(nodes.uid, pve.uid));
  assert.deepEqual(await pass(12), [["all", "disk_recovered", "nas", "/srv/photo"], ["all", "disk_recovered", "pve", "/"], ["old", "disk_recovered", "nas", "/srv/photo"], ["old", "disk_recovered", "pve", "/"]]);
  assert.equal(await db.$count(diskAlerts, isNull(diskAlerts.closedAt)), 0);

  // The place does not answer. It goes out later, but not if it is over by then.
  state.status = 503;
  said[nas.uid][1] = disk("/srv/photo", 98, 4000);
  assert.deepEqual(await pass(13), []);
  assert.equal((await db.select().from(channels).where(eq(channels.id, all.id)))[0].error, "server");
  state.status = 200;
  assert.deepEqual(await pass(1), [["all", "disk_low", "nas", "/srv/photo"], ["old", "disk_low", "nas", "/srv/photo"]]);
  state.status = 503;
  said[pve.uid] = [disk("/", 97, 100, { system: true })];
  await pass(12);
  said[pve.uid] = [disk("/", 20, 100, { system: true })];
  await pass(12);
  state.status = 200;
  assert.deepEqual(await pass(2), []);

  // The disk of the system keeps its name when an agent learns to list them all.
  said[pve.uid] = [disk("/", 97, 100, { system: true })];
  await pass(12);
  const opened = await db.select().from(diskAlerts).where(and(eq(diskAlerts.nodeUid, pve.uid), isNull(diskAlerts.closedAt)));
  now += MIN;
  await watchDisks(now, { latest: new Map([[pve.uid, { at: now, sample: { disk: 97, diskTotal: 100 } }]]), silences: new Map() });
  assert.deepEqual((await db.select().from(diskAlerts).where(and(eq(diskAlerts.nodeUid, pve.uid), isNull(diskAlerts.closedAt)))).map(row => row.id), opened.map(row => row.id));

  // One that keeps growing is told of early, with the day it is expected to be full.
  delete said[pve.uid]; delete said[nas.uid];
  const grows = await add("grows", []);
  await db.insert(usage).values(Array.from({ length: 30 * 24 }, (_, i) => ({ step: 60, nodeUid: grows.uid, at: new Date(Math.floor(T0 / HOUR) * HOUR - i * HOUR), gpu: 0, busy: 5, disk: 91 - i / 48, diskTotal: 8000 })));
  said[grows.uid] = [disk("/", 91, 8000, { system: true })];
  assert.deepEqual((await pass(12)).map(row => row.slice(0, 3)), [["all", "disk_low", "grows"], ["old", "disk_low", "grows"]]);
  const left = (Date.parse(got[0].disks[0].fullAt) - T0) / DAY;
  assert.ok(left > 14 && left < 22, String(left));
  assert.match(got[0].text, /720\sGB left\n.*estimated to be full around /);

  // Whatever is gone takes its alerts along.
  await db.delete(nodes).where(eq(nodes.uid, grows.uid));
  assert.equal(await db.$count(diskAlerts, eq(diskAlerts.nodeUid, grows.uid)), 0);
  // What is over is not kept.
  now += 3 * DAY;
  disksSoon();
  await watchDisks(now, { latest: new Map(), silences: new Map() });
  assert.equal(await db.$count(diskAlerts, and(inArray(diskAlerts.nodeUid, mine), isNull(diskAlerts.closedAt))), await db.$count(diskAlerts, inArray(diskAlerts.nodeUid, mine)));

  // ── The signal ──
  got.length = 0;
  assert.deepEqual((await call("/")).pulse, null);
  assert.equal((await call("/pulse", 400, "POST", { address: "hc-ping.com/abc" })).error, "url");
  Object.assign(state, { text: "OK (not found)" });
  assert.equal((await call("/pulse", 502, "POST", { address: base + "/ping/secret-part" })).error, "absent");
  assert.equal((await call("/")).pulse, null, "nothing is saved that does not work");
  Object.assign(state, { text: "OK" });
  await call("/pulse", 200, "POST", { address: base + "/ping/secret-part" });
  const shown = await call("/"), [row] = await db.select().from(notifySettings);
  assert.equal(shown.pulse.host, new URL(base).host);
  assert.ok(shown.pulse.sentAt && !shown.pulse.failing);
  assert.ok(!JSON.stringify(shown).includes("secret-part") && !row.pulse.includes("secret-part"));
  got.length = 0;
  await beat(new Date(), []);
  assert.deepEqual(got.map(one => one.path), ["/ping/secret-part"]);
  await beat(new Date(), ["alerts"]);
  assert.equal(got.length, 1, "no signal while something hangs");
  assert.equal((await call("/")).pulse.failing.error, "stuck");
  state.status = 500;
  await beat(new Date(), []);
  const failing = (await call("/")).pulse.failing;
  assert.equal(failing.error, "server");
  state.status = 200;
  await beat(new Date(), []);
  assert.equal((await call("/")).pulse.failing, null);
  await call("/pulse", 200, "DELETE");
  got.length = 0;
  await beat(new Date(), []);
  assert.deepEqual([got.length, (await call("/")).pulse], [0, null]);

  // ── The version ──
  const { installation, ...version } = (await call("/")).version;
  assert.deepEqual(version, { on: false, own: null, newer: null, commit: null, overlay: null, backup: "off" });
  assert(["compose", "windows", "mac"].includes(installation), installation);
  assert.equal((await call("/version", 409, "POST")).error, "version");
  assert.equal((await call("/settings", 409, "PATCH", { versionCheck: true })).error, "version", "an image without a version has nothing to compare with");
  await call("/settings", 200, "PATCH", { baseUrl: "https://dorack.example.com" });
  assert.equal((await call("/")).baseUrl, "https://dorack.example.com");
  assert.equal((await call("/settings", 400, "PATCH", {})).error, "baseUrl");
  const found = { version: "0.18.0", publishedAt: "2026-12-30T00:00:00.000Z" };
  assert.deepEqual(versionView({ versionCheck: true, versionFound: found }, "0.17.1").newer, found);
  assert.equal(versionView({ versionCheck: true, versionFound: found }, "0.18.0").newer, null, "gone after the update");
  assert.equal(versionView({ versionCheck: false, versionFound: found }, "0.17.1").newer, null);
  assert.equal(versionView(undefined, "0.17.1").on, false);

  // Where a cluster is deployed from. The other settings stay as they are.
  const at = "/version/overlay";
  assert.deepEqual(await call(at, 200, "POST", { repo: "https://github.com/example/cluster.git", path: "/apps/dorack/" }), { overlay: { repo: "example/cluster", path: "apps/dorack" } });
  assert.equal((await call(at, 400, "POST", { repo: "https://gitlab.com/example/cluster", path: "" })).error, "repo");
  assert.equal((await call(at, 400, "POST", { repo: "example/cluster", path: "../x" })).error, "path");
  const kept = await call("/");
  assert.deepEqual([kept.version.overlay, kept.baseUrl], [{ repo: "example/cluster", path: "apps/dorack" }, "https://dorack.example.com"]);
  await call(at, 200, "DELETE");
  assert.equal((await call("/")).version.overlay, null);

  // What the backup before the next update needs to know.
  const folder = mkdtempSync(join(tmpdir(), "dorack-backup-"));
  try {
    await noteForBackup(undefined);
    assert.equal(updateBackup(), "off");
    for (const [client, state] of [[null, "unable"], ["16", "unable"], ["17", "on"], ["18", "on"]]) {
      if (client) writeFileSync(join(folder, "pg_dump"), client + "\n");
      await noteForBackup(folder, "0.23.0");
      assert.equal(updateBackup(), state, "pg_dump " + client);
    }
    assert.deepEqual(readFileSync(join(folder, "running"), "utf8").split("\n"), ["0.23.0", process.env.POSTGRES_HOST, process.env.POSTGRES_PORT ?? "5432", process.env.POSTGRES_DB, ""]);
    assert.equal((await call("/")).version.backup, "on");
  } finally { rmSync(folder, { recursive: true, force: true }); }
  console.log("ok: disks from the readings to the messages, the signal and the version");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  if (mine.length) await db.delete(nodes).where(inArray(nodes.uid, mine));
  await db.delete(channels);
  await db.delete(notifySettings);
  server.close();
  server.closeAllConnections();
  process.exit();
}
