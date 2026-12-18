// Read the 16 JSONL streams from a full Paired run. Do not pool requests
// across rounds or silently drop incomplete or overloaded conditions.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const median = values => values.slice().sort((a, b) => a - b)[2];
const langs = ["typescript", "rust"];
const metrics = ["p50", "p95", "p99", "queueP95", "idleMiB", "peakSampleMiB",
  "cpuMsPer1000", "bytes", "rps", "sqlCalls", "sqlMs"];
const thresholds = { p95: 20, cpuMsPer1000: 30, peakSampleMiB: 30 };

export function summarize(rows) {
  const pilot = rows.filter(x => x.pilot).slice(-2);
  const runs = rows.filter(x => x.pair);
  assert.equal(runs.length, 10, "Expected five complete pairs");
  const { size, cap, kind, rate } = runs[0];
  assert.deepEqual(pilot.map(x => x.language).sort(), langs.slice().sort());
  assert(pilot.every(x => x.rate === rate && x.ok && x.kind === kind && x.size === size && x.cap === cap));
  for (const [i, r] of runs.entries()) {
    assert.equal(r.pair, Math.floor(i / 2) + 1);
    assert.equal(r.language, pilot[(r.pair + i) % 2].language, "Expected alternating order");
    assert(r.rate === rate && rate > 0 && r.size === size && r.cap === cap && r.kind === kind);
    assert.equal(r.n, 60 * rate);
    assert.equal(r.errors, 0);
    assert.equal(r.changes, kind === "patch" ? r.n : 0);
    assert(r.samples > 0 && r.seconds >= 60 && r.p95 >= r.p50 && r.p99 >= r.p95);
    for (const m of metrics) assert(Number.isFinite(r[m]) && r[m] >= 0, m);
  }

  const result = { kind, size, cap, rate };
  const [ts, rust] = langs.map(language => {
    const samples = runs.filter(r => r.language === language);
    const stats = Object.fromEntries(metrics.map(m => [m, median(samples.map(r => r[m]))]));
    stats.lockWaitSamples = samples.reduce((sum, r) => sum + r.lockWaitSamples, 0);
    stats.p95Range = [Math.min(...samples.map(x => x.p95)), Math.max(...samples.map(x => x.p95))];
    stats.backlog = samples.filter(r => r.rps < rate * 0.98 || r.queueP95 >= 1000 / rate).map(r => r.pair);
    result[language] = stats;
    return samples;
  });
  result.paired = {};
  for (const [m, threshold] of Object.entries(thresholds)) {
    const gains = ts.map((t, i) => {
      assert(t[m] > 0, "Undersampled TypeScript measurement");
      return 100 * (1 - rust[i][m] / t[m]);
    });
    result.paired[m] = { gains, medianGain: median(gains), passed: gains.filter(g => g >= threshold).length };
  }
  result.p95Regressions = result.paired.p95.gains.filter(g => g < -10).length;
  result.backlog = Boolean(result.typescript.backlog.length || result.rust.backlog.length);
  result.requests = runs.reduce((sum, r) => sum + r.n, 0);
  result.changes = runs.reduce((sum, r) => sum + r.changes, 0);
  return result;
}

export function matrix(dir) {
  const cases = [];
  for (const kind of ["inventory","eight","all","patch"]) {
    for (const size of [100, 1000]) for (const cap of [1, 8]) {
      const id = [kind, size, cap].join("-");
      const rows = readFileSync(join(dir, id + ".jsonl"), "utf8").trim().split(/\r?\n/).map(s => JSON.parse(s));
      assert.equal(rows[0].mode, "paired");
      const row = summarize(rows);
      assert.equal([row.kind, row.size, row.cap].join("-"), id);
      cases.push(row);
    }
  }
  return {
    requests: cases.reduce((sum, c) => sum + c.requests, 0),
    changes: cases.reduce((sum, c) => sum + c.changes, 0),
    runs: cases.length * 10, cases,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.argv.length, 3, "Pass a Paired result directory");
  console.log(JSON.stringify(matrix(process.argv[2]), (_, v) =>
    typeof v === "number" ? Number(v.toFixed(4)) : v, 2));
}
