// What happened, one entry for each thing. Pure.
//
// The same thing may be noticed several times: a host goes silent (a mark), its
// check fails (an outage), its virtual machines go silent as well (more marks),
// and it comes back with a restart (another mark). People see one event.

import type { Opened, Reason } from "../notify/message.js";
import { MINUTE, type MarkCause, type MarkKind } from "./samples.js";

/** `lost`, `stopped` and `quit` are silences: without a word, or the host or its agent said that it stops. */
export type EventKind = "lost" | "stopped" | "quit" | "failed" | "boot" | "maintenance" | "jobFailed" | "jobMissed";
/** What jobs (jobs/) say about themselves. No mark and no outage belongs to it. */
export const JOB_KINDS = ["jobFailed", "jobMissed"] as const satisfies readonly EventKind[];
export const isJob = (kind: EventKind) => (JOB_KINDS as readonly EventKind[]).includes(kind);
export interface Other { uid: string; name: string; program?: string }
export interface Values { cpu?: number; mem?: number; disk?: number }
export interface EventFacts {
  /** Names as they were then. */
  name: string;
  program?: string;
  reason?: Reason;
  /** When the machine started, if it did so before the event was over. */
  boot?: number;
  others?: Other[];
  /** The machine it ran on, its last minute before, and what is usual there. Not without three days of history. `disk` names the disk if it is not the one of the system. */
  machine?: { uid: string; at?: number; last: Values; usual?: Values; grew?: number; killed?: number; disk?: string };
  /** The agent was silent while the machine still answered. */
  answers?: boolean;
  /** When a job was due that nothing was heard of, and how many minutes it had. */
  due?: number;
  grace?: number;
}
/** What a person says an event was. Dorack never says so by itself. */
export const LABELS = ["outage", "planned"] as const;
export type EventLabel = typeof LABELS[number];
export interface Line { uid: string; key: "cpu" | "mem" | "disk" | "netIn" | "netOut" | "gpu" | "vram"; gpu?: number; name?: string; v: (number | null)[] }
/** One value a minute from `from` on. */
export interface KeptSpan { from: number; lines: Line[] }
export interface Kept {
  servers: { uid: string; name: string }[];
  spans: KeptSpan[];
  processes?: { uid: string; at: number; list: unknown[] }[];
}

export interface MarkIn { id: string; nodeUid: string; kind: Exclude<MarkKind, "run">; from: number; to: number | null; cause?: MarkCause | null }
export interface OutageIn { id: string; nodeUid: string; checkKey: string; opened: Opened; to: number | null }
export interface Found {
  nodeUid: string; checkKey: string | null; kind: EventKind; from: number; to: number | null;
  markId: string | null; outageId: string | null; facts: Omit<EventFacts, "machine" | "answers">;
}

// A silence alone is no event yet: an outage may explain it within minutes.
const WAIT = 6 * MINUTE;
// A machine that restarted may take a while until it reports.
const AFTER_BOOT = 5 * MINUTE;
const end = (span: { to: number | null }) => span.to ?? Infinity;
const meets = (a: { from: number; to: number | null }, b: { from: number; to: number | null }) => a.from <= end(b) + MINUTE && b.from <= end(a) + MINUTE;
const silence = (cause?: MarkCause | null): EventKind => cause === "host" ? "stopped" : cause === "agent" ? "quit" : "lost";
const said: Record<string, EventKind> = { agentLost: "lost", hostShutdown: "stopped", agentQuit: "quit" };

type Draft = Found & { silent: boolean };
export function eventsFrom({ marks, outages, nodes, now }: {
  marks: MarkIn[]; outages: OutageIn[]; nodes: Map<string, { name: string; parentUid: string | null }>; now: number;
}): Found[] {
  const drafts: Draft[] = [], quiet = marks.filter(mark => mark.kind === "silent" && nodes.has(mark.nodeUid)).sort((a, b) => a.from - b.from);
  const used = new Set<string>();
  const joins = (draft: Draft, uid: string) => {
    if (uid !== draft.nodeUid && !draft.facts.others!.some(other => other.uid === uid)) draft.facts.others!.push({ uid, name: nodes.get(uid)!.name });
  };

  for (const { id, nodeUid, checkKey, opened, to } of outages) {
    if (!nodes.has(nodeUid)) continue;
    // A silence that only began when it was over is another one, however soon.
    const span = { from: opened.since, to }, own = checkKey === "infra" ? quiet.filter(mark => mark.nodeUid === nodeUid && meets(mark, span) && mark.from <= end(span)) : [];
    const others = opened.others.map(({ uid, name, program }) => ({ uid, name, ...(program && { program }) }));
    const kind = own.length ? silence(own[0].cause) : said[opened.reason?.name ?? ""] ?? "failed";
    for (const mark of own) used.add(mark.id);
    drafts.push({ nodeUid, checkKey: kind === "failed" ? checkKey : null, kind, silent: kind !== "failed", markId: own[0]?.id ?? null, outageId: id,
      from: Math.min(opened.since, ...own.map(mark => mark.from)),
      // The machine is back as soon as it is heard, even if something on it still fails.
      to: !own.length ? to : own.some(mark => mark.to === null) ? null : Math.max(...own.map(mark => mark.to!)),
      facts: { name: opened.cause.name, ...(opened.cause.program && { program: opened.cause.program }), ...(opened.reason && { reason: opened.reason }), others } });
  }
  // The outage explains these.
  for (const mark of quiet) {
    if (used.has(mark.id)) continue;
    const draft = drafts.find(draft => draft.facts.others!.some(other => other.uid === mark.nodeUid && !other.program)
      && meets(mark, { from: draft.from, to: outages.find(outage => outage.id === draft.outageId)!.to }));
    if (draft) used.add(mark.id);
  }
  // A short silence has no outage. A machine still goes silent along with the one it runs on.
  const above = (uid: string) => {
    const path: string[] = [];
    for (let at = nodes.get(uid)?.parentUid; at && !path.includes(at); at = nodes.get(at)?.parentUid) path.push(at);
    return path;
  };
  const alone = quiet.filter(mark => !used.has(mark.id)).map(mark => ({ mark, path: above(mark.nodeUid) })).sort((a, b) => a.path.length - b.path.length || a.mark.from - b.mark.from);
  for (const { mark, path } of alone) {
    // A stopped agent says nothing about what runs on its host.
    const host = drafts.find(draft => draft.silent && draft.kind !== "quit" && path.includes(draft.nodeUid) && meets(mark, draft));
    if (host) joins(host, mark.nodeUid);
    else drafts.push({ nodeUid: mark.nodeUid, checkKey: null, kind: silence(mark.cause), silent: true, markId: mark.id, outageId: null, from: mark.from, to: mark.to,
      facts: { name: nodes.get(mark.nodeUid)!.name, others: [] } });
  }
  const ready = drafts.filter(draft => draft.outageId || draft.to !== null || now - draft.from >= WAIT);
  for (const mark of marks) if (mark.kind === "maintenance" && nodes.has(mark.nodeUid)) {
    ready.push({ nodeUid: mark.nodeUid, checkKey: null, kind: "maintenance", silent: true, markId: mark.id, outageId: null, from: mark.from, to: mark.to, facts: { name: nodes.get(mark.nodeUid)!.name, others: [] } });
  }
  for (const boot of marks) {
    if (boot.kind !== "boot" || !nodes.has(boot.nodeUid)) continue;
    const during = (draft: Draft) => draft.silent && boot.from >= draft.from - MINUTE && boot.from <= end(draft) + AFTER_BOOT;
    const own = drafts.concat(ready).find(draft => draft.nodeUid === boot.nodeUid && during(draft));
    if (own) own.facts.boot = boot.from;
    else if (!drafts.some(draft => during(draft) && draft.facts.others!.some(other => other.uid === boot.nodeUid))) {
      ready.push({ nodeUid: boot.nodeUid, checkKey: null, kind: "boot", silent: false, markId: boot.id, outageId: null, from: boot.from, to: boot.from,
        facts: { name: nodes.get(boot.nodeUid)!.name, others: [] } });
    }
  }
  return ready.map(({ silent: _, facts: { others, ...facts }, ...event }) => ({ ...event, facts: { ...facts, ...(others!.length && { others }) } }));
}

export const BEFORE = 60 * MINUTE;
export const AFTER = 30 * MINUTE;
// Up to so long an event is kept as a whole. After that, how it began and how it ended.
const WHOLE = 120 * MINUTE;
/** The stretches of time whose minutes stay with an event. */
export function spansOf(from: number, to: number | null): { from: number; to: number }[] {
  const floor = (at: number) => Math.floor(at / MINUTE) * MINUTE;
  if (to !== null && to - from <= WHOLE) return [{ from: floor(from - BEFORE), to: floor(to + AFTER) }];
  const start = { from: floor(from - BEFORE), to: floor(from + AFTER) };
  return to === null ? [start] : [start, { from: floor(to - AFTER), to: floor(to + AFTER) }];
}

export const KEEP_CHOICES = [90, 180, 365, 730, 0] as const;
export const DEFAULT_KEEP_DAYS = 365;
