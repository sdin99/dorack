// When somebody hears of a disk that is nearly full, and when that it has room
// again. Pure. What counts as nearly full is in usage/disks.ts.
//
// A disk stays near its limit for weeks. So one that was told of has room again
// only once it is clearly below, and both have to last a while.

const MINUTE = 60_000;
export const LASTS = 10 * MINUTE;
/** Without a reading for so long, nobody knows how long it has been so. */
export const GAP = 5 * MINUTE;
/** A disk that nobody reads any more is forgotten without a word. */
export const FORGET = 7 * 24 * 60 * MINUTE;
/** Below this there is room, and below the other one if this much is left, in GiB. */
export const ROOM = 88;
export const ROOM_LARGE = 93;
export const ROOM_LEFT = 110;

export interface DiskSaid {
  /** Empty when only the one of the system is known, without its name. */
  path: string;
  system: boolean;
  used: number;
  left: number | null;
  fullAt: number | null;
}
/** `high` is what the page shows as worth a look. */
export interface DiskRead { nodeUid: string; disk: string; high: boolean; said: DiskSaid }
export interface DiskAlert { id: string; nodeUid: string; disk: string; since: number; seenAt: number; openedAt: number | null; easedAt: number | null }
export type DiskStep =
  | { do: "notice"; read: DiskRead }
  | { do: "keep"; id: string; read: DiskRead; since: number; openedAt: number | null; easedAt: number | null; closedAt: number | null }
  | { do: "forget"; id: string };

export const hasRoom = ({ high, said: { used, left } }: Pick<DiskRead, "high" | "said">) =>
  !high && (used < ROOM || used < ROOM_LARGE && left !== null && left > ROOM_LEFT);

export function planDisks(reads: DiskRead[], alerts: DiskAlert[], now: number): DiskStep[] {
  const keyOf = ({ nodeUid, disk }: { nodeUid: string; disk: string }) => nodeUid + disk;
  const read = new Map(reads.map(one => [keyOf(one), one])), known = new Set(alerts.map(keyOf));
  return [
    ...alerts.flatMap((alert): DiskStep[] => {
      const one = read.get(keyOf(alert)), away = now - alert.seenAt;
      if (!one) return away > (alert.openedAt === null ? GAP : FORGET) ? [{ do: "forget", id: alert.id }] : [];
      const keep = { do: "keep" as const, id: alert.id, read: one, since: alert.since, openedAt: alert.openedAt, easedAt: null, closedAt: null };
      if (alert.openedAt === null) {
        if (!one.high) return [{ do: "forget", id: alert.id }];
        const since = away > GAP ? now : alert.since;
        return [{ ...keep, since, openedAt: now - since >= LASTS ? now : null }];
      }
      if (!hasRoom(one)) return [keep];
      const easedAt = away > GAP ? now : alert.easedAt ?? now;
      return [{ ...keep, easedAt, closedAt: now - easedAt >= LASTS ? now : null }];
    }),
    ...reads.filter(one => one.high && !known.has(keyOf(one))).map((one): DiskStep => ({ do: "notice", read: one })),
  ];
}
