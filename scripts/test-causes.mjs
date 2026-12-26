// Pure rules only: run after the api build. What Dorack may say about a cause, and when it must say nothing.
import assert from "node:assert/strict";
import { causesOf } from "../api/dist/usage/causes.js";

const ok = { cpu: 22, mem: 52, disk: 39 }, usual = { cpu: 20, mem: 60, disk: 38 }, exit = value => ({ name: "containerExited", value: String(value) }), timeout = { name: "timeout" };
const host = { uid: "pve", name: "pve", kind: "lost", how: "holds", before: 1 }, nas = { ...host, uid: "nas", name: "nas", how: "uses" };
// What really happened, what Dorack sees, what it says first and whether that is certain. "" is no cause at all.
const cases = [
  ["the host went away with its machine", { kind: "lost", last: ok, above: host }, "above", true],
  ["the host has been away for a while", { kind: "lost", last: ok, above: { ...host, before: 40 } }, "above", false],
  ["the host is under maintenance", { kind: "lost", last: ok, above: { ...host, kind: "maintenance" } }, "above", false],
  ["the storage it uses is away", { kind: "failed", reason: timeout, last: ok, above: nas }, "above", false],
  ["somebody shut the server down", { kind: "stopped", last: { ...ok, mem: 96 } }, "stopped", true],
  ["somebody stopped the agent", { kind: "quit", last: ok }, "agent", true],
  ["the agent died, the server did not", { kind: "lost", last: ok, answers: true }, "agent", true],
  ["a container ran into its memory limit", { kind: "failed", reason: exit(137), last: ok, killed: 1 }, "oom", false],
  ["docker stop took too long", { kind: "failed", reason: exit(137), last: ok }, "killed", true],
  ["docker stop", { kind: "failed", reason: exit(143), last: ok }, "asked", true],
  ["a program ended with code 3", { kind: "failed", reason: exit(3), last: ok }, "crashed", true],
  ["the memory filled up until the server hung", { kind: "lost", last: { ...ok, mem: 96 }, grew: 36, boot: true }, "memory", false],
  ["it filled up within minutes, faster than it was reported", { kind: "lost", last: { ...ok, mem: 92 }, grew: 38, boot: true }, "memory", false],
  ["a cable, while a job was using more and more memory", { kind: "lost", last: { ...ok, mem: 92 }, grew: 38 }, "", false],
  ["the disk is full and the database fails", { kind: "failed", reason: { name: "refused" }, last: { ...ok, disk: 100 } }, "disk", false],
  ["the processor is busy and answers are late", { kind: "failed", reason: timeout, last: { ...ok, cpu: 99 } }, "cpu", false],
  ["a power cut", { kind: "lost", last: ok, boot: true }, "reboot", false],
  ["a switch that is not on the map", { kind: "lost", last: ok, together: 5 }, "shared", false],
  ["two servers at once may be chance", { kind: "lost", last: ok, together: 2 }, "", false],
  ["a wrong setting: 502", { kind: "failed", reason: { name: "http", value: "502" }, last: ok }, "", false],
  ["a busy processor does not explain a 502", { kind: "failed", reason: { name: "http", value: "502" }, last: { ...ok, cpu: 99 } }, "", false],
  ["a cable was pulled", { kind: "lost", last: ok }, "", false],
  ["a cable, at a database that always uses 97% of its memory", { kind: "lost", last: { ...ok, mem: 97 }, usual: { ...usual, mem: 97 } }, "", false],
  ["a cable, at a server whose disk has been full for months", { kind: "lost", last: { ...ok, disk: 100 }, usual: { ...usual, disk: 100 } }, "", false],
  ["a firewall, at a server that always computes", { kind: "failed", reason: timeout, last: { ...ok, cpu: 99 }, usual: { ...usual, cpu: 98 } }, "", false],
  ["a cable, at a server that was connected yesterday", { kind: "lost", last: { ...ok, mem: 97 }, usual: undefined }, "", false],
  ["Linux ended programs on a server that was connected yesterday", { kind: "lost", last: { ...ok, mem: 97 }, usual: undefined, killed: 2 }, "memory", false],
  ["nothing is known", { kind: "lost", usual: undefined }, "", false],
  ["planned work needs no cause", { kind: "maintenance", above: host, killed: 3 }, "", false],
];
for (const [name, signs, key, sure] of cases) {
  const [first] = causesOf({ usual, ...signs });
  assert.equal(first?.key ?? "", key, name);
  assert.equal(first?.sure ?? false, sure, name);
}
assert.deepEqual(causesOf({ kind: "lost", last: { ...ok, mem: 96 }, usual, grew: 36, boot: true }),
  [{ key: "memory", sure: false, why: [{ key: "mem", value: 96, usual: 60 }, { key: "grew", value: 36 }, { key: "boot" }] }]);
assert.deepEqual(causesOf({ kind: "lost", last: ok, usual, above: { ...host, eventId: "e" } }),
  [{ key: "above", sure: true, why: [{ key: "holds" }, { key: "earlier", value: 1 }], node: { uid: "pve", name: "pve", kind: "lost", eventId: "e" } }]);
// What is certain comes first, what also fits after it.
assert.deepEqual(causesOf({ kind: "failed", reason: exit(1), last: { ...ok, disk: 100 }, usual }).map(one => [one.key, one.sure]), [["crashed", true], ["disk", false]]);
console.log(`causes: ok (${cases.length} cases)`);
