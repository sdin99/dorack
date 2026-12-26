// What the coloured lines of the history show: one for each server, or one for
// each host with what runs on it. Pure: node scripts/test-history.mjs
import type { HistoryMark } from "@/lib/data-source/api";
import type { Group, Server } from "./live";

type Values = (number | null)[];
export interface Lane {
  key: string; name: string; server?: Server; group?: Group; open?: boolean; inside?: boolean;
  /** The servers whose values are mixed. */
  uids: string[];
}
/** A group of one needs no fold. Whatever runs nowhere shares one, unless there is nothing else. */
export function lanesFrom(groups: Group[], opened: ReadonlySet<string>): Lane[] {
  const one = (server: Server, inside: boolean): Lane => ({ key: server.uid, name: server.name, server, uids: [server.uid], inside });
  return groups.flatMap(group => {
    const all = [...(group.host ? [group.host] : []), ...group.items];
    if (group.rest && groups.length < 2 || all.length < 2) return all.map(server => one(server, false));
    const open = opened.has(group.key);
    return [{ key: group.key, name: group.name, group, open, uids: all.map(server => server.uid) }, ...(open ? all.map(server => one(server, true)) : [])];
  });
}

/** The mean of several servers, and where one of them was high. */
export function mix(all: (Values | undefined)[], high: number): { mean: Values; peaks: boolean[] } {
  const some = all.filter((one): one is Values => !!one), mean: Values = [], peaks: boolean[] = [];
  for (let i = 0; i < Math.max(0, ...some.map(one => one.length)); i++) {
    const values = some.flatMap(one => one[i] ?? []);
    mean.push(values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
    peaks.push(some.length > 1 && values.some(value => value >= high));
  }
  return { mean, peaks };
}
export const averageOf = (values: Values) => {
  const some = values.filter(value => value !== null);
  return some.length ? some.reduce((sum, value) => sum + value, 0) / some.length : null;
};

const SHADES = 20;
export const shade = (value: number) => .06 + .94 * (Math.min(100, value) / 100) ** 1.35;
/** A path for each shade that occurs, with neighbours of the same shade joined. */
export function heatOf(values: Values): { shade: number; d: string }[] {
  const paths = new Map<number, string>(), of = (value: number | null) => value === null ? null : Math.round(Math.min(100, value) / 100 * SHADES);
  for (let i = 0; i < values.length;) {
    const level = of(values[i]);
    let end = i + 1;
    while (end < values.length && of(values[end]) === level) end++;
    if (level !== null) paths.set(level, (paths.get(level) ?? "") + `M${i} 0H${end}V1H${i}Z`);
    i = end;
  }
  return [...paths].map(([level, d]) => ({ shade: Math.round(shade(level / SHADES * 100) * 1000) / 1000, d }));
}
/** Where something was true, as from and length. */
export function runsOf(flags: boolean[]): [number, number][] {
  const runs: [number, number][] = [];
  flags.forEach((on, i) => { if (on && flags[i - 1]) runs.at(-1)![1]++; else if (on) runs.push([i, 1]); });
  return runs;
}

/** The first lines and those where something happened, in their order. The others wait behind a button. */
export function fewOf(lanes: Lane[], most: number, tells: (lane: Lane) => boolean): Lane[] {
  const tops = lanes.filter(lane => !lane.inside);
  if (tops.length <= most) return lanes;
  const kept = new Set([...tops.filter(tells), ...tops.filter(lane => !tells(lane))].slice(0, most));
  let on = false;
  return lanes.filter(lane => lane.inside ? on : on = kept.has(lane));
}

/** Only one of the servers in the group was silent. */
export type Mark = HistoryMark & { part?: boolean };
export type Placed = { kind: HistoryMark["kind"]; part?: boolean; left: number; width: number };
/** In percent of the width. What would touch is drawn once: a year may hold thousands. */
export function placed(marks: Mark[], { from, to }: { from: number; to: number }): Placed[] {
  const whole = to - from, near = .15, list: Placed[] = [];
  for (const { kind, part, from: start, to: end } of [...marks].sort((a, b) => a.kind.localeCompare(b.kind) || Number(a.part ?? false) - Number(b.part ?? false) || a.from - b.from)) {
    if (start > to || (end ?? to) < from) continue;
    const left = Math.max(0, (start - from) / whole * 100), right = Math.min(100, ((end ?? to) - from) / whole * 100), before = list.at(-1);
    if (before?.kind === kind && before.part === part && left <= before.left + before.width + near) before.width = Math.max(before.width, right - before.left);
    else list.push({ kind, ...(part && { part }), left, width: Math.max(0, right - left) });
  }
  return list.map(one => ({ ...one, left: Math.round(one.left * 1000) / 1000, width: Math.round(one.width * 1000) / 1000 }));
}
/** The marks of each lane. What fails on a server without values of its own counts for the server under it. */
export function marksFor(lanes: Lane[], marks: HistoryMark[], serverOf: (uid: string) => string | undefined): Map<string, Mark[]> {
  const byServer = new Map<string, HistoryMark[]>();
  for (const mark of marks) {
    const server = serverOf(mark.uid);
    if (server) byServer.set(server, [...(byServer.get(server) ?? []), mark]);
  }
  return new Map(lanes.map(lane => {
    const own = lane.group?.host?.uid ?? lane.server?.uid;
    // A server that was silent is hatched already. That its own check failed as well says nothing new.
    return [lane.key, lane.uids.flatMap(uid => (byServer.get(uid) ?? []).filter(mark => mark.kind === "failed" ? mark.checkKey !== "infra" || mark.uid !== own && !lane.uids.includes(mark.uid) : mark.kind !== "maintenance" || uid === own)
      .map(mark => mark.kind === "silent" && uid !== own ? { ...mark, part: true } : mark))];
  }));
}
