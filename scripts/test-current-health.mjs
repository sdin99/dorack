// Run with the compiled API. These checks use a fixed clock and no network.
import assert from "node:assert/strict";
import { awaitRecheck, currentHealth } from "../api/dist/health/current.js";
import { due, softwareReading } from "../api/dist/health/software-policy.js";
import { validateNode } from "../api/dist/lib/validate.js";

const now = Date.parse("2026-01-01T12:00:00Z");
const policy = { enabled: true, intervalMs: 30000, freshnessMultiplier: 2 };
const read = (meta, options = {}) => currentHealth(meta, { ...policy, ...options }, now);
const sample = (status, age = 0) => ({ status, lastCheckedAt: new Date(now - age).toISOString() });
const probe = { type: "tcp", port: 5432 };
const one = (status, age) => ({ probe, observed: { health: sample(status, age) } });
const meta = {
  probe, software: ["redis", "postgresql"],
  softwareProbes: { postgresql: { ...probe, intervalMs: 300000 }, redis: { ...probe, intervalMs: 45000 } },
  observed: { health: sample("ok"), software: {
    postgresql: { health: sample("err", 120000) }, redis: { health: sample("warn", 70000) },
  } },
};

assert.equal(read({ maintenance: {} }, { enabled: false }).status, "maintenance");
assert.equal(read({ observed: meta.observed }).status, "unmonitored");
assert.equal(read({ probe }).reason, "pending");
assert.equal(read(meta, { enabled: false }).reason, "disabled");
assert.equal(read(one("ok", 60000)).status, "ok");
assert.equal(read(one("err", 60001)).reason, "stale");
assert.equal(read(one("ok", -1)).reason, "invalidTime");
assert.equal(read({ probe, observed: { health: {} } }).reason, "invalidTime");
assert.equal(read(one("ok", 89999), { freshnessMultiplier: 3 }).status, "ok");
assert.equal(read({ ...one("ok", 90000), probe: { ...probe, freshnessMultiplier: 2 } },
  { freshnessMultiplier: 5 }).reason, "stale");
assert.equal(read(meta).primary, "infra");
assert.equal(read(meta).status, "ok");
assert.deepEqual(read(meta).extraFailures, ["postgresql"]);
assert.equal(read(meta).checks.postgresql.validForMs, 600000);
assert.equal(read(meta).checks.redis.periodMs, 60000);
assert.equal(read(meta).checks.redis.status, "warn");
assert.equal(read({ ...meta, probe: null, statusPrimary: "missing" }).primary, "redis");
const primary = read({ ...meta, statusPrimary: "postgresql" });
assert.equal(primary.status, "err");
assert.deepEqual(primary.extraFailures, []);
assert.deepEqual(read({ ...meta, maintenance: {} }).extraFailures, []);
assert.equal(read({ ...meta, observed: { software: meta.observed.software } }).reason, "pending");
assert.equal(read({ ...meta, observed: { ...meta.observed, health: sample("ok", 70000) } }).reason, "stale");

const last = meta.observed.software.postgresql.health;
Object.assign(last, { startedAt: now - 1000, consecutiveFailures: 2, samples: [sample("err")] });
const reset = awaitRecheck(meta);
assert.equal(read(reset).reason, "pending");
assert.equal(read(reset).checks.postgresql.reason, "pending");
const old = reset.observed.software.postgresql.health;
assert.equal(old.samples.length, 1);
assert.equal(last.consecutiveFailures, 2);
assert.equal(due(meta.softwareProbes.postgresql, old, now, policy.intervalMs), true);
const next = softwareReading({ ...probe, failureThreshold: 3 }, old, sample("err"), now);
assert.equal(next.status, "warn");
assert.equal(next.consecutiveFailures, 1);
assert.equal(next.awaitingCheck, undefined);
for (const value of [0, 1, 2.5, 11, "3", null]) {
  const bad = { ...probe, freshnessMultiplier: value };
  for (const data of [{ probe: bad }, { softwareProbes: { redis: bad } }, { softwareSettings: { redis: { endpoint: bad } } }]) {
    assert.throws(() => validateNode({ meta: data }, { partial: true }), /freshnessMultiplier/);
  }
}
validateNode({ meta: { softwareProbes: { postgresql: {
  type: "postgresql", host: "db.example.com", port: 5432, database: "app", freshnessMultiplier: 10,
} } } }, { partial: true });
console.log("ok: six states, primary selection, exact expiry, overrides, secondary faults and fresh failure streak");
