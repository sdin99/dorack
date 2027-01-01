// Pure rules only: run after the api build. The addresses themselves are
// covered by e2e/tests/39-agent-reports.spec.ts.
import assert from "node:assert/strict";
import { programOf, versionOf, versionsOf } from "../api/dist/agents/containers.js";
import {
  agentProbeError, agentState, agentStatus, containerProbeError, containerState, DUPLICATE_FOR_MS, isAgentProbe, takesTurns,
} from "../api/dist/agents/policy.js";
import { AGENT_VERSION, newer, wayToUpdate } from "../api/dist/agents/release.js";
import { observedFrom, readReport } from "../api/dist/agents/report.js";
import { currentHealth } from "../api/dist/health/current.js";

const state = (quiet, more = {}) =>
  agentState({ quietMs: quiet * 1000, reported: true, lostAfterMs: 60_000, duplicate: false, ...more });
assert.deepEqual([0, 14, 15, 59, 60, 600].map(s => state(s)), ["ok", "ok", "late", "late", "lost", "lost"]);
assert.equal(state(30, { lostAfterMs: 30_000 }), "lost");
assert.equal(state(60, { hostAnswers: true }), "stopped");
assert.equal(state(60, { hostAnswers: false }), "lost");
assert.equal(state(3, { duplicate: true }), "duplicate");
// What it said before it went silent only gives the silence a name.
assert.equal(state(60, { stopping: "host" }), "shutdown");
assert.equal(state(60, { stopping: "agent" }), "quit");
assert.equal(state(20, { stopping: "host" }), "late");
assert.equal(state(60, { stopping: "host", hostAnswers: true }), "stopped");
for (const quiet of ["shutdown", "quit"]) assert.equal(agentStatus[quiet].status, agentStatus.lost.status, "it raises the same alert");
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

assert.deepEqual(observedFrom({ host: { os: "Debian GNU/Linux 12", kernel: "6.1.0", programs: { nginx: "1.26.3" } }, metrics }), {
  os: "Debian GNU/Linux 12", kernel: "6.1.0", uptime: "1d 1h", versions: { nginx: "1.26.3" },
  metrics: { cpu: { pct: 12.3 }, mem: { used: 1, total: 4, unit: "GB" }, disk: { used: 7.5, total: 7.5, unit: "GB" } },
});
assert.deepEqual(observedFrom({}), {});

// GPUs: only known fields, equal ones named once, and shared memory is no VRAM.
const card4090 = { name: "NVIDIA GeForce RTX 4090", percent: 97.4, memoryUsed: 20 * 2 ** 30, memoryTotal: 24_564 * 2 ** 20, celsius: 61.7, watts: 402.4 };
const withGpus = gpus => readReport({ ...good, metrics: { ...metrics, gpus } }).metrics;
assert.deepEqual(withGpus([card4090, { name: "GPU", integrated: true, percent: 0 }]).gpus, [card4090, { name: "GPU", integrated: true, percent: 0 }]);
assert.deepEqual(withGpus([{ name: "x\u202e".repeat(99), integrated: "yes", percent: 101, memoryTotal: -1, celsius: 1e9, watts: "9", serial: "secret" }, 7]).gpus,
  [{ name: "x".repeat(64) }, {}]);
assert.equal(withGpus(Array(99).fill(card4090)).gpus.length, 16);
for (const none of [[], "x", undefined]) assert.equal("gpus" in withGpus(none), false);
const seenGpus = gpus => { const { gpu, vram, gpus: all } = observedFrom({ metrics: { gpus } }); return { gpu, vram, all }; };
assert.deepEqual(seenGpus([card4090, card4090, { name: "NVIDIA T400", percent: 0, memoryUsed: 0, memoryTotal: 4 * 2 ** 30 }]), {
  gpu: "NVIDIA GeForce RTX 4090 × 2, NVIDIA T400", vram: "52 GB",
  all: [...Array(2).fill({ name: "NVIDIA GeForce RTX 4090", pct: 97, vram: { used: 20, total: 24, unit: "GB" }, celsius: 62, watts: 402 }),
    { name: "NVIDIA T400", pct: 0, vram: { used: 0, total: 4, unit: "GB" } }] });
assert.deepEqual(seenGpus([{ name: "NVIDIA GB10", percent: 41 }]), { gpu: "NVIDIA GB10", vram: undefined, all: [{ name: "NVIDIA GB10", pct: 41 }] });
assert.equal("gpu" in observedFrom({ metrics }), false);

// The address of a node is the one of its first network card, not of a VPN.
const vpn = { name: "tailscale0", ips: ["203.0.113.9"] };
const card = (name, ...ips) => ({ name, mac: "02:00:00:00:00:01", ips });
for (const [addresses, ip, mac] of [
  [[vpn, card("eth0", "2001:db8::7", "192.0.2.7"), card("eth1", "198.51.100.7")], "192.0.2.7", "02:00:00:00:00:01"],
  [[card("eth0", "2001:db8::7"), vpn], "203.0.113.9", undefined],
  [[card("eth0", "2001:db8::7")], "2001:db8::7", "02:00:00:00:00:01"],
  [[{ name: "eth0", ips: [] }], undefined, undefined], [undefined, undefined, undefined],
]) {
  const seen = observedFrom({ host: { name: "web-01", cpus: 4, addresses } });
  assert.deepEqual([seen.hostname, seen.vcpu, seen.ip, seen.mac], ["web-01", 4, ip, mac]);
  assert.equal(Object.values(seen).includes(undefined), false);
}

// Programs: a name, never what it was started with, and no more than eight.
const busiest = top => readReport({ ...good, processes: { state: "on", top } }).processes.top;
assert.deepEqual(busiest([{ name: "postgres\u202e", service: "postgresql@customer.service", count: 9, cpu: 12.5, memory: 2 ** 30, command: "--password=secret", pid: 7 }]),
  [{ name: "postgres", service: "postgresql", count: 9, cpu: 12.5, memory: 2 ** 30 }]);
assert.deepEqual(busiest([{ name: "x".repeat(500), service: 7, count: -1, cpu: 101, memory: "9" }, { cpu: 1 }, 7]), [{ name: "x".repeat(64), count: 1, cpu: 0, memory: 0 }]);
assert.equal(busiest(Array(99).fill({ name: "x" })).length, 8);
assert.deepEqual(readReport({ ...good, processes: { state: "hidden", top: [{ name: "x" }] } }).processes, { state: "hidden" });
for (const none of [{ state: "all" }, [], "on"]) assert.equal("processes" in readReport({ ...good, processes: none }), false);
assert.deepEqual(readReport({ ...good, metrics: { netIn: 1e6, netOut: -1, diskRead: "9", oomKills: 3 } }).metrics, { netIn: 1e6, oomKills: 3 });
assert.deepEqual(["host", "agent", "reboot", 1].map(stopping => readReport({ ...good, stopping }).stopping), ["host", "agent", undefined, undefined]);

// Updates: known results and plain versions only.
const said = update => readReport({ ...good, update }).update;
assert.deepEqual(said({ state: "on", version: "0.5.0", result: "stopped", url: "http://192.0.2.7" }), { state: "on", version: "0.5.0", result: "stopped" });
assert.deepEqual(said({ state: "on", version: "0.5.0; reboot", result: "stopped" }), { state: "on" });
assert.deepEqual(said({ state: "on", version: "0.5.0", result: "fine" }), { state: "on", version: "0.5.0" });
assert.equal(said({ state: "always" }), undefined);
assert.deepEqual([["0.10.0", "0.9.9"], ["1.0.0", "0.99.99"], ["0.4.0", "0.4.0"], ["0.4.0", "0.5.0"], ["0.4", "0.3.0"], ["0.4.0", "dev"], ["0.4.0", undefined], ["0.4.0-rc1", "0.3.0"]]
  .map(([a, b]) => newer(a, b)), [true, true, false, false, false, false, false, false]);
const here = dorack => readReport({ ...good, dorack }).dorack, id = "7500000000000000001";
assert.deepEqual(here({ state: "on", id, version: "0.23.0", result: "trying", step: 3, folder: "/srv/dorack" }), { state: "on", id, version: "0.23.0", result: "trying", step: 3 });
assert.deepEqual(here({ state: "on", id: "1; DROP", version: "latest", result: "stopped", step: 2 }), { state: "on" });
assert.deepEqual(here({ state: "off", id: 7, version: "0.23.0", result: "made up", step: 9 }), { state: "off", version: "0.23.0" });
assert.deepEqual(here({ state: "on", id, version: "0.23.0", result: "stopped", step: 4 }), { state: "on", id, version: "0.23.0", result: "stopped" });
for (const wrong of [undefined, null, "on", {}, { state: "yes" }]) assert.equal(here(wrong), undefined);
assert.equal(wayToUpdate({ version: AGENT_VERSION, update: { state: "on" } }), null);
assert.deepEqual([{ state: "on" }, { state: "off" }, { state: "http" }, undefined].map(update => wayToUpdate({ version: "0.3.0", update })), ["button", "command", "command", "command"]);

// Containers: only known fields, and a version only where it is certain.
const listed = readReport({ ...good, host: { programs: { nginx: "1.26.3", "<b>": "1", docker: 28 } }, docker: { state: "on", engine: "28.4.0", total: 300,
  containers: [{ name: "web", image: "nginx:1.27", state: "running", env: ["TOKEN=secret"], exitCode: "0" }, { state: "running" },
    ...[...Array(299)].map((_, i) => ({ name: "c" + i, state: "exited", exitCode: 137 }))] } });
assert.deepEqual(listed.host, { programs: { nginx: "1.26.3" } });
assert.equal(listed.docker.containers.length, 199);
assert.deepEqual(listed.docker.containers[0], { name: "web", image: "nginx:1.27", state: "running" });
assert.deepEqual(readReport({ ...good, docker: { state: "off", containers: [{ name: "x", state: "running" }] } }).docker, { state: "off" });
assert.equal("docker" in readReport({ ...good, docker: { state: "rooted" } }), false);

for (const [image, program] of [["nginx:1.27", "nginx"], ["docker.io/library/redis", "redis"], ["lscr.io/linuxserver/jellyfin:stable", "jellyfin"],
  ["ghcr.io/home-assistant/home-assistant:2026.1", "homeassistant"], ["quay.io/prometheus/prometheus:v3.1.0", "prometheus"],
  ["ollama/ollama:0.40.24-rocm", "ollama"], ["ghcr.io/open-webui/open-webui:main", "openwebui"], ["docker.n8n.io/n8nio/n8n:3.7.6", "n8n"],
  ["ghcr.io/ggml-org/llama.cpp:server-cuda-b4876", "llamacpp"], ["vllm/vllm-openai:v0.9.1", "vllm"], ["ghcr.io/niko1221/strata:0.2.20-cuda13", "strata"],
  ["example/nginx:7", undefined], ["registry.example.com:5000/nginx", undefined], [undefined, undefined]]) {
  assert.equal(programOf(image), program, image);
}
for (const [image, label, version] of [
  ["nginx:1.27.3-alpine", undefined, "1.27.3"], ["traefik:v3.2", "v3.2.1", "3.2.1"], ["traefik:v3.2", "24.04", "3.2"], ["redis:7", undefined, "7"],
  ["jellyfin/jellyfin:stable", "10.10.3", "10.10.3"], ["linuxserver/jellyfin", "10.10.3ubu2404-ls45", "10.10.3"],
  ["berriai/litellm:main-v1.40.5-stable", undefined, "1.40.5"], ["ggml-org/llama.cpp:server-cuda-b4876", undefined, undefined], ["qdrant/qdrant:v1.21.0-gpu-nvidia", undefined, "1.21.0"],
  ["grafana/grafana:main", undefined, undefined], ["app:20260101", undefined, undefined], ["localhost:5000/app", undefined, undefined], ["app:stable", "stable", undefined],
]) assert.equal(versionOf(image, label), version, image + " " + label);
const run = (...images) => ({ state: "on", engine: "28.4.0", containers: images.map((image, i) => ({ name: "c" + i, image, state: "running" })) });
assert.deepEqual(versionsOf({ docker: "28.3.0", kubelet: "1.33.1" }, run("nginx:1.27.3", "redis:7.4", "redis:7.2")), { docker: "28.4.0", kubelet: "1.33.1", nginx: "1.27.3" });
assert.deepEqual(versionsOf({ nginx: "1.26.3" }, run("nginx:1.26.3", "redis:7.4", "redis:stable")), { docker: "28.4.0", nginx: "1.26.3" });
assert.deepEqual(versionsOf(undefined, { state: "off" }), {});

const follow = { type: "system", transport: "container", hostUid: "0190aaaa-0000-7000-8000-000000000001", container: "web" };
assert.equal(containerProbeError(follow), undefined);
for (const wrong of [{ hostUid: "x" }, { container: "a/b" }, { container: "" }, { host: "192.0.2.7" }]) assert.ok(containerProbeError({ ...follow, ...wrong }));
const of = (more, state = "ok", docker = {}) => containerState("web", { state: "on", containers: [{ name: "web", state: "running", ...more }], ...docker }, state);
assert.deepEqual(of({}), { status: "ok", message: "container running" });
assert.equal(of({ health: "starting" }).status, "ok");
assert.deepEqual([{ health: "unhealthy" }, { state: "restarting", exitCode: 1 }, { state: "paused" }].map(c => of(c).status), ["warn", "warn", "warn"]);
assert.deepEqual(of({ state: "exited", exitCode: 137 }), { status: "err", message: "container stopped (exit 137)" });
assert.deepEqual(of({ state: "exited", exitCode: 0 }), { status: "err", message: "container stopped" });
assert.equal(of({ name: "db" }).message, "container not found");
assert.equal(of({ name: "db" }, "ok", { total: 300 }).status, "unknown");
assert.equal(of({}, "ok", { state: "down" }).status, "err");
// Its host raises the alert; and nobody guesses before the first report.
assert.deepEqual(["lost", "stopped", "shutdown", "quit", "disconnected"].map(host => of({ state: "exited" }, host).status), Array(5).fill("unknown"));
assert.equal(of({}, "waiting"), null);
assert.deepEqual(["off", "stopped"].map(state => of({}, "ok", { state }).status), ["unknown", "unknown"]);

// Readings are saved once a minute, so they must stay valid for longer than that.
const now = Date.parse("2026-01-01T00:02:00Z");
const health = { status: "ok", source: "agent", lastCheckedAt: "2026-01-01T00:00:30Z" };
const policy = { enabled: true, intervalMs: 30_000, freshnessMultiplier: 2 };
assert.equal(currentHealth({ probe: agent, observed: { health } }, policy, now).status, "ok");
assert.equal(currentHealth({ probe: follow, observed: { health } }, policy, now).status, "ok");
assert.equal(currentHealth({ probe: { type: "system" }, observed: { health } }, policy, now).reason, "stale");
console.log("ok: silence, restarts, copied keys, untrusted reports, updates of the agent and of Dorack, containers, versions, observed shape and freshness");
