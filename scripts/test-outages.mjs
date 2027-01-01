// Pure rules only: run after the api build. Which failure explains the others,
// and what stops along with a node.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { affectedBy, findOutages } from "../api/dist/health/causes.js";

const MIN = 60_000;
// `state` holds what each check says, for example { "db-vm": "ok", "db-vm#postgresql": "err" }.
function lab(places, links, state) {
  const nodes = {};
  for (const [id, parentId = null, meta = {}] of places) {
    const checks = {};
    for (const [key, status] of Object.entries(state)) {
      const [node, program = "infra"] = key.split("#");
      if (node === id) checks[program] = { status, validForMs: MIN };
    }
    nodes[id] = { id, uid: "uid-" + id, parentId, meta, currentHealth: { primary: Object.keys(checks)[0] ?? null, checks } };
  }
  const edges = links.map(([sourceId, type, target], i) => {
    const [targetId, program] = target.split("#"), id = "edge-" + i;
    if (program) ((nodes[targetId].meta.softwareSettings ??= {})[program] ??= { edgeIds: [] }).edgeIds.push(id);
    return { id, sourceId, targetId, type };
  });
  return { nodes, edges };
}
// Every failing check, at the same moment unless `since` says otherwise.
function outages(places, links, state, since = {}) {
  const { nodes, edges } = lab(places, links, state);
  const rows = Object.keys(state).filter(key => state[key] === "err").map(key => {
    const [nodeId, checkKey = "infra"] = key.split("#");
    return { nodeId, checkKey, since: (since[key] ?? 0) * MIN };
  });
  const name = ({ nodeId, checkKey }) => nodeId + (checkKey === "infra" ? "" : "#" + checkKey);
  const list = findOutages(nodes, edges, rows);
  // Nothing may be lost or counted twice.
  assert.equal(list.flatMap(o => [...(o.cause.row ? [o.cause] : []), ...o.others]).length, rows.length);
  return Object.fromEntries(list.map(o => [name(o.cause), o.others.map(name)]));
}

const home = () => [["router"], ["pve-01"], ["pve-02"], ["nas-01"], ["media-vm", "pve-01"], ["jellyfin", "media-vm"], ["immich", "media-vm"],
  ["db-vm", "pve-01"], ["web-vm", "pve-02"], ["nextcloud", "web-vm"], ["traefik", "web-vm"], ["idle-vm", "pve-02"], ["vaultwarden", "idle-vm"]];
const links = [["nextcloud", "depends", "db-vm#postgresql"], ["immich", "mounts", "nas-01"], ["jellyfin", "mounts", "nas-01"],
  ["traefik", "routes", "immich"], ["traefik", "routes", "nextcloud"]];
const all = ["router", "pve-01", "pve-02", "nas-01", "media-vm", "jellyfin", "immich", "db-vm", "db-vm#postgresql", "web-vm", "nextcloud", "traefik", "vaultwarden"];
const down = (...failed) => ({ "idle-vm": "unknown", ...Object.fromEntries(all.map(key => [key, failed.includes(key) ? "err" : "ok"])) });
const at = (failed, since) => outages(home(), links, down(...failed), since);

// A host takes its machines, their programs and what uses those with it.
assert.deepEqual(at(["pve-01", "media-vm", "jellyfin", "immich", "db-vm", "db-vm#postgresql", "nextcloud"]),
  { "pve-01": ["db-vm", "db-vm#postgresql", "nextcloud", "media-vm", "immich", "jellyfin"] });
// Only the program the connection names has stopped. Its machine is fine.
assert.deepEqual(at(["db-vm#postgresql", "nextcloud"]), { "db-vm#postgresql": ["nextcloud"] });
assert.deepEqual(at(["nas-01", "jellyfin", "immich"]), { "nas-01": ["immich", "jellyfin"] });
// The machine in between has no result. Look past it.
assert.deepEqual(at(["pve-02", "web-vm", "nextcloud", "traefik", "vaultwarden"]), { "pve-02": ["vaultwarden", "web-vm", "nextcloud", "traefik"] });
// The machine in between answers, so its host is not the reason.
assert.deepEqual(at(["pve-01", "jellyfin"]), { "pve-01": [], jellyfin: [] });
assert.deepEqual(at(["jellyfin", "vaultwarden"]), { jellyfin: [], vaultwarden: [] });
// A proxy and what is behind it are two failures.
assert.deepEqual(at(["traefik", "immich"]), { traefik: [], immich: [] });
// Dorack lost its own network: what has nothing above it.
assert.deepEqual(Object.keys(at(all)).sort(), ["nas-01", "pve-01", "pve-02", "router"]);

// A host that has failed for days does not hide what breaks today.
assert.deepEqual(at(["pve-01", "media-vm"], { "media-vm": 3000 }), { "pve-01": [], "media-vm": [] });
// Neither does today's failure take in one from yesterday.
assert.deepEqual(at(["pve-01", "media-vm", "db-vm"], { "pve-01": 3000, "db-vm": 2999 }), { "pve-01": ["db-vm"], "media-vm": [] });
// The host is noticed a little later than its machines: it had to stay silent first.
assert.deepEqual(at(["pve-01", "media-vm"], { "pve-01": 3 }), { "pve-01": ["media-vm"] });

// Whatever came first, a list keeps its order.
assert.deepEqual(at(["pve-01", "media-vm", "immich", "jellyfin"], { "media-vm": 2, immich: 1 }), { "pve-01": ["media-vm", "immich", "jellyfin"] });

// A program that failed on a machine that is fine may still miss its database.
assert.deepEqual(outages([["app"], ["db"]], [["app", "depends", "db"]], { app: "ok", "app#web": "err", db: "err" }), { db: ["app#web"] });
const pair = () => [["a", "depends", "b"], ["b", "depends", "a"]];
// The connection names no program. The one that stands for the node counts.
const primary = lab([["app"], ["db"]], [["app", "depends", "db"]], { app: "err", db: "ok", "db#postgresql": "err" });
primary.nodes.db.currentHealth.primary = "postgresql";
const [one] = findOutages(primary.nodes, primary.edges, [{ nodeId: "app", checkKey: "infra", since: 0 }, { nodeId: "db", checkKey: "postgresql", since: 0 }]);
assert.deepEqual([one.cause.checkKey, one.others.length], ["postgresql", 1]);
// Nor does it say so when the machine is fine and only a program on it has stopped.
const uses = (...names) => names.map(name => [name, "depends", "db"]);
assert.deepEqual(outages([["app"], ["web"], ["db"]], uses("app", "web"), { app: "err", web: "err", db: "ok", "db#postgresql": "err" }), { "db#postgresql": ["app", "web"] });
// What that program needs is the cause of them all.
assert.deepEqual(outages([["san"], ["db"], ["app"], ["web"]], [...uses("app"), ["web", "depends", "app"], ["db", "mounts", "san"]],
  { san: "err", db: "ok", "db#postgresql": "err", app: "err", web: "err" }), { san: ["db#postgresql", "app", "web"] });
// The machine itself comes first, and of its programs the first to fail.
assert.deepEqual(outages([["app"], ["db"]], uses("app"), { app: "err", db: "err", "db#redis": "err" }), { db: ["db#redis", "app"] });
const two = { app: "err", db: "ok", "db#postgresql": "err", "db#redis": "err" };
assert.deepEqual(outages([["app"], ["db"]], uses("app"), two, { "db#postgresql": 2 }), { "db#redis": ["app"], "db#postgresql": [] });
// One that has failed for days is not why the service fails today.
assert.deepEqual(outages([["app"], ["db"]], uses("app"), two, { app: 3000, "db#postgresql": 3000 }), { "db#postgresql": ["app"], "db#redis": [] });
assert.deepEqual(outages([["app"], ["db"]], uses("app"), { app: "err", db: "ok", "db#redis": "err" }, { app: 3000 }), { app: [], "db#redis": [] });
// A connection that names a program means that one, and a mount means the storage.
assert.deepEqual(outages([["app"], ["db"]], [["app", "depends", "db#postgresql"]], { app: "err", db: "ok", "db#postgresql": "ok", "db#redis": "err" }), { app: [], "db#redis": [] });
assert.deepEqual(outages([["app"], ["nas"]], [["app", "mounts", "nas"]], { app: "err", nas: "ok", "nas#plex": "err" }), { app: [], "nas#plex": [] });
// Two machines whose programs need each other.
assert.deepEqual(outages([["a"], ["b"]], pair(), { a: "ok", "a#x": "err", b: "ok", "b#y": "err" }, { "a#x": 1 }), { "b#y": ["a#x"] });
// The same program is named, but nobody checks it. Then the machine decides.
assert.deepEqual(outages([["app"], ["db"]], [["app", "depends", "db#redis"]], { app: "err", db: "err" }), { db: ["app"] });

// Two that need each other. The first to fail is the cause, and there is one.
assert.deepEqual(outages([["a"], ["b"], ["c", "b"]], pair(), { a: "err", b: "err", c: "err" }, { a: 1 }), { b: ["c", "a"] });
assert.deepEqual(outages([["a"], ["b"], ["c"]], [...pair(), ["b", "depends", "c"]], { a: "err", b: "err", c: "err" }), { c: ["b", "a"] });

// Kubernetes: a cluster on three machines, and one of them stops.
const cluster = [["vm-1"], ["vm-2"], ["vm-3"], ["k8s"], ["media", "k8s"], ["sonarr", "media"]];
const spread = ["vm-1", "vm-2", "vm-3"].map(vm => ["k8s", "runs_on", vm]);
assert.deepEqual(outages(cluster, spread, { "vm-1": "err", "vm-2": "ok", "vm-3": "ok", sonarr: "err" }), { "vm-1": ["sonarr"] });

// Docker stops on a host that still answers. Its containers say so.
const container = message => ({ probe: { type: "system", transport: "container", hostUid: "uid-host", container: "x" },
  observed: { health: { message } } });
const quiet = container("Docker does not answer"), gone = container("container not found");
assert.deepEqual(outages([["host"], ["one", "host", quiet], ["two", "host", quiet], ["three", "host", gone]], [],
  { host: "ok", one: "err", two: "err", three: "err" }), { "host#docker": ["one", "two"], three: [] });
// Its own check of Docker failed too. Then that is the row to show.
assert.deepEqual(outages([["host"], ["one", "host", quiet]], [], { host: "ok", "host#docker": "err", one: "err" }), { "host#docker": ["one"] });

// A node that is gone by now, or a connection to one, is no reason to stop.
assert.deepEqual(findOutages({}, [{ id: "e", sourceId: "x", targetId: "y", type: "depends" }], [{ nodeId: "x", checkKey: "infra", since: 0 }]), []);

// What stops with a node.
const impact = (places, connections, id) => {
  const { nodes, edges } = lab(places, connections, {});
  return affectedBy(nodes, edges, id).map(row => [row.id, row.how, row.via, ...(row.places ? [row.places.lost + "/" + row.places.all] : [])].join(" "));
};
const below = ["db-vm child pve-01", "nextcloud depends db-vm", "media-vm child pve-01", "immich child media-vm", "jellyfin child media-vm"];
assert.deepEqual(impact(home(), links, "pve-01"), below);
// The order of the inventory changes with every update. The list does not.
assert.deepEqual(impact(home().reverse(), links.toReversed(), "pve-01"), below);
assert.deepEqual(impact(home(), links, "nas-01"), ["immich mounts nas-01", "jellyfin mounts nas-01"]);
assert.deepEqual(impact(home(), links, "immich"), []);
assert.deepEqual(impact([["a"], ["b"], ["c"]], pair(), "a"), ["b depends a"]);
// One machine of three: the cluster is touched, what runs on it is not.
assert.deepEqual(impact(cluster, spread, "vm-1"), ["k8s runs_on vm-1 1/3"]);
// All three are on one host, so the cluster goes with it.
const onOne = cluster.map(([id, parent]) => id.startsWith("vm-") ? [id, "pve"] : [id, parent]);
assert.deepEqual(impact([["pve"], ...onOne], spread, "pve"), ["vm-1 child pve", "k8s runs_on vm-1", "media child k8s", "sonarr child media", "vm-2 child pve", "vm-3 child pve"]);
assert.deepEqual(impact([["vm"], ["k8s"], ["media", "k8s"]], [["k8s", "runs_on", "vm"]], "vm"), ["k8s runs_on vm", "media child k8s"]);

// ── What is over, as the recent history lists it ──
// The page takes these rules from their source. Here they are built already.
registerHooks({ resolve: (path, from, next) => next(path.replace(/api\/src\/(.+)\.ts$/, "api/dist/$1.js"), from) });
const { groupPast } = await import("../web/src/features/alerts/past.ts");
// "db opened 12 o": what happened to the check of db after 12 seconds, and the outage it is part of.
function past(places, rows, cause = {}) {
  const { nodes, edges } = lab(places, [], Object.fromEntries(places.map(([id]) => [id, "ok"])));
  return groupPast(rows.map((text, i) => {
    const [node, eventKind, at, outageId = null] = text.split(" "), [incidentId, nth = ""] = node.split("'"), known = cause[outageId]?.split("#");
    return { id: text + i, incidentId: incidentId + nth, nodeUid: "uid-" + incidentId, target: nodes[incidentId] ? incidentId : null, checkKey: "infra", eventKind, since: at * 1000,
      outageId, cause: known ? { nodeUid: "uid-" + known[0], checkKey: known[1] ?? "infra" } : null };
  }), nodes, edges).map(({ kind, own, others, docker }) => [own.nodeUid, ...others.map(row => row.nodeUid)].map(uid => uid.slice(4)).join("+") + " " + kind + (docker ? " docker" : ""));
}
const rack = [["pve"], ["db", "pve"], ["web", "pve"], ["nas"]];
// Back within a minute: no outage was recorded, so the topology says what belongs together.
const blink = ["db opened 0", "pve opened 2", "web opened 20", "nas opened 21", "web recovered 50", "pve recovered 51", "nas recovered 52", "db recovered 53"];
assert.deepEqual(past(rack, blink), ["pve+db+web opened", "nas opened", "pve+db+web recovered", "nas recovered"]);
assert.deepEqual(past(rack, blink.toReversed()).toSorted(), past(rack, blink).toSorted(), "the order of the rows must not matter");
// Hours apart they are two failures, and so are two of the same check.
assert.deepEqual(past(rack, ["pve opened 0", "db opened 9000"]), ["pve opened", "db opened"]);
assert.deepEqual(past(rack, ["pve opened 0", "db opened 1", "db'2 opened 30"]), ["pve+db opened", "db opened"]);
// Nothing holds both, so nothing says that they belong together.
assert.deepEqual(past([["one"], ["two"]], ["one opened 0", "two opened 0"]), ["one opened", "two opened"]);
// A recorded outage keeps its cause, whatever the topology says today.
assert.deepEqual(past(rack, ["pve opened 0 o", "nas opened 1 o", "nas recovered 90 o", "pve recovered 99 o"], { o: "nas" }), ["nas+pve opened", "nas+pve recovered"]);
// The cause is not back yet, and a host whose Docker had stopped has no row.
assert.deepEqual(past(rack, ["db recovered 90 o", "web recovered 95 o"], { o: "pve" }), ["web+db recovered"]);
assert.deepEqual(past(rack, ["db opened 0 o", "web opened 1 o"], { o: "pve#docker" }), ["db+db+web opened docker"]);
// A node that is gone, the end of a check, and what older versions wrote.
assert.deepEqual(past(rack, ["pve opened 0", "gone opened 1", "db ended 2", "web ended 2"]), ["pve opened", "gone opened", "db ended", "web ended"]);

// A thousand failing nodes in one chain of hosts must not take minutes. They
// take a second or two, and more on a busy computer with other tests running.
const many = Array.from({ length: 1000 }, (_, i) => ["n" + i, i ? "n" + (i - 1) : null]);
const before = performance.now(), { n0 } = outages(many, [], Object.fromEntries(many.map(([id]) => [id, "err"])));
assert.equal(n0.length, 999);
assert.ok(performance.now() - before < 15_000, "too slow");
console.log("ok: causes of an outage, and what stops with a node");
