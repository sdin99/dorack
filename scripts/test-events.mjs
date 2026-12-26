// Pure rules only: run after the api build. Which marks and outages are the same event.
import assert from "node:assert/strict";
import { eventsFrom, spansOf } from "../api/dist/usage/events.js";
import { fullAt } from "../api/dist/usage/high.js";

const MIN = 60_000, T = Date.parse("2026-12-26T03:00:00Z"), at = minutes => T + minutes * MIN;
const nodes = new Map([["nas"], ["pve"], ["vm1", "pve"], ["vm2", "pve"], ["app", "vm1"], ["other"]].map(([uid, parentUid = null]) => [uid, { name: uid + "-name", parentUid }]));
const silent = (nodeUid, from, to = null, cause = null) => ({ id: `s-${nodeUid}-${from}`, nodeUid, kind: "silent", from: at(from), to: to === null ? null : at(to), cause });
const mark = (kind, nodeUid, from, to = from) => ({ id: `${kind}-${nodeUid}-${from}`, nodeUid, kind, from: at(from), to: to === null ? null : at(to) });
const outage = (nodeUid, from, to = null, { check = "infra", reason, others = [] } = {}) => ({ id: `o-${nodeUid}-${from}`, nodeUid, checkKey: check, to: to === null ? null : at(to),
  opened: { cause: { uid: nodeUid, id: nodeUid, name: nodeUid + "-then", tags: [], ...(check !== "infra" && { program: check }) }, since: at(from), reason: reason ? { name: reason } : null, runbooks: [],
    others: others.map(one => { const [uid, program] = one.split("#"); return { uid, name: uid + "-then", tags: ["x"], ...(program && { program }) }; }) } });
const run = (marks, outages = [], now = 1000) => eventsFrom({ marks, outages, nodes, now: at(now) })
  .map(({ nodeUid, checkKey, kind, from, to, markId, outageId, facts }) => ({ who: nodeUid + (checkKey ? "#" + checkKey : ""), kind, from: (from - T) / MIN, to: to === null ? null : (to - T) / MIN,
    by: [markId, outageId].filter(Boolean).map(id => id[0]).join(""), others: (facts.others ?? []).map(one => one.uid + (one.program ? "#" + one.program : "")), ...(facts.boot && { boot: (facts.boot - T) / MIN }), facts }))
  .sort((a, b) => a.from - b.from);
const brief = list => list.map(({ facts, ...event }) => event);

// A host that goes silent, fails its check, takes its machines along and restarts is one event.
{
  const [event, ...rest] = run([silent("pve", 0, 8), silent("vm1", 0, 9), silent("vm2", 1, 9), mark("boot", "pve", 6), mark("boot", "vm1", 7)],
    [outage("pve", 1, 10, { reason: "agentLost", others: ["vm1", "vm2", "app#nginx"] })]);
  assert.equal(rest.length, 0);
  assert.deepEqual(brief([event])[0], { who: "pve", kind: "lost", from: 0, to: 8, by: "so", others: ["vm1", "vm2", "app#nginx"], boot: 6 });
  assert.equal(event.facts.name, "pve-then", "the name at that time");
  assert.equal(JSON.stringify(event.facts).includes("tags"), false);
}
// Too short for an outage: the machines on it still belong to the host.
assert.deepEqual(brief(run([silent("vm2", 0, 2), silent("pve", 0, 2), silent("other", 0, 2)])).map(e => [e.who, e.others]), [["pve", ["vm2"]], ["other", []]]);
// A stopped agent does not explain why a machine on that host is silent.
assert.deepEqual(brief(run([silent("pve", 0, 4, "agent"), silent("vm1", 1, 4)])).map(e => [e.who, e.kind]), [["pve", "quit"], ["vm1", "lost"]]);
// It said that it shuts down, and came back.
assert.deepEqual(brief(run([silent("nas", 0, 9, "host"), mark("boot", "nas", 8)])), [{ who: "nas", kind: "stopped", from: 0, to: 9, by: "s", others: [], boot: 8 }]);
// Silent for a moment: wait for the outage that may explain it.
assert.equal(run([silent("nas", 0)], [], 5).length, 0);
assert.equal(run([silent("nas", 0)], [], 7).length, 1);
assert.equal(run([silent("nas", 0)], [outage("nas", 1)], 5).length, 1, "it is certain already");
// It comes and goes within one outage.
assert.deepEqual(brief(run([silent("nas", 0, 3), silent("nas", 5, 9)], [outage("nas", 1, 12)])), [{ who: "nas", kind: "lost", from: 0, to: 9, by: "so", others: [] }]);
assert.equal(run([silent("nas", 0, 3), silent("nas", 5)], [outage("nas", 1)])[0].to, null);
// Heard for some seconds between two outages: each keeps its own end.
assert.deepEqual(brief(run([silent("nas", 0, 8), silent("nas", 8.2, 40)], [outage("nas", 1, 8), outage("nas", 10, 40)])).map(e => [e.from, e.to]), [[0, 8], [8.2, 40]]);
// Back again while something on it still fails.
assert.equal(run([silent("nas", 0, 3)], [outage("nas", 1, null, { others: ["app#nginx"] })])[0].to, 3);
// A check that fails says nothing about a silence at another time.
assert.deepEqual(brief(run([silent("nas", 100, 110)], [outage("nas", 1, 9), outage("nas", 200, 210, { check: "postgresql", reason: "timeout" })])).map(e => [e.who, e.kind, e.from]),
  [["nas#infra", "failed", 1], ["nas", "lost", 100], ["nas#postgresql", "failed", 200]]);
// Without its mark, the reason still says that it was a silence.
assert.deepEqual(brief(run([], [outage("nas", 1, 9, { reason: "hostShutdown" })])).map(e => [e.who, e.kind]), [["nas", "stopped"]]);
// A restart on its own, during maintenance, and along with the host.
assert.deepEqual(brief(run([mark("boot", "nas", 5), mark("maintenance", "vm1", 0, 30), mark("boot", "vm1", 9)])),
  [{ who: "vm1", kind: "maintenance", from: 0, to: 30, by: "m", others: [], boot: 9 }, { who: "nas", kind: "boot", from: 5, to: 5, by: "b", others: [] }]);
// A node that was deleted for good has no event.
assert.equal(run([silent("ghost", 0, 5)], [outage("ghost", 0, 5)]).length, 0);
// The parent chain of old data may go round in a circle.
assert.equal(eventsFrom({ marks: [silent("a", 0, 5)], outages: [], nodes: new Map([["a", { name: "a", parentUid: "b" }], ["b", { name: "b", parentUid: "a" }]]), now: at(99) }).length, 1);

// An hour before and half an hour after. Of a long event, its beginning and its end.
const spans = (from, to) => spansOf(at(from), to === null ? null : at(to)).map(span => [(span.from - T) / MIN, (span.to - T) / MIN]);
assert.deepEqual(spans(0, 6), [[-60, 36]]);
assert.deepEqual(spans(0.5, 6.5), [[-60, 36]]);
assert.deepEqual(spans(0, null), [[-60, 30]]);
assert.deepEqual(spans(0, 600), [[-60, 30], [570, 630]]);

// A disk that grows steadily has a date. One that jumped, goes up and down or is new has none.
{
  const DAY = 1440, now = at(0), hours = (days, value) => Array.from({ length: days * 24 + 1 }, (_, i) => ({ at: at(-(days * 24 - i) * 60), value: value(-(days * 24 - i) / 24) }));
  const steady = fullAt(hours(20, day => 92 + day * .5), now);
  assert.ok(Math.abs((steady - now) / MIN / DAY - 16) < .2, String((steady - now) / MIN / DAY));
  assert.ok(fullAt(hours(20, day => 92 + day * .5 + (Math.abs(day % 1) < .1 ? 3 : 0)), now), "a nightly job");
  assert.equal(fullAt(hours(5, day => 92 + day), now), null, "too short");
  assert.equal(fullAt(hours(20, day => day > -1 ? 95 : 90), now), null, "one jump");
  assert.equal(fullAt(hours(20, () => 92), now), null, "it does not grow");
  assert.equal(fullAt(hours(20, day => 92 - day * .5), now), null, "it shrinks");
  assert.equal(fullAt(hours(20, day => 92 + 3 * Math.sin(day)), now), null, "up and down");
  assert.equal(fullAt(hours(20, day => 92 + day * .05), now), null, "not within 90 days");
  assert.equal(fullAt([], now), null);
}
console.log("events: ok");
