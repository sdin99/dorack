// Pure rules only: run after the api build. How fine the values are, what further conditions would leave, and what happened when.
import assert from "node:assert/strict";
import { choicesOf, grainOf, sourceOf, stepsOf } from "../api/dist/usage/history.js";
import { averageOf, fewOf, heatOf, lanesFrom, marksFor, mix, placed, runsOf } from "../web/src/features/monitoring/lane-rows.ts";
import { around, between, chosen, clockOf, dayOf, moved, monthOf, spanOf, stepsFor, weekOf, written } from "../web/src/features/monitoring/range.ts";
import { code, plain, recordOf } from "../web/src/features/monitoring/record.ts";
process.env.TZ = "Asia/Seoul";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, now = Date.parse("2026-12-26T03:00:00Z");
const grain = (days, most = 366, end = 0) => grainOf(now - (days + end) * DAY, now - end * DAY, now, most);
assert.deepEqual([1 / 24, 1, 7, 30, 365].map(days => grain(days)), [1, 5, 30, 180, 1440]);
assert.deepEqual([1 / 24, 1, 7, 30, 365].map(days => grain(days, 150)), [1, 10, 180, 360, 4320]);
// An hour of last week: there are only ten minutes left of it. An hour of last month: one value.
assert.equal(grain(1 / 24, 366, 3), 10);
assert.equal(grain(1 / 24, 366, 40), 60);
assert.equal(grain(3650), 20_160, "ten years, kept for good");
for (const days of [.04, .5, 1, 2, 7, 8, 30, 365]) for (const end of [0, 2, 20]) assert.ok(sourceOf(grain(days, 366, end)) <= grain(days, 366, end));
assert.deepEqual([1, 5, 10, 30, 60, 1440].map(sourceOf), [1, 1, 10, 10, 60, 60]);

// Conditions of one kind are alternatives, so each choice counts without the others of its kind.
const hit = (uid, kind, causes = [], more = {}) => ({ uid, also: [], kind, causes, label: null, text: true, typed: false, ...more });
const hits = [hit("nas", "lost", ["memory"], { also: ["web"], label: "outage", typed: true }), hit("web", "failed", ["above"]), hit("web", "failed", [], { typed: true }), hit("nas", "boot", [], { text: false }), hit("db", "lost", ["memory", "disk"])];
const tags = { nas: ["prod", "storage"], web: ["prod"], db: [] };
const count = conditions => choicesOf(hits, conditions, one => [one.uid, ...one.also], uid => tags[uid]);
assert.deepEqual(count({}), { server: { nas: 2, web: 3, db: 1 }, tag: { prod: 4, storage: 2 }, kind: { lost: 2, failed: 2, boot: 1 }, cause: { memory: 2, above: 1, disk: 1 }, label: { outage: 1 }, typed: 2 });
assert.deepEqual(count({ kind: ["lost"] }).kind, { lost: 2, failed: 2, boot: 1 });
assert.deepEqual(count({ kind: ["lost"] }).server, { nas: 1, web: 1, db: 1 });
assert.deepEqual(count({ kind: ["lost"], cause: ["disk"] }).server, { db: 1 });
assert.deepEqual(count({ kind: ["lost"], cause: ["disk"] }).cause, { memory: 2, disk: 1 });
assert.deepEqual(count({ tag: ["storage"], text: ["x"] }).kind, { lost: 1 });
assert.equal(count({ server: ["web"] }).typed, 2);

// One line for what happened within the same minute. Its own end comes before that of the others.
const at = minutes => now + minutes * MIN, line = step => [(step.at - now) / MIN, step.key, ...(step.who ?? []).map(one => [one.name, one.program].filter(Boolean).join(" "))];
const other = (name, program, kind, from, to) => ({ name, ...(program && { program }), kind, from: at(from), to: to === null ? null : at(to) });
assert.deepEqual(stepsOf({ kind: "lost", from: at(0), to: at(6), boot: at(4), last: { mem: 96 }, reason: { name: "agentLost" } },
  [other("media", "Jellyfin", "failed", 1, 8), other("web", "Immich", "failed", 1.3, 8.2), other("vm", undefined, "lost", 0, 6)]).map(line),
  [[-1, "last"], [0, "lost"], [0, "alsoLost", "vm"], [1, "alsoFailed", "media Jellyfin", "web Immich"], [4, "booted"], [6, "back"], [6, "alsoBack", "vm"], [8, "alsoBack", "media Jellyfin", "web Immich"]]);
assert.deepEqual(stepsOf({ kind: "failed", from: at(0), to: null }, [other("web", "A", "failed", 0, null), other("web", "A", "failed", 0.2, null)]).map(line), [[0, "failed"], [0, "alsoFailed", "web A"]]);
// The minute that was cut short says the most, and it is the one that is shown.
assert.deepEqual(stepsOf({ kind: "lost", from: at(.5), to: null, last: { mem: 99 }, lastAt: at(0) }, []).map(line), [[0, "last"], [.5, "lost"]]);
assert.deepEqual(stepsOf({ kind: "boot", from: at(0), to: at(0), boot: at(0) }, []).map(line), [[0, "boot"]]);
assert.deepEqual(stepsOf({ kind: "maintenance", from: at(0), to: at(30) }, []).map(line), [[0, "maintenance"], [30, "over"]]);

// Days, weeks and months are those of the reader: 12:00:30 in Seoul, on a Saturday.
const noon = now + 30_000, present = now + MIN, local = (...parts) => new Date(2026, ...parts).getTime(), ends = ({ from, to, live, name }) => [from, to, live, name];
assert.deepEqual(ends(spanOf({}, noon)), [present - DAY, present, true, "24h"]);
assert.deepEqual(ends(spanOf({ range: "nonsense" }, noon)), [present - DAY, present, true, "24h"]);
assert.deepEqual(ends(spanOf({ range: "today" }, noon)), [local(11, 26), present, true, "today"], "it is not over yet");
assert.deepEqual(ends(spanOf({ range: "yesterday" }, noon)), [local(11, 25), local(11, 26), false, "yesterday"]);
assert.deepEqual(ends(spanOf({ range: "week" }, noon, 0)).slice(0, 1), [local(11, 20)]);
assert.deepEqual(ends(spanOf({ range: "week" }, noon, 1)).slice(0, 1), [local(11, 21)], "a week that begins on Monday");
assert.deepEqual(ends(spanOf({ range: "lastmonth" }, noon)), [local(10, 1), local(11, 1), false, "lastmonth"]);
const given = between(local(11, 3, 14, 20), local(11, 5));
assert.deepEqual(given, { range: undefined, from: "2026-12-03T05:20Z", to: "2026-12-04T15:00Z" });
assert.deepEqual(ends(spanOf(given, noon)), [local(11, 3, 14, 20), local(11, 5), false, undefined]);
assert.deepEqual(ends(spanOf(between(local(11, 25), local(11, 28)), noon)), [local(11, 25), present, true, undefined], "nothing lies ahead");
for (const wrong of [{ from: "x", to: "y" }, { from: given.to, to: given.from }, { from: "+012026-12-03T05:20Z", to: "+012026-12-04T05:20Z" }, { from: "0001-01-01T00:00Z", to: given.to }]) assert.equal(spanOf(wrong, noon).name, "24h");

// One step back and one forward is where it began.
const step = (asked, by) => moved(spanOf(asked, noon, 1), by, noon, 1);
assert.equal(step({}, 1), null);
assert.deepEqual(step({}, -1), between(present - 2 * DAY, present - DAY));
assert.deepEqual(step(step({}, -1), 1), { range: "24h" });
assert.deepEqual(step({ range: "today" }, -1), between(local(11, 25), local(11, 26)));
assert.deepEqual(step(step({ range: "today" }, -1), 1), { range: "today" });
assert.deepEqual(step({ range: "month" }, -1), between(local(10, 1), local(11, 1)), "a month is not 30 days");
assert.deepEqual(step(step({ range: "month" }, -1), -1), between(local(9, 1), local(10, 1)));
assert.deepEqual(step(step({ range: "month" }, -1), 1), { range: "month" });
assert.deepEqual(step(step({ range: "week" }, -1), 1), { range: "week" });
// An event of long ago has room on both sides. A recent one is in the last day, or the last week.
assert.deepEqual(around({ from: noon - HOUR, to: null }, noon), { range: "24h" });
assert.deepEqual(around({ from: noon - 3 * DAY, to: null }, noon), { range: "7d" });
assert.deepEqual(around({ from: local(8, 1, 9, 30), to: local(8, 1, 9, 40) }, noon), between(local(7, 31, 21), local(8, 1, 22)));
assert.equal(weekOf(noon, 0), dayOf(noon, -6));
assert.equal(monthOf(noon, 1), new Date(2027, 0, 1).getTime());
// Whole hours and days, although the range begins in between.
assert.deepEqual(stepsFor(spanOf({ range: "30d" }, noon), noon, 366), { every: 180, from: local(10, 26, 12), to: present });
assert.deepEqual(stepsFor(spanOf({ range: "1y" }, noon), noon, 366).from, new Date(2025, 11, 26).getTime());
assert.deepEqual(["9:05", "0905", "1420", " 23:59 ", "24:00", "12:60", "12", ""].map(clockOf), ["09:05", "09:05", "14:20", "23:59", null, null, null, null]);
assert.deepEqual(chosen(local(11, 3), local(11, 4), "14:20", "23:59"), given);
assert.equal(chosen(local(11, 3), local(11, 3), "14:20", "14:20"), null);
assert.equal(written(noon), "2026-12-26T03:00Z");

// The coloured lines. A group with its host, one that nobody holds, and what is alone.
const server = (id, host = null) => ({ id, uid: id, name: id, host, tags: [], depth: host ? 1 : 0 });
const pve = server("pve"), vm = server("vm", "pve"), nas = server("nas"), pc = server("pc"), groups = [{ key: "pve", name: "pve", host: pve, items: [vm] }, { key: "", name: "", items: [nas, pc], rest: true }];
const lanes = open => lanesFrom(groups, new Set(open)).map(lane => [lane.key, lane.uids.join(), lane.inside ? "in" : ""]);
assert.deepEqual(lanes([]), [["pve", "pve,vm", ""], ["", "nas,pc", ""]]);
assert.deepEqual(lanes(["pve"]), [["pve", "pve,vm", ""], ["pve", "pve", "in"], ["vm", "vm", "in"], ["", "nas,pc", ""]]);
assert.deepEqual(lanesFrom([groups[1]], new Set()).map(lane => lane.key), ["nas", "pc"], "nothing to group: each for itself");
const many = Array.from({ length: 30 }, (_, i) => ({ key: "s" + i, name: "s" + i, uids: ["s" + i] })), few = fewOf(many, 24, lane => lane.key === "s29");
assert.deepEqual([few.length, few.at(-1).key, few.at(-2).key], [24, "s29", "s22"], "the one with something to tell stays, in its place");
assert.equal(fewOf(many.slice(0, 24), 24, () => false).length, 24);
const inner = [{ key: "a", uids: ["a", "b"], open: true }, { key: "a", uids: ["a"], inside: true }, { key: "b", uids: ["b"], inside: true }, ...many];
assert.deepEqual(fewOf(inner, 2, lane => lane.key === "s5").map(lane => lane.key), ["a", "a", "b", "s5"], "an open group keeps what is in it");

assert.deepEqual(mix([[10, null, 95], [30, null, 5], undefined], 90), { mean: [20, null, 50], peaks: [false, false, true] });
assert.deepEqual(mix([[95]], 90).peaks, [false], "a line of one server shows its own value");
assert.equal(averageOf([null, 10, 20]), 15);
assert.equal(averageOf([null]), null);
assert.deepEqual(heatOf([10, 11, null, 60]).map(one => one.d), ["M0 0H2V1H0Z", "M3 0H4V1H3Z"], "a hole stays a hole");
assert.deepEqual(runsOf([true, true, false, true]), [[0, 2], [3, 1]]);

const spot = (kind, from, to, more) => ({ uid: "nas", kind, from, to, ...more });
assert.deepEqual(placed([spot("silent", 50, 60), spot("silent", 60.1, 70), spot("silent", 90, null), spot("boot", -5, -5), spot("failed", -10, 5)], { from: 0, to: 100 }),
  [{ kind: "failed", left: 0, width: 5 }, { kind: "silent", left: 50, width: 20 }, { kind: "silent", left: 90, width: 10 }]);
const told = marksFor([{ key: "pve", uids: ["pve", "vm"], group: groups[0] }, { key: "nas", uids: ["nas"], server: nas }], [spot("silent", 1, 2, { uid: "pve" }), spot("silent", 1, 2, { uid: "vm" }), spot("failed", 1, 2, { uid: "vm", checkKey: "infra" }),
  spot("maintenance", 1, 2, { uid: "vm" }), spot("failed", 1, 2, { uid: "app", checkKey: "nginx" }), spot("failed", 1, 2, { uid: "nas", checkKey: "infra" }), spot("silent", 1, 2, { uid: "gone" })], uid => ({ app: "vm" })[uid] ?? (uid === "gone" ? undefined : uid));
assert.deepEqual(told.get("pve").map(one => [one.uid, one.kind, !!one.part]), [["pve", "silent", false], ["vm", "silent", true], ["app", "failed", false]]);
assert.deepEqual(told.get("nas"), [], "that the check of the server itself failed too is nothing new");

// What goes into a runbook. Names are written by others and must stay names.
assert.equal(plain("a_b [x](http://e) <img>\n# `c`"), "a\\_b \\[x\\](http://e) \\<img\\> \\# \\`c\\`");
assert.equal(code("ngi`nx\n worker"), "`ngi'nx worker`");
const t = (key, values) => key.split(".").at(-1) + (values?.count !== undefined ? values.count : "");
const event = { id: "e", uid: "nas", kind: "lost", from: now, to: now + 6 * MIN, label: "outage", own: "nas", causes: [{ key: "memory", sure: false, why: [{ key: "mem", value: 96 }] }], facts: { name: "nas", others: [{ uid: "web", name: "web_01", program: "Im*mich" }, { uid: "gone", name: "old" }] },
  steps: [{ at: now, key: "lost" }], kept: { servers: [], spans: [], processes: [{ uid: "nas", at: now, list: [{ name: "a", memory: 1 }, { name: "big", memory: 9 }, { name: "b", memory: 2 }, { name: "c", memory: 3 }] }] } };
const words = { idOf: uid => ({ nas: "nas", web: "web/01" })[uid], nameOf: () => "nas", what: () => "lost", length: () => "6m", cause: ({ key }) => key, why: ({ key }) => key, looked: () => ["looked"], step: ({ key }) => key }, how = { span: "noon", clock: () => "12:00", day: "Dec 26", zone: "GMT+9", memoryOf: String };
const { title, markdown, nodeRefs } = recordOf(t, event, words, how);
assert.equal(title, "Dec 26 nas lost");
assert.deepEqual(nodeRefs, ["nas", "web/01"]);
for (const part of ["- what: [[node:nas]] lost", "- when: noon · 6m (GMT+9)", "- title: outage", "- 12:00 lost", "- **memory** (likely): mem", "- processes: `big` 9, `c` 3, `b` 2", "- [[node:web/01]] Im\\*mich\n- old", "- [ ] nextHint"]) assert.ok(markdown.includes(part), part + "\n" + markdown);
assert.ok(recordOf(t, { ...event, causes: [] }, words, how).markdown.includes("- nothing: looked"));
for (const kind of ["maintenance", "jobFailed", "jobMissed"]) assert.ok(!recordOf(t, { ...event, kind, facts: { name: "nas" } }, words, how).markdown.includes("processes"), kind);
console.log("history: ok");
