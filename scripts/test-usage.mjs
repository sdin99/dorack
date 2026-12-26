// Pure rules only: run after the api build. How readings become a history.
import assert from "node:assert/strict";
import { bootAfter, gapsBetween, isRange, KEEP, Minutes, outside, RANGES, sampleOf } from "../api/dist/usage/samples.js";
import { axisTicks, momentAt, placeLabels, stretches } from "../web/src/features/lab/usage-view.ts";

const MIN = 60_000, T = Date.parse("2026-12-26T03:00:00Z"), near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
const GIB = 2 ** 30;

// One row a minute, with the mean and the highest reading.
{
  const minutes = new Minutes();
  for (const [s, busy] of [[1, 10], [20, 30], [59, 80]]) minutes.add("a", { busy, memory: 50, memoryTotal: 32, disk: 7, diskTotal: 100 }, T + s * 1000);
  assert.deepEqual(minutes.take(T + 59_999), [], "a minute that is not over");
  const [row, ...rest] = minutes.take(T + MIN);
  assert.equal(rest.length, 0);
  near(row.busy, 40);
  assert.equal(row.busy_max, 80);
  assert.deepEqual([row.step, row.node_uid, row.at, row.gpu, row.memory_total, row.disk], [1, "a", "2026-12-26T03:00:00.000Z", 0, 32, 7]);
  assert.deepEqual(minutes.take(), [], "taken once");
}
// A later reading closes the minute before it, and a stop saves the one that is open.
{
  const minutes = new Minutes();
  minutes.add("a", { busy: 1 }, T);
  minutes.add("a", { busy: 3 }, T + MIN);
  minutes.add("b", { busy: 5 }, T + MIN);
  assert.deepEqual(minutes.take(T + MIN).map(row => row.busy), [1]);
  assert.deepEqual(minutes.take().map(row => [row.node_uid, row.busy]), [["a", 3], ["b", 5]]);
}
// GPUs have rows of their own. A reading that is missing is not a zero.
{
  const minutes = new Minutes();
  minutes.add("a", sampleOf({ memoryUsed: 8 * GIB, memoryTotal: 32 * GIB, gpus: [{ percent: 90, memoryUsed: 4 * GIB, memoryTotal: 16 * GIB }, {}] }), T);
  minutes.add("a", sampleOf({ cpuPercent: 20, memoryUsed: 8 * GIB, memoryTotal: 32 * GIB, gpus: [{ memoryUsed: 8 * GIB, memoryTotal: 16 * GIB }, {}] }), T + 5000);
  const rows = minutes.take();
  assert.deepEqual(rows.map(row => row.gpu), [0, 1], "a GPU that says nothing has no row");
  assert.deepEqual([rows[0].busy, rows[0].memory, rows[0].memory_total, rows[0].disk], [20, 25, 32, null]);
  assert.deepEqual([rows[1].busy, rows[1].memory, rows[1].memory_max], [90, 37.5, 50]);
}
// Speeds and what Linux ended for want of memory. What was never read stays empty.
{
  const minutes = new Minutes();
  for (const [i, more] of [{ netIn: 100, netOut: 1, diskRead: 5, oom: 0 }, { netIn: 300, netOut: 3, diskRead: 5, oom: 2 }, { oom: 1 }].entries()) minutes.add("a", { busy: 1, ...more }, T + i * 5000);
  minutes.add("b", { busy: 1 }, T);
  minutes.add("a", { busy: 1 }, T + MIN);
  minutes.add("b", { busy: 1 }, T + MIN);
  const [a, b] = minutes.take();
  assert.deepEqual([a.net_in, a.net_in_max, a.net_out, a.disk_read, a.disk_write, a.oom], [200, 300, 2, 5, null, 3]);
  assert.deepEqual([b.net_in, b.disk_read, b.oom], [null, null, null]);
}

// Rows that could not be saved come first the next time.
{
  const minutes = new Minutes();
  minutes.add("a", { busy: 1 }, T);
  const rows = minutes.take();
  minutes.add("a", { busy: 2 }, T + MIN);
  minutes.giveBack(rows);
  assert.deepEqual(minutes.take().map(row => row.busy), [1, 2]);
  minutes.giveBack(Array.from({ length: 30_000 }, () => rows[0]));
  assert.equal(minutes.take().length, 20_000, "not without end");
}
// Used can be more than all there is for a moment.
assert.equal(sampleOf({ memoryUsed: 33 * GIB, memoryTotal: 32 * GIB }).memory, 100);
assert.equal(sampleOf({ diskUsed: 1 }).disk, undefined);

// A restart is one only when the machine started after it was last heard.
assert.equal(bootAfter(60, T, T - 5 * MIN), T - MIN);
assert.equal(bootAfter(10 * 60, T, T - 5 * MIN), null, "it was on all the time, only its signal was gone");
assert.equal(bootAfter(60, T, undefined), null, "never heard before");
assert.equal(bootAfter(undefined, T, T - 5 * MIN), null);
assert.equal(bootAfter(90_061, T + 60 * MIN, T - 5000), null, "a clock that was set forward");

// When Dorack itself was away.
const runs = [{ from: T, to: T + 60 * MIN }, { from: T + 62 * MIN, to: T + 90 * MIN }, { from: T + 120 * MIN, to: T + 180 * MIN }];
assert.deepEqual(gapsBetween(runs, T - 600 * MIN, T + 180 * MIN), [{ from: T + 90 * MIN, to: T + 120 * MIN }], "an update leaves no hole, and nothing is said about before");
assert.deepEqual(gapsBetween(runs, T + 100 * MIN, T + 181 * MIN), [{ from: T + 100 * MIN, to: T + 120 * MIN }]);
assert.deepEqual(gapsBetween(runs.slice(0, 1), T, T + 100 * MIN), [{ from: T + 60 * MIN, to: T + 100 * MIN }], "and it is still away");
assert.deepEqual(gapsBetween([], T, T + MIN), []);

// A silence is only known while Dorack was listening.
assert.deepEqual(outside({ from: T, to: T + 60 * MIN }, [{ from: T + 20 * MIN, to: T + 40 * MIN }]), [{ from: T, to: T + 20 * MIN }, { from: T + 40 * MIN, to: T + 60 * MIN }]);
assert.deepEqual(outside({ from: T, to: T + 60 * MIN }, [{ from: T + 20 * MIN, to: T + 60 * MIN - 5000 }]), [{ from: T, to: T + 20 * MIN }]);
assert.deepEqual(outside({ from: T, to: T + 30_000 }, []), [], "one late answer is no silence");

// Every range finds rows that are still there.
for (const { hours, step } of Object.values(RANGES)) assert.ok((KEEP.find(([kept]) => kept === step)?.[1] ?? Infinity) > hours);
assert.ok(isRange("24h") && !isRange("toString") && !isRange("2h") && !isRange(undefined));

// ── The graph ──
{
  const every = 5 * MIN, at = [0, 1, 2, 8, 9, 10].map(i => T + i * every), mean = [10, 20, 30, 40, 50, 60];
  const data = { from: T, to: T + 55 * MIN, every, apart: 12.5 * MIN, at, marks: [{ kind: "silent", from: T + 14 * MIN, to: T + 41 * MIN }, { kind: "boot", from: T + 40 * MIN, to: T + 40 * MIN }] };
  const parts = stretches(data, { mean, max: mean });
  assert.deepEqual(parts.map(points => points.map(point => point.mean)), [[10, 20, 30], [40, 50, 60]], "a hole stays a hole");
  assert.equal(parts[0][0].at, T + 2.5 * MIN, "in the middle of its time");
  assert.deepEqual(stretches(data, { mean: [10, null, 30, null, null, null] }).flat().map(point => point.mean), [10, 30], "no zero for what was not read");
  // One reading that is missing leaves no hole, unless it is known why.
  const missing = { ...data, at: [T, T + 2 * every], marks: [] };
  assert.equal(stretches(missing, { mean: [1, 2] }).length, 1);
  assert.equal(stretches({ ...missing, marks: [{ kind: "silent", from: T + every, to: T + 2 * every - MIN }] }, { mean: [1, 2] }).length, 2);
  assert.deepEqual(stretches({ ...data, at: [], marks: [] }, { mean: [] }), []);

  assert.deepEqual(momentAt(data, T + 8 * MIN), { at: T + 7.5 * MIN, index: 1, mark: null, boots: [] });
  assert.deepEqual(momentAt(data, T + 25 * MIN), { at: T + 25 * MIN, index: null, mark: "silent", boots: [] });
  assert.deepEqual(momentAt({ ...data, marks: [{ ...data.marks[0], cause: "host" }] }, T + 25 * MIN), { at: T + 25 * MIN, index: null, mark: "silent", cause: "host", boots: [] });
  assert.deepEqual(momentAt(data, T + 43 * MIN), { at: T + 42.5 * MIN, index: 3, mark: null, boots: [T + 40 * MIN] });
  assert.deepEqual(momentAt({ ...data, at: [], marks: [] }, T + MIN), { at: T + MIN, index: null, mark: null, boots: [] });
}
for (const [hours, few, many, unit] of [[1, 2, 6, "hour"], [5, 2, 5, "hour"], [24, 3, 8, "hour"], [168, 3, 7, "day"], [720, 2, 6, "day"], [8760, 4, 12, "month"], [26_304, 4, 12, "month"], [87_600, 10, 10, "month"]]) {
  for (const [narrow, count] of [[true, few], [false, many]]) {
    const { at, unit: found } = axisTicks({ from: T - hours * 60 * MIN, to: T }, narrow);
    assert.equal(found, unit);
    assert.ok(at.length >= Math.max(1, count - 1) && at.length <= count + 1, `${hours} hours have ${at.length} times, not about ${count}`);
    assert.ok(at.every((time, i) => time > T - hours * 60 * MIN && time < T && (!i || time > at[i - 1])));
  }
}
// Labels that would cover each other are left out, and one at the end turns around.
assert.deepEqual(placeLabels([{ x: 40, text: "03:45 재부팅" }, { x: 60, text: "03:50 재부팅" }, { x: 480, text: "13:45 재부팅" }], 500),
  [{ x: 46, text: "03:45 재부팅", anchor: "start" }, { x: 474, text: "13:45 재부팅", anchor: "end" }]);
console.log("usage rules ok");
