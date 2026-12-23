// Pure rules only: run after the api build. The addresses themselves are
// covered by e2e/tests/39-agent-reports.spec.ts.
import assert from "node:assert/strict";
import { agentProbeError, agentState, DUPLICATE_FOR_MS, isAgentProbe, takesTurns } from "../api/dist/agents/policy.js";
import { observedFrom, readReport } from "../api/dist/agents/report.js";
import { currentHealth } from "../api/dist/health/current.js";

const state = (quiet, more = {}) =>
  agentState({ quietMs: quiet * 1000, reported: true, lostAfterMs: 60_000, duplicate: false, ...more });
assert.deepEqual([0, 14, 15, 59, 60, 600].map(s => state(s)), ["ok", "ok", "late", "late", "lost", "lost"]);
assert.equal(state(30, { lostAfterMs: 30_000 }), "lost");
assert.equal(state(60, { hostAnswers: true }), "stopped");
assert.equal(state(60, { hostAnswers: false }), "lost");
assert.equal(state(3, { duplicate: true }), "duplicate");
// After a restart nobody is late until the whole wait has passed.
assert.deepEqual([3, 40, 60].map(s => state(s, { reported: false })), ["waiting", "waiting", "lost"]);

const agent = { type: "system", transport: "agent" };
assert.ok(isAgentProbe(agent));
assert.ok(![null, undefined, {}, { type: "system" }, { type: "tcp", transport: "agent" }].some(isAgentProbe));
assert.equal(agentProbeError({ ...agent, lostAfterMs: 180_000, checkPort: 22, host: "192.0.2.7" }), undefined);
for (const wrong of [{ lostAfterMs: 5000 }, { checkPort: 0 }, { checkPort: 70_000 }, { checkPort: "22" },
  { host: "http://192.0.2.7/x" }, { url: "http://192.0.2.7" }]) {
  assert.ok(agentProbeError({ ...agent, ...wrong }), JSON.stringify(wrong));
}

// A restart moves on. Two running copies of one key keep coming back.
const seen = new Map();
let current;
const speak = (id, at) => { const twice = takesTurns(seen, current, id, at); current = id; return twice; };
assert.deepEqual(["a", "a", "b", "b", "c"].map((id, i) => speak(id, i)), [false, false, false, false, false]);
assert.deepEqual(["b", "c"].map((id, i) => speak(id, 10 + i)), [true, true]);
assert.equal(speak("b", 20 + DUPLICATE_FOR_MS), false);

const metrics = { cpuPercent: 12.345, memoryUsed: 2 ** 30, memoryTotal: 4 * 2 ** 30, diskUsed: 9e9, diskTotal: 8e9, uptimeSeconds: 90_061 };
const good = { instance: "process-0001", version: "0.1.0", metrics };
assert.deepEqual(readReport(good), good);
for (const wrong of [null, [], "x", { ...good, instance: "short" }, { ...good, instance: "has space" }, { ...good, version: 1 }]) {
  assert.equal(readReport(wrong), null);
}
const hostile = readReport({ ...good, metrics: { cpuPercent: 101, memoryUsed: -1, diskTotal: "9", uptimeSeconds: Infinity }, command: "reboot",
  host: { name: "web\u0000-\u202e01", os: "x".repeat(5000), kernel: "\ud800", cpus: 1e9, env: { TOKEN: "secret" },
    addresses: [...Array(40)].map((_, i) => ({ name: "eth" + i, mac: "02:00:00:00:00:0G", ips: ["192.0.2.7", "<script>", 7] })) } });
assert.deepEqual(hostile.metrics, {});
assert.deepEqual(Object.keys(hostile).sort(), ["host", "instance", "metrics", "version"]);
assert.deepEqual(Object.keys(hostile.host).sort(), ["addresses", "kernel", "name", "os"]);
assert.equal(hostile.host.name, "web-01");
assert.equal(hostile.host.os.length, 128);
assert.ok(hostile.host.kernel.isWellFormed());
assert.equal(hostile.host.addresses.length, 16);
assert.deepEqual(hostile.host.addresses[0], { name: "eth0", ips: ["192.0.2.7"] });

assert.deepEqual(observedFrom({ os: "Debian GNU/Linux 12", kernel: "6.1.0" }, metrics), {
  os: "Debian GNU/Linux 12", kernel: "6.1.0", uptime: "1d 1h",
  metrics: { cpu: { pct: 12.3 }, mem: { used: 1, total: 4, unit: "GB" }, disk: { used: 7.5, total: 7.5, unit: "GB" } },
});
assert.deepEqual(observedFrom(undefined, {}), {});

// Readings are saved once a minute, so they must stay valid for longer than that.
const now = Date.parse("2026-01-01T00:02:00Z");
const health = { status: "ok", source: "agent", lastCheckedAt: "2026-01-01T00:00:30Z" };
const policy = { enabled: true, intervalMs: 30_000, freshnessMultiplier: 2 };
assert.equal(currentHealth({ probe: agent, observed: { health } }, policy, now).status, "ok");
assert.equal(currentHealth({ probe: { type: "system" }, observed: { health } }, policy, now).reason, "stale");
console.log("ok: silence, restarts, copied keys, untrusted reports, observed shape and freshness");
