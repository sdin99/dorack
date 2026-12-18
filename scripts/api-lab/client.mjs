import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { fork, spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { preview, expected } from "./fixture.mjs";

export const inventory = "/api/inventory";
export const guard = n => '"' + n.uid + ":" + n.editVersion + '"';

export async function withServer(cookie, fn, implementation = "typescript") {
  assert(["typescript", "rust"].includes(implementation));
  const rust = implementation === "rust";
  const origin = rust ? "http://127.0.0.1:3002" : "http://127.0.0.1:3001";
  const child = rust ? spawn("/usr/local/bin/dorack-api-lab", []) :
    fork(process.argv[2] === "package" ? "/isolated/server.mjs" :
      new URL("./server.mjs", import.meta.url), [], { silent: true });
  let noise = false;
  child.stderr.on("data", () => { noise = true; });
  if (rust) {
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
      if (line === "ready") child.emit("message", line);
      else {
        try { child.emit("message", JSON.parse(line)); }
        catch { noise = true; }
      }
    });
  } else child.stdout.on("data", () => { noise = true; });
  // Paired runs use a fresh loopback connection on each side. No retries on
  // transport failure, and no race with language-specific idle socket expiry.
  const fresh = ["trial", "paired"].includes(process.argv[2]);
  const agent = new http.Agent(fresh ? { keepAlive: false } :
    { keepAlive: true, maxSockets: 10, maxFreeSockets: 10 });
  const receive = async () => (await once(child, "message", { signal: AbortSignal.timeout(10000) }))[0];
  async function stats() {
    const reading = receive();
    if (rust) child.stdin.write("sample\n");
    else child.send("sample");
    return reading;
  }
  function request(path, extra = {}, data, discard = false) {
    const headers = { cookie, origin, "x-dorack-ui": "summary-keys", ...extra };
    const body = data && JSON.stringify(data);
    if (body) Object.assign(headers, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    return new Promise((resolve, reject) => {
      const req = http.request(origin + path, { agent, method: body ? "PATCH" : "GET", headers }, res => {
        const chunks = [];
        let bytes = 0;
        res.on("error", reject);
        res.on("data", chunk => { bytes += chunk.length; if (!discard) chunks.push(chunk); });
        res.on("end", () => {
          clearTimeout(timer);
          try {
            resolve({ status: res.statusCode, headers: res.headers, bytes,
              json: discard ? null : JSON.parse(Buffer.concat(chunks).toString()) });
          } catch { reject(Error("Non-JSON response")); }
        });
      });
      const timer = setTimeout(() => req.destroy(Error("HTTP deadline")), 10000);
      req.on("error", err => { clearTimeout(timer); reject(err); });
      req.end(body);
    });
  }
  try {
    assert.equal(await receive(), "ready");
    await fn({ request, stats, pid: child.pid });
    assert(!noise, "Unexpected server output");
  } finally {
    agent.destroy();
    if (child.exitCode === null && !child.signalCode) {
      const done = once(child, "exit");
      child.kill();
      await done;
    }
  }
}

export async function workload({ request }, kind, size) {
  if (kind === "inventory") return () => request(inventory, {}, undefined, true);
  if (kind === "eight" || kind === "all") {
    const path = preview(kind === "eight");
    const check = await request(path);
    assert.deepEqual(check.json, expected(kind === "eight" ? 8 : size));
    return () => request(path);
  }
  assert.equal(kind, "patch");
  const { json } = await request(inventory);
  const nodes = new Map(json.nodes.map(n => [n.id, n]));
  // Disjoint rows per worker. Refresh the version from the last committed response.
  let sequence = 0;
  return async worker => {
    const node = nodes.get("vm-" + worker);
    const tag = "sample-" + ++sequence;
    const response = await request("/api/nodes/" + node.id, {
      "if-match": guard(node), "idempotency-key": randomUUID(),
    }, { tags: [tag] });
    if (response.status === 200) {
      assert.equal(response.json.tags[0], tag);
      nodes.set(node.id, response.json);
    }
    return response;
  };
}

// Schedule by absolute due time. Backlog stays in the measured latency.
export async function load(call, cap, seconds, rate) {
  const times = [], waits = [], codes = {};
  let ticket = 0, bytes = 0, errors = 0;
  const start = performance.now(), stop = start + seconds * 1000;
  async function worker(i) {
    while (true) {
      const due = rate ? start + ticket++ * 1000 / rate : performance.now();
      if (due >= stop) return;
      while (performance.now() < due) await delay(Math.max(1, due - performance.now()));
      waits.push(performance.now() - due);
      const result = await call(i);
      times.push(performance.now() - due);
      bytes += result.bytes;
      codes[result.status] = (codes[result.status] ?? 0) + 1;
      if (result.status !== 200) errors++;
      if (performance.now() > stop + 15000) throw Error("Overloaded");
    }
  }
  await Promise.all(Array.from({ length: cap }, (_, i) => worker(i)));
  const elapsed = Math.max(seconds, (performance.now() - start) / 1000);
  times.sort((a, b) => a - b);
  waits.sort((a, b) => a - b);
  const n = times.length;
  assert(n && !errors, "Expected successful requests only " + JSON.stringify(codes));
  return { n, errors, seconds: elapsed, rps: n / elapsed, bytes: bytes / n,
    p50: (times[(n-1)>>1] + times[n>>1]) / 2, p95: times[Math.ceil(n * .95) - 1],
    queueP95: waits[Math.ceil(n * .95) - 1], p99: times[Math.ceil(n * .99) - 1], max: times[n-1] };
}
