// What an AI gets to read of the monitoring. Pure.
//
// Only of what somebody chose for that connection. Of everything else it hears
// at most how many there were. Names come from the servers and may hold
// anything, so they are cut short and never carry an address. What went wrong is
// told in the fixed words of Dorack, never in those of the other side.

import { reasonText, type Reason } from "../notify/message.js";
import { textsOf } from "../notify/words/index.js";
import type { Cause, Why } from "./causes.js";
import type { EventKind, EventLabel, Other } from "./events.js";
import { momentOf, onlyFor, periodOf, wallOf, type Level, type Report, type ReportKind } from "./report-rules.js";
import { PROCESS_LIFETIME } from "./samples.js";
import { eventName, eventNote, told, type About } from "./report-text.js";

const MINUTE = 60_000, DAY = 86_400_000;
/** What somebody allowed. The nodes are the ones chosen then, never any that came later. */
export interface WatchPolicy { usage: boolean; events: boolean; processes: boolean; uids: string[] }
export const POINTS = 60, SERVERS = 50, EVENTS = 20, NAME = 64;

// ── Names and times ──────────────────────────────────────────────────
const ADDRESS = /(?<![\w.:])(?:(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?|(?:[\da-f]{0,4}:){2,7}[\da-f]{0,4})(?![\w:]|\.\d)/giu;
function shorten(text: string, limit: number) {
  const points = [...text];
  return points.length > limit ? points.slice(0, limit - 1).join("") + "…" : text;
}
/** A name as text that is short, on one line and without an address. */
export function plain(value: unknown) {
  return shorten(String(value ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\s]+/gu, " ").trim().replace(ADDRESS, "(address)"), NAME);
}

export type Labels = ReadonlyMap<string, string>;
/** One name for each node, so that a name is enough to ask for one. */
export function labelsOf(nodes: Iterable<{ uid: string; name: string }>): Labels {
  const labels = new Map<string, string>(), taken = new Set<string>();
  for (const { uid, name } of [...nodes].sort((a, b) => a.uid < b.uid ? -1 : 1)) {
    const base = plain(name) || "Unnamed";
    let label = base;
    for (let n = 2; taken.has(label.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      label = shorten(base, NAME - suffix.length) + suffix;
    }
    taken.add(label.toLowerCase());
    labels.set(uid, label);
  }
  return labels;
}
// Only match names we issued. Shortening the input could turn it into a different server's name.
export function uidOf(labels: Labels, name: string) {
  const key = name.toLowerCase();
  for (const [uid, label] of labels) if (label.toLowerCase() === key) return uid;
}

/** 2026-12-27T14:05+09:00 */
export function timeIn(at: number, zone: string) {
  const wall = wallOf(at, zone), ahead = Math.round((wall - Math.floor(at / 1000) * 1000) / MINUTE), size = Math.abs(ahead), two = (n: number) => String(n).padStart(2, "0");
  return new Date(wall).toISOString().slice(0, 16) + (ahead < 0 ? "-" : "+") + two(Math.floor(size / 60)) + ":" + two(size % 60);
}
/** A day or a time, there if it does not say where. A day that ends something counts to its end. */
export function timeOf(text: string, zone: string, end = false) {
  const found = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(text.trim());
  if (!found) return null;
  const [, day, hour, minute, second = "0", offset] = found, date = Date.parse(day);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== day || Number(hour ?? 0) > 23 || Number(minute ?? 0) > 59 || Number(second) > 59) return null;
  if (hour === undefined) return momentOf(end ? new Date(date + DAY).toISOString().slice(0, 10) : day, 0, zone);
  const time = Number(hour) + Number(minute) / 60 + Number(second) / 3600;
  if (!offset) return Math.round(momentOf(day, time, zone));
  const [sign, h, m] = offset.toUpperCase() === "Z" ? ["+", "00", "00"] : [offset[0], offset.slice(1, 3), offset.slice(-2)];
  return Math.round(date + time * 60 * MINUTE - (sign === "-" ? -1 : 1) * (Number(h) * 60 + Number(m)) * MINUTE);
}

// ── Events ───────────────────────────────────────────────────────────
export interface EventIn {
  uid: string; kind: EventKind; from: number; to: number | null; label: EventLabel | null; causes: Cause[] | null;
  facts: { program?: string; reason?: Reason; boot?: number; others?: Other[] };
  processes?: { uid: string; at: number; list: unknown[] }[] | null;
}
const count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
/** Why it may have been that. The same signs as on the page. */
export function signOf(why: Why): string {
  switch (why.key) {
    case "cpu": case "mem": case "disk":
      return `${{ cpu: "CPU", mem: "Memory", disk: "Disk" }[why.key]}${why.name ? " " + plain(why.name) : ""} at ${Math.round(why.value)}%${why.usual === undefined ? "" : `, usually ${Math.round(why.usual)}%`}`;
    case "grew": return `Memory up by ${Math.round(why.value)} points in 40 minutes`;
    case "killed": return count(why.value, "program", "programs") + " ended for lack of memory";
    case "exit": return "Exit code " + why.value;
    case "together": return count(why.value, "server", "servers") + " lost at the same time";
    case "earlier": return `Began ${count(why.value, "minute", "minutes")} earlier`;
    default: return { holds: "It runs on that node", uses: "It is connected to that node", notKilled: "No sign of lacking memory", timeout: "Timed out", boot: "Restarted afterwards", said: "The server said it was shutting down",
      agentSaid: "The agent said it was being stopped", answers: "The server still answered", noWord: "No shutdown signal" }[why.key];
  }
}
const PROCESSES = 5;
/** What used the most, by name. */
export const processNames = (list: unknown[]) => list.slice(0, PROCESSES).map(one => plain((one as { name?: unknown } | null)?.name)).filter(Boolean);

/** An event as this connection may know it. Null if it is about nothing it may read. */
export function eventView(event: EventIn, { labels, zone, processes, now }: { labels: Labels; zone: string; processes: boolean; now: number }) {
  const words = textsOf("en").report, { uid, kind, from, to, facts } = event, own = labels.get(uid), others = facts.others ?? [];
  const known = others.filter(other => labels.has(other.uid)), hidden = new Set(others.filter(other => other.uid !== uid && !labels.has(other.uid)).map(other => other.uid));
  const named = [...new Set(known.map(other => [other.uid !== uid && labels.get(other.uid), other.program && plain(other.program)].filter(Boolean).join(" · ")))].filter(Boolean);
  const time = { started: timeIn(from, zone), ended: to === null ? null : timeIn(to, zone), ...(kind !== "boot" && { minutes: Math.max(1, Math.round(((to ?? now) - from) / MINUTE)) }) };
  if (own === undefined) {
    // It began at a node that nobody shared. What became of the shared ones may be told.
    return named.length ? { ...time, what: known.every(other => other.program) ? words.what.failed : words.what.lost, affected: named, began_at: "a node that is not shared", ...(hidden.size > 0 && { others_not_shared: hidden.size }) } : null;
  }
  const reason = kind === "failed" ? reasonText(facts.reason ?? null, "en") : null;
  const top = processes ? event.processes?.find(one => one.uid === uid && one.at > now - PROCESS_LIFETIME) : undefined, names = top ? processNames(top.list) : [];
  return {
    ...time, server: own, what: words.what[kind], ...(kind === "failed" && facts.program && { check: plain(facts.program) }), ...(reason && { reason }),
    ...(facts.boot && kind !== "boot" && { restarted: timeIn(facts.boot, zone) }),
    ...(named.length && { also_failed: named.slice(0, 20) }), ...(named.length > 20 && { also_failed_more: named.length - 20 }), ...(hidden.size > 0 && { others_not_shared: hidden.size }),
    ...(event.causes?.length && { possible_causes: event.causes.slice(0, 3).map(({ key, sure, why, node }) => ({
      cause: node ? `${labels.get(node.uid) ?? "A node that is not shared"}: ${words.what[node.kind]}` : words.causes[key], certain: sure, signs: why.map(signOf) })) }),
    ...(names.length && { busiest_processes: names }), ...(event.label && { marked_by_a_person_as: event.label }),
  };
}

// ── Reports ──────────────────────────────────────────────────────────
// Whatever holds a name that somebody else chose.
const NAMES = new Set(["name", "program", "disk", "top"]);
function tidy<T>(value: T, labels: Labels): T {
  if (Array.isArray(value)) return value.map(one => tidy(one, labels)) as T;
  if (!value || typeof value !== "object") return value;
  const label = labels.get((value as { uid?: string }).uid ?? "");
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, typeof one !== "string" || !NAMES.has(key) ? tidy(one, labels) : key === "name" && label ? label : plain(one)])) as T;
}
const level = (value: Level | null) => value && { average: Math.round(value.mean), highest: Math.round(value.max), ...(value.by !== null && { change: Math.round(value.by) }) };

export function reportView(saved: { kind: ReportKind; day: string; content: Report }, { labels, zone, processes, now, offset }: { labels: Labels; zone: string; processes: boolean; now: number; offset: number }) {
  const { kind, day } = saved, about: About = { kind, day, zone, lang: "en" }, { last, from, to } = periodOf(kind, day, zone);
  const { servers, changes, events, deaf } = tidy(onlyFor(saved.content, uid => labels.has(uid)), labels);
  const more = offset + SERVERS < servers.length;
  return {
    report: kind, first_day: day, last_day: last,
    ...(!offset && {
      changes: changes.map(change => {
        const { title, lines, cause } = told(change, { events }, about, processes);
        return { what: title, ...(lines.length && { details: lines }), ...(cause && { possible_cause: cause.text, certain: cause.sure }) };
      }),
      events: events.slice(0, EVENTS).map(event => {
        const note = eventNote(event, "en", Math.min(to, now));
        return { started: timeIn(event.from, zone), server: event.name, what: eventName(event, "en"), ...(note && { note }), ...(event.label && { marked_by_a_person_as: event.label }) };
      }),
      event_count: events.length,
    }),
    servers: servers.slice(offset, offset + SERVERS).map(({ name, cpu, mem, disk, share, away }) => ({
      name, cpu_percent: level(cpu), memory_percent: level(mem), disk_percent: disk && { ...(disk.name && { disk: disk.name }), at_the_end: Math.round(disk.used), ...(disk.by !== null && { change: Math.round(disk.by) }) },
      ...(share < .995 && { measured_percent_of_the_time: Math.round(share * 100) }), ...(away >= MINUTE && { minutes_offline: Math.round(away / MINUTE) }) })),
    next_offset: more ? offset + SERVERS : null,
    ...(deaf >= MINUTE && { note: `Dorack itself was off for ${count(Math.round(deaf / MINUTE), "minute", "minutes")} of the ${Math.round((to - from) / DAY)} days.` }),
  };
}

// ── Usage ────────────────────────────────────────────────────────────
/** One step of time. `n` is for how many minutes there were values. */
export interface Step { i: number; n: number; cpu: number | null; cpuMax: number | null; mem: number | null; memMax: number | null; disk: number | null; netIn: number | null; netInMax: number | null; netOut: number | null; netOutMax: number | null }
/** Averages and the highest value of the whole time, and one value for each step. */
export function usageView(steps: Step[], size: number) {
  const line = (of: "cpu" | "mem" | "disk" | "netIn" | "netOut", highest: (step: Step) => number | null, divide = 1) => {
    const known = steps.filter(step => step[of] !== null && step.i >= 0 && step.i < size), minutes = known.reduce((sum, step) => sum + step.n, 0);
    if (!known.length || !minutes) return null;
    const points: (number | null)[] = Array(size).fill(null), short = (value: number) => Math.round(value / divide);
    for (const step of known) points[step.i] = short(step[of]!);
    return { average: short(known.reduce((sum, step) => sum + step[of]! * step.n, 0) / minutes), highest: short(Math.max(...known.map(step => highest(step) ?? step[of]!))), points };
  };
  return {
    cpu_percent: line("cpu", step => step.cpuMax), memory_percent: line("mem", step => step.memMax), disk_percent: line("disk", step => step.disk),
    network_in_kb_s: line("netIn", step => step.netInMax, 1024), network_out_kb_s: line("netOut", step => step.netOutMax, 1024),
  };
}
