// What the check of a database cluster says about each state it can be in.
//
// The base document is one CloudNativePG 1.31 wrote on a live cluster, cut
// down to what the check reads: three instances, no backup. Every case changes
// the one or two fields that state changes. The conditions of a backup were
// copied from the same operator with a broken and a working one set up.
//
//   pnpm --dir api build && node scripts/test-database-clusters.mjs
import assert from "node:assert/strict";
import { cnpgEngine, cnpgFailure, cnpgShort, cnpgSummary, probeCnpg } from "../api/dist/health/adapters/cnpg.js";

const image = "ghcr.io/cloudnative-pg/postgresql:19.0-system-trixie";
const healthy = {
  metadata: { name: "orders-db", namespace: "shop" },
  spec: { instances: 3, storage: { size: "1Gi" }, walStorage: { size: "512Mi" } },
  status: {
    phase: "Cluster in healthy state", instances: 3, readyInstances: 3, currentPrimary: "orders-db-1", image,
    pgDataImageInfo: { image, majorVersion: 19 },
    conditions: [
      { type: "Ready", status: "True", reason: "ClusterIsReady", message: "Cluster is Ready" },
      // ‼ This cluster has no backup at all. The operator says this anyway.
      { type: "ContinuousArchiving", status: "True", reason: "ContinuousArchivingSuccess", message: "Continuous archiving is working" },
    ],
  },
};
const change = (edit) => { const c = structuredClone(healthy); edit(c); return c; };
const condition = (c, type, status, extra) => {
  c.status.conditions = [...c.status.conditions.filter(x => x.type !== type), { type, status, ...extra }];
};
const pod = (name, ready, labels = {}) => ({ metadata: { name, labels: { "cnpg.io/cluster": "orders-db", ...labels } },
  status: { conditions: [{ type: "Ready", status: ready ? "True" : "False" }] } });
// Without pods, as where reading them is not allowed, the operator's count is used.
const probe = async (cluster, stores = {}, pods) => {
  const asked = [];
  const r = await probeCnpg("shop", "orders-db", async path => {
    asked.push(path);
    if (path === "/apis/postgresql.cnpg.io/v1/namespaces/shop/clusters/orders-db") return structuredClone(cluster);
    if (pods && path === "/api/v1/namespaces/shop/pods?labelSelector=cnpg.io/cluster=orders-db") return { items: pods };
    const store = stores[path.split("/").at(-1)];
    if (store) return store;
    throw new Error(`k8s 403 on ${path}: forbidden`);
  }, () => 7);
  // As it is after a trip through the database.
  return { ...r, observed: JSON.parse(JSON.stringify(r.observed)), keys: Object.keys(r.observed), asked };
};
const barman = (c) => { c.spec.backup = { barmanObjectStore: { destinationPath: "s3://backups/" } }; };
const plugin = (c, more = {}) => {
  c.spec.plugins = [{ name: "barman-cloud.cloudnative-pg.io", isWALArchiver: true, parameters: { barmanObjectName: "store" }, ...more }];
};
let count = 0;
const check = async (name, cluster, want, stores, pods) => {
  const r = await probe(cluster, stores, pods);
  assert.equal(`${r.status}: ${r.message}`, want.says, name);
  for (const [key, value] of Object.entries(want.observed ?? {})) assert.deepEqual(r.observed[key], value, `${name}: ${key}`);
  // Whatever a state leaves out has to be cleared, not kept from last time.
  assert.deepEqual(r.keys, ["engine", "operator", "instances", "primary", "storage", "backup", "lastBackup", "failedBackup", "archiving"], name);
  count++;
  return r;
};
const none = { backup: undefined, lastBackup: undefined, failedBackup: undefined, archiving: undefined };

await check("healthy, and no word about a backup that does not exist", healthy, { says: "ok: 3/3 instances ready", observed: {
  engine: "PostgreSQL 19.0", operator: "CloudNativePG", instances: "3 / 3", primary: "orders-db-1", storage: "1Gi (WAL 512Mi)", ...none } });
await check("one instance down", change(c => { c.status.readyInstances = 2; c.status.phase = "Waiting for the instances to become active"; }),
  { says: "warn: 2/3 instances ready · Waiting for the instances to become active" });
await check("all ready, and still switching over", change(c => { c.status.phase = "Switchover in progress"; }), { says: "warn: 3/3 instances ready · Switchover in progress" });
await check("nothing left", change(c => { delete c.status.readyInstances; c.status.phase = "Failing over"; }), { says: "err: 0/3 instances ready · Failing over" });
await check("being created", change(c => { delete c.status.readyInstances; delete c.status.currentPrimary; c.status.phase = "Setting up primary"; }),
  { says: "warn: 0/3 instances ready · Setting up primary", observed: { primary: undefined } });
await check("created a moment ago", change(c => { c.status = {}; }), { says: "warn: 0/3 instances ready", observed: { engine: "PostgreSQL" } });
await check("beyond repair", change(c => { c.status.phase = "Cluster is unrecoverable and needs manual intervention"; }),
  { says: "err: 3/3 instances ready · Cluster is unrecoverable and needs manual intervention" });
await check("hibernated", change(c => { delete c.status.readyInstances; c.metadata.annotations = { "cnpg.io/hibernation": "on" }; }), { says: "unknown: hibernated" });

// Seen on a live cluster: the operator crashed, and its last word stayed.
const up = [1, 2, 3].map(n => pod("orders-db-" + n, true));
await check("the pods agree", healthy, { says: "ok: 3/3 instances ready" }, {}, up);
await check("everything down, and the operator too", healthy, { says: "err: 0/3 instances ready" }, {}, up.map(p => pod(p.metadata.name, false)));
await check("jobs and poolers are no instances", healthy, { says: "warn: 1/3 instances ready" }, {},
  [up[0], pod("orders-db-2-join", true, { "cnpg.io/jobRole": "join" }), pod("pooler-rw-1", true, { "cnpg.io/poolerName": "pooler-rw" })]);

await check("a backup set up and never run", change(c => { barman(c); c.status.conditions.pop(); }), { says: "ok: 3/3 instances ready",
  observed: { backup: ["Built-in Barman Cloud"], lastBackup: "none yet", failedBackup: undefined, archiving: "not started" } });
await check("a backup that works", change(c => { barman(c); c.status.lastSuccessfulBackup = "2026-12-25T03:00:00Z"; c.status.lastFailedBackup = "2026-12-20T03:00:00Z";
  condition(c, "LastBackupSucceeded", "True", { lastTransitionTime: "2026-12-21T03:00:00Z" }); }), { says: "ok: 3/3 instances ready",
  observed: { lastBackup: "2026-12-25T03:00:00Z", failedBackup: undefined, archiving: "working" } });
await check("a backup that fails, and archiving with it", change(c => { barman(c); c.status.lastFailedBackup = "2026-12-25T03:00:00Z";
  condition(c, "LastBackupSucceeded", "False", { reason: "LastBackupFailed", lastTransitionTime: "2026-12-25T03:00:01Z" }); condition(c, "ContinuousArchiving", "False"); }),
  { says: "warn: 3/3 instances ready · last backup failed · WAL archiving failed", observed: { lastBackup: "none yet", failedBackup: "2026-12-25T03:00:00Z", archiving: "failing" } });
await check("a backup that is running", change(c => { barman(c); condition(c, "LastBackupSucceeded", "False", { reason: "BackupStarted" }); }), { says: "ok: 3/3 instances ready" });
await check("snapshots do not archive", change(c => { c.spec.backup = { volumeSnapshot: { className: "fast" } };
  c.status.lastSuccessfulBackupByMethod = { volumeSnapshot: "2026-12-25T03:00:00Z" }; }), { says: "ok: 3/3 instances ready",
  observed: { backup: ["Volume snapshot"], lastBackup: "2026-12-25T03:00:00Z", archiving: undefined } });
await check("a retention policy alone is no backup", change(c => { c.spec.backup = { target: "prefer-standby" }; }), { says: "ok: 3/3 instances ready", observed: none });

// The plugin keeps its times in an object of its own, by the name of the server.
const window = { lastSuccessfulBackupTime: "2026-12-25T03:00:00Z", lastFailedBackupTime: "2026-12-24T03:00:00Z" };
const stored = await check("the plugin", change(c => plugin(c)), { says: "ok: 3/3 instances ready",
  observed: { backup: ["Barman Cloud plugin"], lastBackup: "2026-12-25T03:00:00Z", failedBackup: undefined, archiving: "working" } },
  { store: { status: { serverRecoveryWindow: { "orders-db": window } } } });
assert.equal(stored.asked[2], "/apis/barmancloud.cnpg.io/v1/namespaces/shop/objectstores/store");
await check("the plugin under another server name", change(c => plugin(c, { parameters: { barmanObjectName: "store", serverName: "old" } })),
  { says: "ok: 3/3 instances ready", observed: { lastBackup: "2026-12-01T03:00:00Z" } },
  { store: { status: { serverRecoveryWindow: { "orders-db": window, old: { lastSuccessfulBackupTime: "2026-12-01T03:00:00Z" } } } } });
await check("the plugin, but its object cannot be read", change(c => plugin(c)), { says: "ok: 3/3 instances ready",
  observed: { backup: ["Barman Cloud plugin"], lastBackup: undefined } });
await check("a plugin that is switched off", change(c => plugin(c, { enabled: false })), { says: "ok: 3/3 instances ready", observed: none });
await check("a plugin that has nothing to do with backups", change(c => { c.spec.plugins = [{ name: "hello.example.com" }]; }), { says: "ok: 3/3 instances ready", observed: none });

for (const [tag, engine] of [["postgresql:18.1", "18.1"], ["postgresql:17.6-bookworm@sha256:" + "0".repeat(64), "17.6"], ["postgresql@sha256:" + "0".repeat(64), "19"],
  ["registry.example.com:5000/pg:16", "16"], ["registry.example.com:5000/pg", "19"], ["postgresql:edge", "19"]])
  assert.equal(cnpgEngine(change(c => { c.status.image = tag; })), "PostgreSQL " + engine, tag);
assert.deepEqual(cnpgSummary(healthy), { name: "orders-db", operator: "cnpg", engine: "PostgreSQL 19.0", ready: 3, instances: 3 });
assert.equal(cnpgSummary(healthy, [up[0], { metadata: { name: "web" } }]).ready, 1);
// To its namespace it is one more thing that should be running.
assert.equal(cnpgShort(healthy, up), false);
assert.equal(cnpgShort(healthy, []), true);
assert.equal(cnpgShort(change(c => { c.metadata.annotations = { "cnpg.io/hibernation": "on" }; }), []), false);

// What the api server answers in each case, as k8sGet passes it on.
const path = "/apis/postgresql.cnpg.io/v1/namespaces/shop/clusters/orders-db";
assert.equal(cnpgFailure(`k8s 403 on ${path}: {"kind":"Status","status":"Failure"}`).status, "unknown");
assert.deepEqual(cnpgFailure(`k8s 404 on ${path}: 404 page not found\n`), { status: "unknown", message: "CloudNativePG is not installed" });
assert.deepEqual(cnpgFailure(`k8s 404 on ${path}: {"kind":"Status","reason":"NotFound"}`), { status: "err", message: "database cluster not found" });
assert.equal(cnpgFailure("k8s timeout after 5000ms").status, "unknown");
console.log(`database clusters: ${count} states, versions and failures read as they should`);
