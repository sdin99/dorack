// Looking back: how fine the values are, what a search may be about, and what
// happened one after the other. Pure, and shared with the web app.

import type { EventKind, Values } from "./events.js";
import type { Reason } from "../notify/message.js";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
export const GRAINS = [1, 5, 10, 30, 60, 180, 360, 1440, 4320, 10_080, 20_160] as const;
/** Minutes for one step of colour: as fine as they are still there, and not finer than the width can show. */
export function grainOf(from: number, to: number, now: number, most: number): number {
  const least = from >= now - 24 * HOUR - 5 * MINUTE ? 1 : from >= now - 7.5 * 24 * HOUR ? 10 : 60;
  return GRAINS.find(step => step >= least && (to - from) / MINUTE / step <= most) ?? GRAINS.at(-1)!;
}
/** The rows such steps are made of (samples.ts, KEEP). */
export const sourceOf = (grain: number) => grain >= 60 ? 60 : grain >= 10 ? 10 : 1;

export const KINDS = ["lost", "stopped", "quit", "failed", "boot", "maintenance", "jobFailed", "jobMissed"] as const satisfies readonly EventKind[];
/** Several of one kind are alternatives. Different kinds have to be true together. */
export const ABOUT = ["server", "tag", "kind", "cause", "label", "text"] as const;
export type About = typeof ABOUT[number];
/** `means` are the kinds, causes and labels that the words of `text` name in the reader's language. */
export type Conditions = Partial<Record<About | "means", string[]>>;

/** An event, as far as a search needs it. `text` and `typed` say whether the words of the search are in it. */
export interface Hit { uid: string; also: string[]; kind: string; causes: string[]; label: string | null; text: boolean; typed: boolean }
export type Choices = Record<"server" | "tag" | "kind" | "cause" | "label", Record<string, number>> & { typed: number };
/** How many events each further condition would leave. */
export function choicesOf(hits: Iterable<Hit>, conditions: Conditions, placesOf: (hit: Hit) => string[], tagsOf: (uid: string) => string[]): Choices {
  const counts: Choices = { server: {}, tag: {}, kind: {}, cause: {}, label: {}, typed: 0 };
  for (const hit of hits) {
    const nodes = [...new Set([hit.uid, ...hit.also])];
    const values = { server: placesOf(hit), tag: [...new Set(nodes.flatMap(tagsOf))], kind: [hit.kind], cause: hit.causes, label: hit.label ? [hit.label] : [] };
    const failing = ABOUT.filter(about => conditions[about]?.length && !(about === "text" ? hit.text : values[about].some(value => conditions[about]!.includes(value))));
    if (failing.length > 1) continue;
    for (const about of ["server", "tag", "kind", "cause", "label"] as const) if (!failing.length || failing[0] === about)
      for (const value of new Set(values[about])) counts[about][value] = (counts[about][value] ?? 0) + 1;
    if (hit.typed && (!failing.length || failing[0] === "text")) counts.typed++;
  }
  return counts;
}

export interface Who { name: string; program?: string }
/** `last` is the last reading, `also…` is about others, `back` and `over` end it. */
export type Step = { at: number; key: "last" | EventKind | "alsoFailed" | "alsoLost" | "booted" | "back" | "over" | "alsoBack"; who?: Who[]; values?: Values; reason?: Reason | null };
/** What happened one after the other. Others that did the same within a minute share a line. */
export function stepsOf(event: { kind: EventKind; from: number; to: number | null; reason?: Reason | null; boot?: number; last?: Values; lastAt?: number },
  others: (Who & { kind: "failed" | "lost"; from: number; to: number | null })[]): Step[] {
  const { kind, from, to, reason, boot, last, lastAt = from - MINUTE } = event, steps: Step[] = [];
  if (last && Object.keys(last).length) steps.push({ at: lastAt, key: "last", values: last });
  steps.push({ at: from, key: kind, ...(reason && { reason }) });
  if (boot && kind !== "boot") steps.push({ at: boot, key: "booted" });
  if (to !== null && kind !== "boot") steps.push({ at: to, key: ["lost", "stopped", "quit"].includes(kind) ? "back" : "over" });
  const lines = new Map<string, Step>();
  const add = (at: number, key: Step["key"], who: Who) => {
    const id = Math.floor(at / MINUTE) + key, line = lines.get(id);
    if (!line) lines.set(id, { at, key, who: [who] });
    else if (!line.who!.some(one => one.name === who.name && one.program === who.program)) line.who!.push(who);
  };
  for (const { name, program, kind, from, to } of others) {
    const who = { name, ...(program && { program }) };
    add(from, kind === "lost" ? "alsoLost" : "alsoFailed", who);
    if (to !== null) add(to, "alsoBack", who);
  }
  const minute = (at: number) => Math.floor(at / MINUTE), rank = (step: Step) => step.who ? 3 : step.key === "last" ? 0 : step.key === kind ? 1 : 2;
  return [...steps, ...lines.values()].sort((a, b) => minute(a.at) - minute(b.at) || rank(a) - rank(b) || a.at - b.at);
}
