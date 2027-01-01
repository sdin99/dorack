// Run only in the disposable Compose test database, with no live collector.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
process.env.DORACK_HEALTH_ENABLED = "true";
const { db } = await import("./dist/db/index.js");
const { nodes } = await import("./dist/db/schema.js");
const { Hono } = await import("hono");
const { nodesRoutes: nodeHandlers } = await import("./dist/routes/nodes.js");
// Direct route tests omit server.ts, which signs people in.
const nodesRoutes = new Hono().use("*", async (c, next) => {
  c.set("auth", { kind: "session", scope: "write" });
  c.set("user", { id: randomUUID(), username: "admin", role: "admin" });
  await next();
}).route("/", nodeHandlers);
const { archiveRoutes } = await import("./dist/routes/archive.js");
const { alertsRoutes } = await import("./dist/routes/alerts.js");
const { eventsRoutes } = await import("./dist/routes/events.js");
const { eventBus } = await import("./dist/events.js");
const { persist } = await import("./dist/health/collector.js");
const { endMonitoring } = await import("./dist/health/incidents.js");
const sql = db.$client;
const id = "incident-" + randomUUID();
const probe = { type: "tcp", host: "192.0.2.8", port: 5432 };
const redis = { ...probe, port: 6379 };
const data = { id, name: id, type: "vm", meta: { probe, statusPrimary: "postgresql",
  software: ["postgresql", "redis"], softwareProbes: { postgresql: probe, redis } } };
async function request(app, path, method = "GET", body) {
  const response = await app.request(path, { method, headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body) });
  assert.ok(response.ok, method + " " + path + " " + response.status);
  return response.json();
}
const patch = meta => request(nodesRoutes, "/" + id, "PATCH", { meta });
const current = async () => (await db.select().from(nodes).where(eq(nodes.id, id)))[0];
let sequence = 0;
const reading = status => ({ record: { source: "tcp", status, latencyMs: ++sequence,
  message: "private data", lastCheckedAt: new Date().toISOString() } });
const sweep = (node, pg, cache, infra = "ok") =>
  persist(node, reading(infra), [["postgresql", reading(pg)], ["redis", reading(cache)]]);
const changes = [];
eventBus.on("event", event => changes.push(event.type));
const reader = (await eventsRoutes.request("/")).body.getReader();
const next = async () => {
  const timer = setTimeout(() => reader.cancel(), 5000);
  try { return new TextDecoder().decode((await reader.read()).value); }
  finally { clearTimeout(timer); }
};
let uid;
try {
  assert.match(await next(), /event: connected/);
  ({ uid } = await request(nodesRoutes, "/", "POST", data));
  assert.match(await next(), /event: inventory.changed/);
  const history = async (path = "/") => (await request(alertsRoutes, path)).filter(a => a.nodeUid === uid);
  const open = async () => (await history("/?view=bell")).filter(a => a.eventKind === "opened" && !a.closedAt);
  const first = await current();
  const races = await Promise.all([sweep(first, "err", "err"), sweep(first, "err", "err")]);
  assert.equal(races.filter(Boolean).length, 1);
  assert.match(await next(), /event: health.changed/);
  assert.deepEqual(changes.splice(0), ["inventory.changed", "health.changed"]);
  assert.deepEqual((await open()).map(a => a.checkKey).sort(), ["postgresql", "redis"]);
  assert.doesNotMatch(JSON.stringify(await history()), /private data|192\.0\.2\.8/);
  await sweep(await current(), "err", "err");
  assert.equal((await history()).length, 2);
  assert.deepEqual(changes, []);

  // A failed history write must roll back the reading and both closures.
  const snapshot = await current();
  await sql`alter table monitoring.alerts add constraint reject_test_recovery
    check (node_id not like 'incident-%' or event_kind <> 'recovered') not valid`;
  try {
    await assert.rejects(sweep(snapshot, "ok", "ok"), err => (err.cause ?? err).code === "23514");
    assert.deepEqual(await current(), snapshot);
    assert.equal((await open()).length, 2);
    assert.deepEqual(changes, []);
  } finally {
    await sql`alter table monitoring.alerts drop constraint reject_test_recovery`;
  }

  const expired = reading("ok");
  expired.record.lastCheckedAt = "2000-01-01T00:00:00Z";
  await persist(snapshot, reading("ok"), [["postgresql", expired], ["redis", reading("err")]]);
  assert.equal((await open()).length, 2);
  await sweep(await current(), "ok", "err");
  assert.deepEqual((await open()).map(a => a.checkKey), ["redis"]);
  const pg = (await history()).filter(a => a.checkKey === "postgresql");
  assert.equal(pg.length, 2);
  assert.equal(pg[0].incidentId, pg[1].incidentId);
  assert.equal(pg.find(a => a.eventKind === "opened").closedAt, pg.find(a => a.eventKind === "recovered").createdAt);
  await sweep(await current(), "ok", "warn");
  await sweep(await current(), "ok", "unknown");
  const stale = await current();
  await patch({ maintenance: {} });
  assert.equal(await sweep(stale, "ok", "ok"), false);
  assert.equal(await sweep(await current(), "ok", "ok"), false);
  await patch({ maintenance: null, statusPrimary: "infra" });
  await patch({ softwareProbes: { redis: { ...redis, freshnessMultiplier: 4 } } });
  assert.equal((await open()).length, 1);
  await patch({ softwareProbes: { redis: { ...redis, port: 6380 } } });
  assert.equal((await open()).length, 0);
  assert.equal((await history()).filter(a => a.eventKind === "ended").length, 1);
  await sweep(await current(), "err", "ok", "err");
  assert.equal((await open()).length, 2);
  assert.notEqual((await open()).find(a => a.checkKey === "postgresql").incidentId, pg[0].incidentId);
  await patch({ softwareProbes: { postgresql: null } });
  assert.deepEqual((await open()).map(a => a.checkKey), ["infra"]);
  // A renamed custom application keeps its check identity and the label
  // recorded at the beginning of the incident, even after unregistration.
  const key = "custom-" + randomUUID().replaceAll("-", "");
  const profile = name => ({ custom: { name, icon: "code", version: "1" }, memo: "private data" });
  await patch({ software: ["postgresql", "redis", key], softwareSettings: { [key]: profile("Pulse API") },
    softwareProbes: { [key]: { ...probe, port: 8080 } } });
  const fault = async () => persist(await current(), reading("err"), [[key, reading("err")], ["redis", reading("ok")]]);
  await fault();
  await patch({ softwareSettings: { [key]: profile("Pulse API v2") } });
  await fault();
  assert.equal((await open()).filter(a => a.checkKey === key).length, 1);
  await patch({ software: ["postgresql", "redis"] });
  const events = (await history()).filter(a => a.checkKey === key);
  assert.equal(events.length, 2);
  assert.equal(events[0].incidentId, events[1].incidentId);
  assert.ok(events.every(a => a.detail === "Pulse API"));
  assert.doesNotMatch(JSON.stringify(events), /private data|192\.0\.2\.8/);
  console.log("ok: custom check history survives rename and unregistration");
  // Active incidents remain visible even when the recent event page is full.
  const renamed = id + "-moved";
  await request(nodesRoutes, "/" + id, "PATCH", { id: renamed });
  assert.equal((await open())[0].nodeId, renamed);
  await request(nodesRoutes, "/" + renamed, "PATCH", { id });
  const active = (await open())[0];
  await sql`insert into monitoring.alerts (node_uid, node_id, check_key, incident_id, event_kind, severity, title)
    select ${uid}, ${id}, 'redis', gen_random_uuid(), 'recovered', 'ok', 'Test recovery' from generate_series(1, 110)`;
  const bell = await history("/?view=bell");
  assert.equal(bell.length, 101);
  assert.equal(bell[0].id, active.id);
  assert.ok((await history()).length > 110);
  // A recovery belongs to the outage of its failure, and the limit does not cut an outage in two.
  const [outage] = await sql`insert into monitoring.outages (node_uid, check_key, opened) values (${uid}, 'infra', '{}') returning id`;
  const before = (await history("/?view=bell")).filter(a => a.eventKind === "opened" && !a.closedAt).length;
  await sql`insert into monitoring.alerts (node_uid, node_id, check_key, incident_id, event_kind, severity, title, outage_id, closed_at, created_at)
    select ${uid}, ${id}, 'past-' || n, gen_random_uuid(), 'opened', 'err', 'Test failure', ${outage.id}, now(), (now() AT TIME ZONE 'UTC') + n * interval '1 second' from generate_series(1, 130) n`;
  const whole = await history("/?view=bell");
  assert.equal(whole.filter(a => a.outageId === outage.id).length, 130);
  assert.ok(whole.filter(a => a.outageId).every(a => a.cause.nodeUid === uid && a.cause.checkKey === "infra") && whole.filter(a => !a.outageId).every(a => a.cause === null));
  assert.equal(whole.length, before + 130);
  await sql`insert into monitoring.alerts (node_uid, node_id, check_key, incident_id, event_kind, severity, title, outage_id, created_at)
    values (${uid}, ${id}, 'linked', gen_random_uuid(), 'opened', 'err', 'Test failure', ${outage.id}, '2026-01-01')`;
  await db.transaction(tx => endMonitoring(tx, { uid, id }, ["linked"]));
  assert.deepEqual((await history()).filter(a => a.checkKey === "linked").map(a => [a.eventKind, a.outageId]), [["ended", outage.id], ["opened", outage.id]]);
  await sql`delete from monitoring.alerts where outage_id = ${outage.id}`;
  await sql`delete from monitoring.outages where id = ${outage.id}`;
  const { archivedAt } = await request(nodesRoutes, "/" + id, "DELETE");
  assert.equal((await open()).length, 1);
  await request(archiveRoutes, "/purge", "POST", { id, uid, archivedAt });
  assert.equal((await open()).length, 0);
  const reused = await request(nodesRoutes, "/", "POST", data);
  assert.notEqual(reused.uid, uid);
  assert.ok((await history()).every(a => a.nodeId === null));
  console.log("ok: SSE, per-check concurrency, rollback, deduplication, partial recovery, maintenance, target changes, rename, history limit, purge and reuse");
} finally {
  await reader.cancel();
  if (uid) await sql`delete from monitoring.alerts where node_uid = ${uid}`;
  await sql`delete from inventory.nodes where id = ${id} or uid = ${uid ?? null}`;
  await sql.end();
}
