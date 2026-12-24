import assert from "node:assert/strict";
import { countFailures, due, softwareReading } from "../api/dist/health/software-policy.js";

const policy = { type: "tcp", intervalMs: 60000, failureThreshold: 3 };
const record = status => ({ source: "tcp", status, lastCheckedAt: "2026-01-01T00:00:00Z" });
let last = softwareReading(policy, undefined, record("err"), 1000);
assert.equal(last.status, "warn");
assert.equal(due(policy, undefined, 1000, 30000), true);
assert.equal(due(policy, last, 31000, 30000), false);
assert.equal(due(policy, last, 61000, 30000), true);
assert.equal(due({ type: "tcp" }, last, 31000, 30000), true);
assert.equal(softwareReading({ type: "tcp" }, undefined, record("err"), 1000).status, "err");
for (const [outcome, expected] of [["err","warn"], ["err","err"], ["ok","ok"], ["err","warn"]]) {
  last = softwareReading(policy, last, record(outcome), last.startedAt + 60000);
  assert.equal(last.status, expected);
  assert.equal(last.samples.at(-1).status, outcome);
}
assert.equal(last.consecutiveFailures, 1);
for (let n = 0; n < 40; n++) last = softwareReading(policy, last, record("ok"), last.startedAt + 60000);
assert.equal(last.samples.length, 30);
assert.equal(last.consecutiveFailures, 0);
// The base check has no interval of its own and keeps no samples.
let base;
for (const [outcome, expected] of [["err","warn"], ["err","warn"], ["err","err"], ["unknown","unknown"], ["err","warn"]]) {
  base = countFailures(policy, base, record(outcome));
  assert.equal(base.status, expected);
}
assert.deepEqual(Object.keys(base).filter(k => ["samples", "startedAt"].includes(k)), []);
assert.equal(countFailures({ type: "tcp" }, undefined, record("err")).status, "err");
console.log("ok: software sweep intervals, consecutive failures, recovery, raw samples and rolling limit");
