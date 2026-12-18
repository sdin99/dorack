import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

process.env.SORACK_AUTH_SECRET = randomBytes(32).toString("hex");
process.env.SORACK_GIT_TOKEN_KEY = randomBytes(32).toString("base64");
process.env.SORACK_HEALTH_INTERVAL_MS = "300000";
const { sql, init, reset } = await import("./fixture.mjs");
const { withServer, workload, load } = await import("./client.mjs");
const [mode, sizeArg, capArg, selected = "matrix", rateArg = "0"] = process.argv.slice(2);
const size = Number(sizeArg), cap = Number(capArg);
const report = data => console.log(JSON.stringify(data, (_, v) => typeof v === "number" ? +v.toFixed(4) : v));

async function measure(c, kind, rate, seconds) {
  const call = await workload(c, kind, size);
  await delay(500);
  const idle = await c.stats();
  await load(call, cap, mode === "full" ? 30 : 1, rate);
  await sql`select pg_stat_statements_reset()`;
  let locks = 0, samples = 0, pending;
  const rss = [];
  const before = await c.stats();
  async function sample() {
    const [row] = await sql`select count(*)::int as waits from pg_stat_activity
      where datname=current_database() and wait_event_type='Lock'`;
    locks += row.waits;
    samples++;
    rss.push((await c.stats()).rss);
  }
  const interval = setInterval(() => {
    if (!pending) pending = sample().finally(() => { pending = null; });
  }, 200);
  let http;
  try { http = await load(call, cap, seconds, rate); }
  finally { clearInterval(interval); await pending; }
  const after = await c.stats();
  const [db] = await sql`select sum(calls)::int as calls, sum(total_exec_time) as ms
    from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database())
    and query not ilike '%pg_stat%' and query not ilike 'set %'`;
  const changes = after.events - before.events;
  assert.equal(changes, kind === "patch" ? http.n : 0);
  assert(db.calls >= http.n && db.ms > 0);
  return { ...http, changes, idleMiB: idle.rss/1048576, peakSampleMiB: Math.max(...rss, after.rss)/1048576,
    cpuMsPer1000: (after.cpuUs - before.cpuUs) / http.n,
    sqlCalls: db.calls/http.n, sqlMs: db.ms/http.n, samples, lockWaitSamples: locks };
}

async function main() {
  assert(["check","compare","smoke","full"].includes(mode));
  const postgres = await init();
  report({ mode, postgres, node: process.version });
  if (mode === "compare") {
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
