// Run against the compiled API. Drizzle builds real SQL, the driver supplies
// synthetic rows. No credentials, database, collector or network required.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readStatusSummary } from "../api/dist/lib/status-summary.js";

const requireApi = createRequire(new URL("../api/dist/lib/status-summary.js", import.meta.url));
const { drizzle } = requireApi("drizzle-orm/pg-proxy");
const now = Date.parse("2026-01-01T12:00:00Z");
const policy = { enabled: true, intervalMs: 30000, freshnessMultiplier: 2 };
const uid = i => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
const probe = { type: "tcp", port: 5432 };
const sample = (status, age = 0) => ({ status, lastCheckedAt: new Date(now - age).toISOString() });
const one = (status, age) => ({ probe, observed: { health: sample(status, age) } });
const multi = (status, age = 0) => ({
  probe, softwareProbes: { a: probe, b: probe },
  observed: { health: sample("ok"), software: {
    a: { health: sample(status, age) }, b: { health: sample(status, age) },
  } },
});
const inventory = [
  one("ok"), one("ok", 60000), multi("warn"), multi("err", 60001),
  one("warn"), multi("err"), one("ok", 60001), {},
].map((meta, i) => ({ uid: uid(i), meta }));
const targets = inventory.map(row => row.uid);
function access(uids = targets) {
  return {
    grant: {
      id: "summary-1", issuerId: "admin", state: "active", scope: "status.summary.read",
      policyVersion: 1, expiresAtMs: now + 1000, nodeUids: [...uids],
    },
    issuer: { id: "admin", readableUids: new Set(uids) },
  };
}
const denied = reason => ({ ok: false, reason });
const success = summary => ({ ok: true, summary });
const expected = success({ ok: 4, warn: 1, err: 1, unknown: 1, unmonitored: 1, maintenance: 0 });

async function run({ rows = inventory, first = access(), last = first, end = now,
                     options = {}, rawRows, onQuery } = {}) {
  const queries = [];
  let reads = 0;
  const db = drizzle(async (sql, params) => {
    queries.push({ sql, params });
    onQuery?.();
    return { rows: rawRows ?? rows.filter(r => params.includes(r.uid) && !r.archivedAt)
      .map(r => [r.uid, r.meta]) };
  });
  const result = await readStatusSummary(db, async () => ++reads === 1 ? first : last,
    { ...policy, ...options }, () => reads === 1 ? now : end);
  return { result, queries, reads };
}
const baseline = await run();
assert.deepEqual(baseline.result, expected);
assert.equal(baseline.reads, 2);
assert.equal(baseline.queries.length, 1);
const [{ sql, params }] = baseline.queries;
assert.deepEqual(params, targets);
assert.match(sql, /^select "uid", "meta" from "inventory"\."nodes" where /);
assert.match(sql, /"uid" in \(\$1, .*\$8\) and .*"archived_at" is null/);
assert.doesNotMatch(sql, /\b(or|join|union)\b/i);

// Unselected children, clones, name/ID edits, free text and topology data
// must not affect even the serialized output.
const changed = inventory.map(r => ({ ...r, id: "renamed", name: "hidden",
  meta: { ...r.meta, notes: "hidden", softwareSettings: { a: { edgeIds: ["hidden"] } } } }));
changed.push({ uid: uid(9), parentId: "renamed", meta: one("err") });
assert.equal(JSON.stringify((await run({ rows: changed.reverse() })).result), JSON.stringify(expected));
assert.deepEqual((await run({ last: access([...targets].reverse()) })).result, expected);

async function check(meta, bucket, options) {
  const { result } = await run({ rows: [{ uid: uid(0), meta }], first: access([uid(0)]), options });
  const counts = { ok: 0, warn: 0, err: 0, unknown: 0, unmonitored: 0, maintenance: 0 };
  counts[bucket] = 1;
  assert.deepEqual(result, success(counts));
}
await check({ ...multi("err"), maintenance: {} }, "maintenance");
await check({ maintenance: {} }, "maintenance", { enabled: false });
await check({}, "unmonitored", { enabled: false });
await check(one("ok"), "unknown", { enabled: false });
await check({ probe }, "unknown");
await check(one("ok", -1), "unknown");
await check({ probe, observed: { health: { ...sample("ok"), awaitingCheck: true } } }, "unknown");
await check({ ...one("ok", 90000), probe: { ...probe, freshnessMultiplier: 3 } }, "ok");
await check({ ...multi("warn"), statusPrimary: "a" }, "warn");
await check({ ...multi("err", 90000), softwareProbes: { a: { ...probe, intervalMs: 60000 } } }, "err");

for (const [change, reason] of [
  [{ state: "revoked" }, "unauthorized"], [{ state: "suspended" }, "unauthorized"],
  [{ expiresAtMs: now }, "unauthorized"], [{ expiresAtMs: NaN }, "unauthorized"],
  [{ scope: "read" }, "forbidden"], [{ scope: "write" }, "forbidden"],
  [{ scope: "status.summary.read extra" }, "forbidden"], [{ policyVersion: 2 }, "forbidden"],
  [{ nodeUids: [] }, "forbidden"], [{ nodeUids: [uid(0), uid(0)] }, "forbidden"],
  [{ nodeUids: ["display-id"] }, "forbidden"], [{ issuerId: "different" }, "forbidden"],
]) {
  const first = access();
  Object.assign(first.grant, change);
  const attempt = await run({ first });
  assert.deepEqual(attempt.result, denied(reason));
  assert.equal(attempt.queries.length, 0);
  assert.deepEqual((await run({ last: first })).result, denied(reason));
}
const lost = access();
lost.issuer.readableUids.delete(uid(1));
for (const first of [null, lost, access(["display-id"]), { ...access(), issuer: null }]) {
  const attempt = await run({ first });
  assert.deepEqual(attempt.result, denied(first ? "forbidden" : "unauthorized"));
  assert.equal(attempt.queries.length, 0);
}
assert.deepEqual((await run({ last: lost })).result, denied("forbidden"));
assert.deepEqual((await run({ last: null })).result, denied("unauthorized"));
const extended = access();
extended.grant.expiresAtMs += 1000;
assert.deepEqual((await run({ last: extended })).result, denied("forbidden"));
assert.deepEqual((await run({ end: now + 1000 })).result, denied("unauthorized"));
assert.deepEqual((await run({ last: access([...targets.slice(1), uid(9)]) })).result, denied("forbidden"));
const switched = access();
assert.deepEqual((await run({ first: switched, onQuery: () => { switched.grant.id = "other"; } })).result,
  denied("forbidden"));

// Partial sets, reused display IDs and an inconsistent storage adapter.
for (const replacement of [[], [{ ...inventory[0], archivedAt: new Date(now) }],
  [{ ...inventory[0], uid: uid(9) }]]) {
  assert.deepEqual((await run({ rows: [...inventory.slice(1), ...replacement] })).result, denied("forbidden"));
}
for (const rawRows of [[[uid(9), {}]], [[uid(0), {}], [uid(0), {}]]]) {
  assert.deepEqual((await run({ rawRows })).result, denied("unavailable"));
}
for (const status of ["hidden", "__proto__", "constructor", ["ok"]]) {
  assert.deepEqual((await run({ rows: [{ uid: uid(0), meta: one(status) }], first: access([uid(0)]) })).result,
    denied("unavailable"));
}
assert.deepEqual((await run({ options: { intervalMs: NaN } })).result, denied("unavailable"));
const fail = () => { throw new Error("private diagnostic"); };
assert.deepEqual((await run({ onQuery: fail })).result, denied("unavailable"));
assert.deepEqual(await readStatusSummary(null, fail, policy), denied("unavailable"));
let grantReads = 0;
const db = drizzle(async () => ({ rows: [[uid(0), one("ok")]] }));
assert.deepEqual(await readStatusSummary(db, async () => ++grantReads === 1 ? access([uid(0)]) : fail(),
  policy, () => now), denied("unavailable"));
assert.equal(grantReads, 2);
console.log("ok: status summary scope, SQL boundaries, six counts, health, revocation and failure isolation");
