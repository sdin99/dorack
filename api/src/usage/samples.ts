// How readings become a history. Pure, so the rules can be tested without
// waiting a year for them.

/** One device. GPUs are kept beside their machine, which has the disk. */
export interface Unit {
  /** Percent of the time it was working. */
  busy?: number;
  /** Percent in use, and all there is, in GiB. */
  memory?: number;
  memoryTotal?: number;
  disk?: number;
  diskTotal?: number;
}
export interface Sample extends Unit { gpus?: Unit[]; uptimeSeconds?: number }

/** What a graph can say for certain. Silence may be a failure or somebody's wish. */
export type MarkKind = "run" | "silent" | "maintenance" | "boot";

export const MINUTE = 60_000;
// Minutes per row, and how long such rows stay. An hour more than people can
// ask for, so the oldest point of a graph is there too.
export const KEEP = [[1, 25], [10, 8 * 24], [60, 366 * 24]] as const;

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
  gpus?: { percent?: number; memoryUsed?: number; memoryTotal?: number }[];
};
export const sampleOf = (m: Bytes): Sample => ({
  busy: m.cpuPercent, memory: share(m.memoryUsed, m.memoryTotal), memoryTotal: gib(m.memoryTotal),
  disk: share(m.diskUsed, m.diskTotal), diskTotal: gib(m.diskTotal), uptimeSeconds: m.uptimeSeconds,
  gpus: m.gpus?.map(g => ({ busy: g.percent, memory: share(g.memoryUsed, g.memoryTotal), memoryTotal: gib(g.memoryTotal) })),
});

export interface Row {
  step: number; node_uid: string; at: string; gpu: number;
  busy: number | null; busy_max: number | null; memory: number | null; memory_max: number | null; memory_total: number | null;
  disk: number | null; disk_total: number | null;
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
  last: Unit = {};
  add(unit: Unit) {
    for (const key of ["busy", "memory", "disk"] as const) this[key].add(unit[key]);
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
    tallies.forEach(({ busy, memory, disk, last }, gpu) => {
      if (busy.max === null && memory.max === null && disk.max === null) return;
      this.done.push({ step: 1, node_uid: nodeUid, at: new Date(minute * MINUTE).toISOString(), gpu,
        busy: busy.value, busy_max: busy.max, memory: memory.value, memory_max: memory.max, memory_total: last.memoryTotal ?? null,
        disk: disk.value, disk_total: last.diskTotal ?? null });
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
