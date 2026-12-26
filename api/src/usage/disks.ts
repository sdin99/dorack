// The disks of a server: which of them count, which one speaks for all, and
// what is written down. Pure.

import type { Sample } from "./samples.js";

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;

/** Where files are kept, such as a partition. */
export interface Disk {
  /** /srv/photo, or D: on Windows. */
  path: string;
  label?: string;
  /** The one the system itself is on. */
  system?: boolean;
  /** Percent in use, and all there is, in GiB. */
  used?: number;
  total?: number;
  /** Why nothing is known: the agent may not look there, its account may not, or the disk does not answer. */
  state?: DiskState;
}
export const DISK_STATES = ["hidden", "denied", "silent"] as const;
export type DiskState = typeof DISK_STATES[number];
export const MOST_DISKS = 32;

/** From here on a disk is worth a look, and from here on however much is left. */
export const DISK_HIGH = 90;
export const DISK_FULL = 95;
/** Between the two, only if it has less left than this, in GiB. A large disk at 91 percent has a lot left. */
export const DISK_LOW = 100;
/** A small partition is soon half full without meaning anything, in GiB. */
export const DISK_SMALL = 2;

export const leftOf = ({ used, total }: Disk) => used === undefined || !total ? undefined : total * (1 - used / 100);
export const counts = ({ used, total, system }: Disk) => used !== undefined && (!!system || (total ?? 0) >= DISK_SMALL || used >= DISK_HIGH);
/** The one that stands for all of them where there is room for one. */
export const fullestOf = (disks: readonly Disk[] = []) => disks.filter(counts).reduce<Disk | undefined>((best, disk) =>
  !best || disk.used! > best.used! || disk.used === best.used && disk.system ? disk : best, undefined);
export const worthALook = (disk: Disk, fullAt: number | null) => disk.used !== undefined
  && (disk.used >= DISK_FULL || disk.used >= DISK_HIGH && ((leftOf(disk) ?? 0) < DISK_LOW || fullAt !== null));

// The kinds that need a disk of their own computer. Everything else is in
// memory, on the network, or an image that is full by design.
const KINDS = new Set(["ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "bcachefs", "f2fs", "jfs", "nilfs2", "reiserfs", "vfat", "msdos", "exfat", "ntfs", "ntfs3", "fuseblk", "hfs", "hfsplus", "ufs"]);
// As in agent/disks_linux.go: what container engines and Kubernetes mount for
// themselves, the partition the firmware starts from, and snapshots.
const NOT_DISKS = /^\/(etc|run|snap|proc|sys|dev)\/|^\/(boot\/)?efi$|^\/var\/lib\/(docker|containers|containerd|kubelet)\/|\/\.zfs\/|\/(subvol|basevol)-\d+-disk-\d+$/;

export interface FileSystem { device: string; path: string; kind: string; size?: number; available?: number; readOnly?: boolean; error?: string }
/** What node_exporter lists, down to the disks. In bytes. */
export function disksOf(all: Iterable<FileSystem>): Disk[] {
  const list = [...all], root = list.find(one => one.path === "/");
  const read = ({ path, size, available = 0, error }: FileSystem): Disk => ({ path, ...(path === "/" && { system: true }),
    ...(size ? { used: Math.min(100, Math.max(0, (size - available) / size * 100)), total: size / 2 ** 30 } : { state: error && /permi|denied/i.test(error) ? "denied" as const : "silent" as const }) });
  // The same disk can be in several places. The shortest path is the one people gave it.
  const places = new Map<string, FileSystem>();
  for (const one of list) {
    if (one.path === "/" || !KINDS.has(one.kind) || one.readOnly || NOT_DISKS.test(one.path) || one.device === root?.device) continue;
    const known = places.get(one.device);
    if (!known || !known.size && one.size || !known.size === !one.size && one.path.length < known.path.length) places.set(one.device, one);
  }
  // The file systems of a ZFS pool all say that what is left is theirs. One with a quota has less.
  const disks: FileSystem[] = [], poolOf = (one: FileSystem) => one.kind === "zfs" ? one.device.split("/")[0] : undefined;
  for (const one of [...(root ? [root] : []), ...places.values()]) {
    const near = (other: FileSystem) => Math.abs((other.available ?? 0) - (one.available ?? 0)) <= Math.max(2 ** 26, (one.available ?? 0) / 100);
    const i = one.size && poolOf(one) ? disks.findIndex(other => poolOf(other) === poolOf(one) && other.size && near(other)) : -1;
    if (i < 0) { disks.push(one); continue; }
    const other = disks[i], used = other.size! - (other.available ?? 0) + one.size! - (one.available ?? 0);
    const name = other.path === "/" || other.path.length <= one.path.length ? other : one;
    disks[i] = { ...name, size: used + (other.available ?? 0), available: other.available };
  }
  return mostOf(disks.map(read));
}
/** The system first, and the largest if there are too many. */
export const mostOf = (disks: Disk[]) => [...disks].sort((a, b) => Number(!!b.system) - Number(!!a.system) || (b.total ?? 0) - (a.total ?? 0)).slice(0, MOST_DISKS)
  .sort((a, b) => Number(!!b.system) - Number(!!a.system) || a.path.localeCompare(b.path));

/** The disk of the system is in every reading, the others once a minute. */
export const freshDisks = (disks: Disk[] | undefined, { disk, diskTotal }: Pick<Sample, "disk" | "diskTotal">) =>
  disks?.map(one => one.system && disk !== undefined ? { ...one, used: disk, total: diskTotal, state: undefined } : one);

// ── What is written down ──────────────────────────────────────────────
// The disk of the system has its history in monitoring.usage, as before there
// were others. A disk changes slowly, so ten minutes are fine enough.
export const DISK_STEP = 10;
/** Minutes per row, and how many days such rows stay. Those of a day stay for as long as somebody chose. */
export const KEEP_DISKS = [[DISK_STEP, 8], [60, 90]] as const;
export const DISK_DAY = 1440;
/** A disk that is no longer there is shown for so long. */
export const GONE_FOR = 7 * DAY;

export interface DiskRow { node_uid: string; path: string; label: string | null; system: boolean; at: string; seen: string; used: number; total: number | null }
type Open = { from: number; nodeUid: string; disk: Disk; seen: number };
/** One row in ten minutes, with the last reading: how full it was just before something happened matters more than the mean. */
export class DiskTimes {
  private open = new Map<string, Open>();
  private done: DiskRow[] = [];

  add(nodeUid: string, disks: readonly Disk[], at: number) {
    const from = Math.floor(at / (DISK_STEP * MINUTE)) * DISK_STEP * MINUTE;
    for (const disk of disks) {
      if (disk.used === undefined) continue;
      const key = nodeUid + disk.path, before = this.open.get(key);
      if (before && before.from !== from) this.close(key, before);
      this.open.set(key, { from, nodeUid, disk, seen: at });
    }
  }
  private close(key: string, { from, nodeUid, disk, seen }: Open) {
    this.open.delete(key);
    this.done.push({ node_uid: nodeUid, path: disk.path, label: disk.label ?? null, system: !!disk.system, at: new Date(from).toISOString(), seen: new Date(seen).toISOString(), used: disk.used!, total: disk.total ?? null });
  }
  /** The times that are over. All of them when Dorack stops. */
  take(now = Infinity) {
    for (const [key, open] of this.open) if (open.from + DISK_STEP * MINUTE <= now) this.close(key, open);
    return this.done.splice(0);
  }
  /** The database did not answer. Keep them for the next try, but not without end. */
  giveBack(rows: DiskRow[]) {
    this.done = [...rows, ...this.done].slice(-20_000);
  }
}
