import assert from "node:assert/strict";
import test from "node:test";
import { summarize } from "./summarize.mjs";

function fixture() {
  const base = { rate: 2, size: 1000, cap: 8, kind: "all" };
  const rows = ["typescript","rust"].map(language => ({ ...base, language, pilot: true, ok: true }));
  for (let i = 0; i < 10; ++i) {
    const pair = Math.floor(i / 2) + 1;
    const language = rows[(i + pair) % 2].language;
    const rust = language === "rust";
    rows.push({ ...base, pair, language, n: 120, rps: 2, seconds: 60, errors: 0, changes: 0,
      p50: 3, p95: rust ? (pair === 2 ? 12 : 7) : 10, p99: 15, queueP95: 1,
      idleMiB: 10, peakSampleMiB: rust ? 11 : 15, cpuMsPer1000: rust ? 5 : 10,
      bytes: 100, sqlCalls: 11, sqlMs: 1, samples: 299, lockWaitSamples: 0 });
  }
  return rows;
}

test("uses paired gains and tracks individual regressions", () => {
  const result = summarize(fixture());
  assert.equal(result.requests, 1200);
  assert.equal(result.paired.p95.passed, 4);
  assert.equal(result.paired.peakSampleMiB.passed, 0);
  assert.equal(result.paired.cpuMsPer1000.medianGain, 50);
  assert.equal(result.p95Regressions, 1);
  assert.deepEqual(result.rust.p95Range, [7,12]);
});

test("rejects missing, reordered, failed or mismatched data", () => {
  for (const edit of [
    rows => rows.pop(),
    rows => { rows[2].language = rows[3].language; },
    rows => { rows[6].errors++; },
    rows => { rows[9].rate = 3; },
    rows => { rows[1].ok = false; },
    rows => { rows[10].changes = 1; },
  ]) {
    const rows = fixture();
    edit(rows);
    assert.throws(() => summarize(rows));
  }
});

test("retains overloaded rounds for diagnosis", () => {
  const rows = fixture();
  rows[2].queueP95 = 500;
  rows[7].rps = 1.9;
  const result = summarize(rows);
  assert.equal(result.backlog, true);
  assert.deepEqual(result.rust.backlog, [1]);
  assert.deepEqual(result.typescript.backlog, [3]);
});
