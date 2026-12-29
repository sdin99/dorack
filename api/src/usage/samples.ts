// How readings become a history. Pure, so the rules can be tested without
// waiting a year for them.

import type { Disk } from "./disks.js";

/** One device. GPUs are kept beside their machine, which has the disk of its system. */
export interface Unit {
  /** Percent of the time it was working. */
  busy?: number;
  /** Percent in use, and all there is, in GiB. */
  memory?: number;
  memoryTotal?: number;
  disk?: number;
  diskTotal?: number;
  /** Bytes per second. Only the machine itself has these. */
  netIn?: number;
  netOut?: number;
  diskRead?: number;
  diskWrite?: number;
}
/** `oom` is how many programs Linux ended for want of memory since the reading before. */
export interface Sample extends Unit { gpus?: Unit[]; uptimeSeconds?: number; oom?: number; disks?: Disk[] }

/** What a graph can say for certain. Silence may be a failure or somebody's wish. */
export type MarkKind = "run" | "silent" | "maintenance" | "boot";
/** What said that it was being stopped before it went silent. */
export type MarkCause = "host" | "agent";

export const MINUTE = 60_000;
// Minutes per row, and how many hours such rows stay. An hour more than people
// can ask for, so the oldest point of a graph is there too. How long the rows
// of an hour stay is a setting (record-events.ts).
export const KEEP = [[1, 25], [10, 8 * 24]] as const;
export const KEEP_PROCESSES_DAYS = 7;
export const PROCESS_LIFETIME = KEEP_PROCESSES_DAYS * 1440 * MINUTE;

export const RANGES = {
  "1h": { hours: 1, step: 1, every: 1 },
  "24h": { hours: 24, step: 1, every: 5 },
  "7d": { hours: 7 * 24, step: 10, every: 30 },
  "30d": { hours: 30 * 24, step: 60, every: 120 },
  // A day of the reader, not of UTC.
  "1y": { hours: 365 * 24, step: 60, every: 1440 },
} as const;
export type Range = keyof typeof RANGES;
export const isRange = (value: unknown): value is Range => typeof value === "string" && Object.hasOwn(RANGES, value);

const share = (used?: number, total?: number) => used === undefined || !total ? undefined : Math.min(100, used / total * 100);
const gib = (bytes?: number) => bytes ? bytes / 2 ** 30 : undefined;
type Bytes = {
  cpuPercent?: number; memoryUsed?: number; memoryTotal?: number; diskUsed?: number; diskTotal?: number; uptimeSeconds?: number;
  netIn?: number; netOut?: number; diskRead?: number; diskWrite?: number;
  gpus?: { percent?: number; memoryUsed?: number; memoryTotal?: number }[];
};
export const sampleOf = (m: Bytes): Sample => ({
  busy: m.cpuPercent, memory: share(m.memoryUsed, m.memoryTotal), memoryTotal: gib(m.memoryTotal),
  disk: share(m.diskUsed, m.diskTotal), diskTotal: gib(m.diskTotal), uptimeSeconds: m.uptimeSeconds,
  netIn: m.netIn, netOut: m.netOut, diskRead: m.diskRead, diskWrite: m.diskWrite,
  gpus: m.gpus?.map(g => ({ busy: g.percent, memory: share(g.memoryUsed, g.memoryTotal), memoryTotal: gib(g.memoryTotal) })),
});

export interface Row {
  step: number; node_uid: string; at: string; gpu: number;
  busy: number | null; busy_max: number | null; memory: number | null; memory_max: number | null; memory_total: number | null;
  disk: number | null; disk_total: number | null;
  net_in: number | null; net_in_max: number | null; net_out: number | null; net_out_max: number | null;
  disk_read: number | null; disk_read_max: number | null; disk_write: number | null; disk_write_max: number | null;
  oom: number | null;
}

class Mean {
  private sum = 0;
  private count = 0;
  max: number | null = null;
  add(value?: number) {
    if (value === undefined) return;
    this.sum += value;
    this.count++;
    this.max = Math.max(this.max ?? value, value);
  }
  get value() { return this.count ? this.sum / this.count : null; }
}
class Tally {
  busy = new Mean();
  memory = new Mean();
  disk = new Mean();
  netIn = new Mean();
  netOut = new Mean();
  diskRead = new Mean();
  diskWrite = new Mean();
  oom: number | null = null;
  last: Unit = {};
  add(unit: Unit & { oom?: number }) {
    for (const key of ["busy", "memory", "disk", "netIn", "netOut", "diskRead", "diskWrite"] as const) this[key].add(unit[key]);
    if (unit.oom !== undefined) this.oom = (this.oom ?? 0) + unit.oom;
    this.last = unit;
  }
}

/** Readings arrive every few seconds. One row a minute is what they leave. */
export class Minutes {
  private open = new Map<string, { minute: number; tallies: Tally[] }>();
  private done: Row[] = [];

  add(nodeUid: string, sample: Sample, at: number) {
    const minute = Math.floor(at / MINUTE), current = this.open.get(nodeUid);
    if (current && current.minute !== minute) this.close(nodeUid);
    const { tallies } = this.open.get(nodeUid) ?? { tallies: [] };
    [sample, ...(sample.gpus ?? [])].forEach((unit, i) => (tallies[i] ??= new Tally()).add(unit));
    this.open.set(nodeUid, { minute, tallies });
  }

  private close(nodeUid: string) {
    const { minute, tallies } = this.open.get(nodeUid)!;
    this.open.delete(nodeUid);
    tallies.forEach(({ busy, memory, disk, netIn, netOut, diskRead, diskWrite, oom, last }, gpu) => {
      if ([busy, memory, disk, netIn, diskRead].every(mean => mean.max === null)) return;
      this.done.push({ step: 1, node_uid: nodeUid, at: new Date(minute * MINUTE).toISOString(), gpu,
        busy: busy.value, busy_max: busy.max, memory: memory.value, memory_max: memory.max, memory_total: last.memoryTotal ?? null,
        disk: disk.value, disk_total: last.diskTotal ?? null,
        net_in: netIn.value, net_in_max: netIn.max, net_out: netOut.value, net_out_max: netOut.max,
        disk_read: diskRead.value, disk_read_max: diskRead.max, disk_write: diskWrite.value, disk_write_max: diskWrite.max, oom });
    });
  }

  /** The minutes that are over. All of them when Dorack stops. */
  take(now = Infinity) {
    for (const [uid, { minute }] of this.open) if ((minute + 1) * MINUTE <= now) this.close(uid);
    return this.done.splice(0);
  }

  /** The database did not answer. Keep them for the next try, but not without end. */
  giveBack(rows: Row[]) {
    this.done = [...rows, ...this.done].slice(-20_000);
  }
}

/** When the machine started, if that was after it was last heard. Otherwise nobody can tell a restart from a clock that was set. */
export function bootAfter(uptimeSeconds: number | undefined, at: number, heardAt: number | undefined) {
  if (uptimeSeconds === undefined || heardAt === undefined) return null;
  const boot = at - uptimeSeconds * 1000;
  return boot > heardAt ? boot : null;
}

export interface Span { from: number; to: number }
/** When Dorack was not there to listen. Before its first run there is no history at all. */
export function gapsBetween(runs: Span[], from: number, to: number): Span[] {
  const gaps: Span[] = [];
  runs.forEach((run, i) => {
    const gap = { from: Math.max(from, run.to), to: Math.min(to, runs[i + 1]?.from ?? to) };
    if (gap.to - gap.from > RUN_GAP) gaps.push(gap);
  });
  return gaps;
}
/** What is left of a span outside of the others. Not for less than a minute. */
export function outside({ from, to }: Span, others: Span[]): Span[] {
  let left = [{ from, to }];
  for (const other of others) left = left.flatMap(span => other.to <= span.from || other.from >= span.to ? [span]
    : [{ from: span.from, to: other.from }, { from: other.to, to: span.to }]);
  return left.filter(span => span.to - span.from >= MINUTE);
}
// An update restarts Dorack within a minute or so. That leaves no hole.
export const RUN_GAP = 3 * MINUTE;
