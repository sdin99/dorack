// What the live monitoring page is made of, without a browser.
// Usage: node scripts/test-monitoring-page.mjs
import assert from "node:assert/strict";
import { attentionOf, byValue, checksOf, groupsOf, heldOrder, inTrouble, keepShape, keepViews, matches, mbps, savedShape, savedViews, serversOf, sumOf, termsOf, withJobs } from "../web/src/features/monitoring/live.ts";

const agent = { type: "system", transport: "agent" };
const node = (id, more = {}) => ({ id, uid: "u-" + id, name: id, type: "vm", tags: [], ...more, meta: { ...("probe" in more ? {} : { probe: agent }), ...more.meta, ...(more.probe && { probe: more.probe }) } });
const nodes = Object.fromEntries([
  node("pve", { type: "host", meta: { orderIdx: 2 } }), node("nas", { type: "host", meta: { orderIdx: 1 } }),
  node("web", { parentId: "pve", tags: ["prod", "env:prod"], meta: { orderIdx: 1 } }), node("db", { parentId: "pve", tags: ["DB"], meta: { orderIdx: 2 } }),
  node("group", { type: "group", probe: null, parentId: "pve", meta: { orderIdx: 3 } }), node("deep", { parentId: "group", meta: { maintenance: true } }),
  node("bare", { type: "host", probe: null, meta: { orderIdx: 9 } }), node("guest", { parentId: "bare" }), node("lonely", { type: "host", probe: { type: "tcp", host: "192.0.2.1", port: 22 }, meta: { orderIdx: 10 } }),
  node("site", { type: "external_service", probe: { type: "http", url: "https://example.com/" } }),
].map(one => [one.id, one]));
const isMachine = one => ["host", "vm"].includes(one.type);
const live = (cpu, mem = 10, disk = 20) => ({ at: 1, cpu, mem, disk, memTotal: 8, diskTotal: 100, netIn: 0, netOut: 0 });
const now = { at: 1, enabled: true, servers: { "u-pve": live(30), "u-nas": { silent: { since: 500, cause: null } }, "u-web": live(80, 95), "u-db": live(50, 60, 91), "u-guest": live(5) } };

const { servers, without } = serversOf(nodes, now, isMachine), ids = list => list.map(one => one.id), of = id => servers.find(one => one.id === id);
assert.deepEqual(ids(servers), ["nas", "pve", "web", "db", "deep", "guest"], "in the order of the topology");
assert.deepEqual(ids(without), ["bare", "lonely"], "machines only: not a group, not a website");
assert.deepEqual(servers.map(one => one.state), ["silent", "ok", "ok", "ok", "maintenance", "ok"]);
assert.deepEqual([of("web").depth, of("deep").depth, of("guest").depth, of("deep").host, of("guest").host, of("pve").host], [1, 1, 0, "pve", "bare", null]);
assert.equal(serversOf(nodes, undefined, isMachine).servers[0].state, "waiting", "nothing has come yet");

assert.deepEqual(ids(byValue(servers, "cpu")), ["web", "db", "pve", "guest", "nas", "deep"]);
assert.deepEqual(heldOrder([{ uid: "c" }, { uid: "a" }, { uid: "new" }, { uid: "b" }], ["a", "gone", "b", "c"]).map(one => one.uid), ["a", "b", "c", "new"]);

const korean = { "메모리": "mem", "디스크": "disk" }, find = query => ids(servers.filter(one => matches(one, termsOf(query, korean), id => nodes[id]?.name)));
assert.deepEqual(find("db"), ["db"]);
assert.deepEqual(find("pve"), ["pve", "web", "db", "deep"], "a host finds what runs on it");
assert.deepEqual(find("#db"), ["db"]);
assert.deepEqual(find("#env:"), ["web"]);
assert.deepEqual(find("메모리>90"), ["web"]);
assert.deepEqual(find("메모리 > 90 pve"), ["web"]);
assert.deepEqual(find("disk ≥ 91%"), ["db"]);
assert.deepEqual(find("cpu<=30 bare"), ["guest"]);
assert.equal(find("memory>").length, servers.length, "nothing disappears while typing");
assert.equal(find("#").length, servers.length);
assert.deepEqual(find("size>3"), [], "an unknown name is a text");

const shape = groups => groups.map(one => [one.name, one.host?.id, ids(one.items)]);
assert.deepEqual(shape(groupsOf(servers, servers, nodes, "host")), [["pve", "pve", ["web", "db", "deep"]], ["bare", undefined, ["guest"]], ["", undefined, ["nas"]]]);
assert.deepEqual(shape(groupsOf([of("web")], servers, nodes, "host")), [["pve", "pve", ["web"]]], "the host stays the head of what was found on it");
assert.deepEqual(shape(groupsOf(servers, servers, nodes, "tag")), [["#DB", undefined, ["db"]], ["#env:prod", undefined, ["web"]], ["#prod", undefined, ["web"]], ["", undefined, ["nas", "pve", "deep", "guest"]]]);

const everywhere = Array.from({ length: 30 }, (_, i) => ({ ...of("web"), uid: "x" + i, id: "x" + i, tags: i ? ["all"] : ["all", "one"] }));
assert.deepEqual(groupsOf(everywhere, everywhere, nodes, "tag").map(one => [one.name, one.wide]), [["#one", undefined], ["#all", true]], "a tag that is nearly everywhere comes after the others");

nodes.web.meta.observed = { software: { app: { health: { message: "HTTP 502" } } } };
const seen = attentionOf(servers, [
  { cause: { nodeId: "nas", checkKey: "infra", since: 700, row: {} }, others: [{ nodeId: "web", checkKey: "photos", row: {} }] },
  { cause: { nodeId: "web", checkKey: "app", since: 900, row: {} }, others: [] },
  { cause: { nodeId: "removed", checkKey: "infra", since: 900 }, others: [] },
], [{ uid: "u-db", what: "disk", value: 91, since: 100, fullAt: 999 }, { uid: "u-nas", what: "disk", value: 99, since: 100 }, { uid: "u-deep", what: "mem", value: 99, since: 100 }], nodes);
assert.deepEqual(seen.map(one => [one.nodeId, one.what, one.tone, one.since]), [["web", "failed", "err", 900], ["nas", "lost", "err", 500], ["db", "disk", "warn", 100]], "since the last signal, and nothing twice");
assert.equal(seen[0].message, "HTTP 502");
assert.deepEqual(seen[1].others, [{ nodeId: "web", checkKey: "photos" }]);
const job = (id, state, troubleSince, more) => ({ id, name: id, nodeId: "db", nodeName: "DB server", state, troubleSince, ...more });
const jobs = [job("dump", "failed", 700), job("cert", "missed", 800), job("sync", "ok", null), job("held", "failed", null), job("still", "paused", 100), job("again", "running", 100)];
assert.deepEqual(jobs.filter(inTrouble).map(one => one.id), ["dump", "cert"], "not one that is paused, or that nobody was told of");
assert.deepEqual(withJobs(seen, jobs).map(one => [one.job?.id ?? one.nodeId, one.what, one.tone, one.name]), [["web", "failed", "err", nodes.web.name], ["dump", "jobFailed", "err", "DB server"], ["nas", "lost", "err", nodes.nas.name], ["cert", "jobMissed", "warn", "DB server"], ["db", "disk", "warn", nodes.db.name]], "among the others");
assert.equal(withJobs(seen, []).length, seen.length);
const full = [{ uid: "u-db", what: "disk", name: "/backup", value: 96, since: 200, fullAt: null, left: 40 }, { uid: "u-db", what: "mem", value: 97, since: 300 }, { uid: "u-db", what: "disk", value: 91, since: 100, fullAt: 999, left: 8 }];
assert.deepEqual(attentionOf(servers, [], full, nodes).filter(one => one.nodeId === "db").map(one => [one.what, one.value, one.disks?.map(disk => [disk.name, disk.value, disk.left, disk.fullAt])]),
  [["mem", 97, undefined], ["disk", 96, [["/backup", 96, 40, null], [undefined, 91, 8, 999]]]], "all disks of a server are one line");
assert.equal(attentionOf(servers, [], [], nodes).length, 1, "a silent server counts before the alert is out");
const quiet = serversOf(nodes, { ...now, servers: { ...now.servers, "u-nas": { silent: { since: 5, cause: "host" } }, "u-guest": { silent: { since: 6, cause: "agent" } } } }, isMachine).servers;
assert.deepEqual(attentionOf(quiet, [], [], nodes).map(one => one.what), ["quit", "stopped"]);

nodes.site.currentHealth = { primary: "infra", checks: { infra: { status: "ok" } } };
nodes.web.currentHealth = { primary: "infra", checks: { infra: { status: "ok" }, app: { status: "err" }, off: { status: "unmonitored" } } };
assert.deepEqual(checksOf(nodes, (one, key) => one.currentHealth.checks[key].status).map(one => one.key), ["web/app", "site/infra"], "failures first, and not the servers above");

assert.equal(mbps(125_000, 125_000), 2);
assert.equal(mbps(null, undefined), null);
assert.deepEqual(sumOf([125_000, null], [125_000, null, 0]), [2, null, 0]);
const store = new Map(), local = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
keepViews(["#db", "cpu>80"], local);
assert.deepEqual(savedViews(local), ["#db", "cpu>80"]);
for (const broken of ["{", "{}", "[1,\"  \"]"]) { store.set("dorack-monitoring-views", broken); assert.deepEqual(savedViews(local), []); }
assert.equal(savedShape(local), undefined, "nobody has chosen yet");
keepShape("tiles", local);
assert.equal(savedShape(local), "tiles");
store.set("dorack-monitoring-shape", "cube");
assert.equal(savedShape(local), undefined);
assert.equal(savedShape({ getItem() { throw new Error("blocked"); } }), undefined);
console.log("ok: the monitoring page");
