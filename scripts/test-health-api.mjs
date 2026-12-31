// Pipe into a disposable Compose API container with the collector disabled.
// Exercise the real route handlers with simulated readings and a fixed policy.
// Importing the routes directly does not start any network probes.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
process.env.DORACK_HEALTH_ENABLED = "true";
process.env.DORACK_HEALTH_FRESHNESS_MULTIPLIER = "3";
process.env.DORACK_HEALTH_INTERVAL_MS = "30000";
const { db } = await import("./dist/db/index.js");
const { Hono } = await import("hono");
const { nodesRoutes: nodeHandlers } = await import("./dist/routes/nodes.js");
// Direct route tests omit server.ts, which signs people in.
const nodesRoutes = new Hono().use("*", async (c, next) => {
  c.set("auth", { kind: "session", scope: "write" });
  c.set("user", { id: randomUUID(), username: "admin", role: "admin" });
  await next();
}).route("/", nodeHandlers);
const { inventoryRoutes } = await import("./dist/routes/inventory.js");
const { archiveRoutes } = await import("./dist/routes/archive.js");
const sql = db.$client;
const id = "health-" + randomUUID();
const probe = { type: "tcp", host: "192.0.2.8", port: 5432 };
async function request(app, path, method = "GET", data, expected = 200) {
  const response = await app.request(path, { method, headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data) });
  assert.equal(response.status, expected, method + " " + path);
  return response.json();
}
const patch = (meta, status) => request(nodesRoutes, "/" + id, "PATCH", { meta }, status);
const get = () => request(nodesRoutes, "/" + id);
const sample = (status, age) => ({ status, source: "tcp", lastCheckedAt: new Date(Date.now() - age).toISOString() });
const observed = {
  health: sample("ok", 70000),
  software: { postgresql: { health: { ...sample("err", 5000), consecutiveFailures: 3, startedAt: Date.now() } } },
};
try {
  const created = await request(nodesRoutes, "/", "POST", { id, name: id, type: "vm", status: "err",
    meta: { probe, software: ["postgresql"], softwareProbes: { postgresql: probe } } }, 201);
  assert.equal(created.currentHealth.reason, "pending");
  await sql`update inventory.nodes set meta = meta || ${JSON.stringify({ observed })}::jsonb where id = ${id}`;
  const n = await get();
  assert.equal(n.editVersion, created.editVersion);
  assert.equal(n.status, "err");
  assert.equal(n.currentHealth.status, "ok");
  assert.deepEqual(n.currentHealth.extraFailures, ["postgresql"]);
  const inv = await request(inventoryRoutes, "/");
  assert.equal(inv.collector.freshnessMultiplier, 3);
  assert.deepEqual(inv.nodes.find(row => row.id === id).currentHealth, n.currentHealth);
  await patch({ probe: { ...probe, freshnessMultiplier: 11 } }, 400);
  const expired = await patch({ probe: { ...probe, freshnessMultiplier: 2 },
    softwareProbes: { postgresql: { ...probe, freshnessMultiplier: 4 } } });
  assert.deepEqual(expired.meta.observed, observed);
  assert.equal(expired.currentHealth.reason, "stale");
  assert.equal(expired.currentHealth.checks.postgresql.validForMs, 120000);
  const primary = await patch({ statusPrimary: "postgresql" });
  assert.equal(primary.currentHealth.status, "err");
  assert.deepEqual(primary.currentHealth.extraFailures, []);
  assert.equal((await patch({ maintenance: {} })).currentHealth.status, "maintenance");
  const resumed = await patch({ maintenance: null });
  assert.equal(resumed.currentHealth.reason, "pending");
  assert.equal(resumed.meta.observed.software.postgresql.health.consecutiveFailures, undefined);
  await sql`update inventory.nodes set meta = meta || ${JSON.stringify({ observed })}::jsonb where id = ${id}`;
  const archived = await request(nodesRoutes, "/" + id, "DELETE");
  await request(archiveRoutes, "/restore", "POST", { id, uid: n.uid, archivedAt: archived.archivedAt });
  assert.equal((await get()).currentHealth.reason, "pending");
  const moved = await patch({ probe: { ...probe, port: 5433 } });
  assert.equal(moved.meta.observed.health, undefined);
  assert.equal(moved.meta.observed.software.postgresql.health.status, "err");
  const stopped = await patch({ probe: null, softwareProbes: { postgresql: null } });
  assert.equal(stopped.currentHealth.status, "unmonitored");
  console.log("ok: node and inventory agreement, expiry override, maintenance, restore and endpoint isolation");
} finally {
  await sql`delete from inventory.nodes where id = ${id}`;
  await sql.end();
}
