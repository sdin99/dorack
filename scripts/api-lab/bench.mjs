import assert from "node:assert/strict";
import { readFileSync, statSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

process.env.DORACK_AUTH_SECRET = randomBytes(32).toString("hex");
process.env.DORACK_GIT_TOKEN_KEY = randomBytes(32).toString("base64");
process.env.DORACK_HEALTH_INTERVAL_MS = "300000";
const { sql, init, reset } = await import("./fixture.mjs");
const { withServer, workload, load } = await import("./client.mjs");
const [mode, sizeArg, capArg, selected = "matrix", rateArg = "0"] = process.argv.slice(2);
const size = Number(sizeArg), cap = Number(capArg);
const report = data => console.log(JSON.stringify(data, (_, v) => typeof v === "number" ? +v.toFixed(4) : v));

// Sample the server process from the same parent for both languages. Linux
// exposes aggregate process utime/stime in clock ticks, VmRSS in KiB.
function observer(pid) {
  const hz = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }));
  assert(Number.isInteger(hz) && hz > 0);
  return () => {
    const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const cpuUs = (Number(fields[11]) + Number(fields[12])) * 1e6 / hz;
    const rss = Number(/^VmRSS:\s+(\d+) kB/m.exec(readFileSync("/proc/" + pid + "/status", "utf8"))?.[1]) * 1024;
    assert(Number.isFinite(cpuUs) && rss > 0);
    return { cpuUs, rss };
  };
}

async function measure(c, kind, rate, seconds) {
  const call = await workload(c, kind, size);
  await delay(500);
  const observe = observer(c.pid);
  const idle = observe();
  await load(call, cap, seconds === 60 ? 30 : 1, rate);
  await sql`select pg_stat_statements_reset()`;
  let locks = 0, samples = 0, pending;
  const rss = [];
  const beforeEvents = (await c.stats()).events;
  const before = observe();
  async function sample() {
    const [row] = await sql`select count(*)::int as waits from pg_stat_activity
      where datname=current_database() and wait_event_type='Lock'`;
    locks += row.waits;
    samples++;
    rss.push(observe().rss);
  }
  const interval = setInterval(() => {
    if (!pending) pending = sample().finally(() => { pending = null; });
  }, 200);
  let http;
  try { http = await load(call, cap, seconds, rate); }
  finally { clearInterval(interval); await pending; }
  const after = observe();
  const changes = (await c.stats()).events - beforeEvents;
  const [db] = await sql`select sum(calls)::int as calls, sum(total_exec_time) as ms
    from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database())
    and query not ilike '%pg_stat%' and query not ilike 'set %'`;
  assert(after.cpuUs >= before.cpuUs);
  assert.equal(changes, kind === "patch" ? http.n : 0);
  assert(db.calls >= http.n && db.ms > 0);
  return { ...http, changes, idleMiB: idle.rss/1048576, peakSampleMiB: Math.max(...rss, after.rss)/1048576,
    cpuMsPer1000: (after.cpuUs - before.cpuUs) / http.n,
    sqlCalls: db.calls/http.n, sqlMs: db.ms/http.n, samples, lockWaitSamples: locks };
}

async function paired() {
  assert([100, 1000].includes(size) && [1, 8].includes(cap));
  const index = ["inventory", "eight", "all", "patch"].indexOf(selected);
  assert(index >= 0);
  const short = mode === "trial";
  const order = ["typescript", "rust"];
  if ((index + Number(cap === 8) + Number(size === 1000)) % 2) order.reverse();
  // Limit offered demand in the shared VM. Validate the cap in an open-loop
  // pilot on both processes and reduce it if either side builds up a queue.
  let rate = Number(rateArg) || (size === 1000 && (index === 0 || index === 2) ? 2 : 5);
  assert(Number.isInteger(rate) && rate >= 1 && rate <= 1000);
  const base = { size, cap, kind: selected };
  for (;;) {
    let stable = true;
    for (const language of order) {
      await withServer(await reset(size), async c => {
        const call = await workload(c, selected, size);
        await load(call, cap, short ? 1 : 5, rate);
        const window = await load(call, cap, short ? 2 : 20, rate);
        const ok = window.rps >= 0.98 * rate && window.queueP95 < 1000 / rate;
        report({ ...base, pilot: true, language, rate, ok, ...window });
        stable &&= ok;
      }, language);
    }
    if (stable || short) break;
    assert(rate > 1, "Cannot sustain a common rate");
    rate = Math.max(1, Math.floor(rate / 2));
  }
  for (let pair = 1; pair <= (short ? 1 : 5); pair++) {
    order.reverse();
    for (const language of order) {
      await withServer(await reset(size), async c => {
        const result = await measure(c, selected, rate, short ? 2 : 60);
        assert.equal(result.n, rate * (short ? 2 : 60));
        report({ ...base, pair, language, rate, ...result });
      }, language);
    }
  }
}

async function main() {
  assert(["check","compare","package","smoke","full","paired","trial"].includes(mode));
  const postgres = await init();
  report({ mode, postgres, node: process.version });
  if (mode === "paired" || mode === "trial") return paired();
  if (mode === "package") {
    const packedBytes = readdirSync("/isolated").reduce((n, f) => n + statSync("/isolated/" + f).size, 0);
    report({ packedBytes, nodeBytes: statSync(process.execPath).size,
      rustBytes: statSync("/usr/local/bin/dorack-api-lab").size });
  }
  if (mode === "compare" || mode === "package") {
    const { compare } = await import("./compare.mjs");
    for (const count of [100, 1000]) await compare(count, report);
    return;
  }
  if (mode === "check") {
    const { check } = await import("./contract.mjs");
    for (const count of [100,1000]) {
      await withServer(await reset(count), c => check(c, count));
      report({ contract: "passed", count });
    }
    return;
  }
  assert([1,8].includes(cap));
  const kinds = ["inventory", "eight", "all", "patch"];
  const fixedRate = Number(rateArg);
  assert(Number.isInteger(fixedRate) && fixedRate >= 0 && fixedRate <= 1000);
  assert(selected === "matrix" || kinds.includes(selected));
  for (const kind of (selected === "matrix" ? kinds : [selected])) {
    let pilotRps = null;
    if (!fixedRate) await withServer(await reset(size), async c => {
      const call = await workload(c, kind, size);
      await load(call, cap, mode === "full" ? 3 : 1);
      pilotRps = (await load(call, cap, mode === "full" ? 7 : 1)).rps;
    });
    const rate = fixedRate || Math.max(1, Math.floor(pilotRps * 0.7));
    report({ size, cap, kind, pilotRps, rate });
    await withServer(await reset(size), async c => {
      const result = await measure(c, kind, rate, mode === "full" ? 60 : 2);
      report({ size, cap, kind, rate, pilotRps, ...result });
    });
  }
}

try { await main(); process.exit(0); }
catch (error) {
  // Never print SQL, request data, sessions or driver diagnostics.
  console.error(error.name, error.code, error.constraint_name,
    error.stack?.split("\n").filter(s => s.includes("at ") && s.includes("/lab/")).slice(0,4));
  process.exit(1);
}
