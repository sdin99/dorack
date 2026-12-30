// Watches the disks for the channels that want to hear of them. The rule is in
// disk-plan.ts, and the messages are sent by runtime.ts.

import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { channels, diskAlerts, diskDeliveries, nodes } from "../db/schema.js";
import { disksIn, highDisks } from "../usage/disk-history.js";
import { leftOf } from "../usage/disks.js";
import { liveValues } from "../usage/runtime.js";
import { planDisks, type DiskRead } from "./disk-plan.js";
import { wanted } from "./message.js";
import { getsOf } from "./send.js";

const MINUTE = 60_000;
// A disk is read once a minute at least.
const STALE = 3 * MINUTE;
const KEEP_CLOSED = 2 * 24 * 60 * MINUTE;
/** Nobody hears of a server that is being worked on. */
export const notAtWork = isNull(sql`${nodes.meta}->'maintenance'`);

let nextLook = 0;
export async function watchDisks(now = Date.now(), live = liveValues(now)) {
  if (now < nextLook) return;
  const here = new Map((await db.select({ uid: nodes.uid, tags: nodes.tags }).from(nodes).where(and(isNull(nodes.archivedAt), notAtWork))).map(node => [node.uid, node]));
  const fresh = new Map([...live.latest].filter(([uid, { at }]) => here.has(uid) && !live.silences.has(uid) && now - at < STALE));
  const high = new Map((await highDisks(fresh, now)).map(disk => [disk.uid + (disk.name ?? ""), disk]));
  const reads = [...fresh].flatMap(([nodeUid, { sample }]) => disksIn(sample).flatMap((one): DiskRead[] => {
    // The disk of the system has had more than one name.
    const disk = one.system ? "" : one.path, found = high.get(nodeUid + disk);
    return one.used === undefined ? [] : [{ nodeUid, disk, high: !!found, said: { path: one.path, system: !!one.system, used: one.used, left: leftOf(one) ?? null, fullAt: found?.fullAt ?? null } }];
  }));

  await db.transaction(async tx => {
    const alerts = await tx.select().from(diskAlerts).where(isNull(diskAlerts.closedAt)), at = (time: number | null) => time === null ? null : new Date(time);
    const steps = planDisks(reads, alerts.map(row => ({ ...row, since: row.since.getTime(), seenAt: row.seenAt.getTime(), openedAt: row.openedAt?.getTime() ?? null, easedAt: row.easedAt?.getTime() ?? null })), now);
    const people = steps.some(step => step.do === "keep") ? (await tx.select().from(channels)).filter(channel => getsOf(channel).includes("disk")) : [];
    for (const step of steps) {
      if (step.do === "forget") await tx.delete(diskAlerts).where(eq(diskAlerts.id, step.id));
      else if (step.do === "notice") await tx.insert(diskAlerts).values({ nodeUid: step.read.nodeUid, disk: step.read.disk, said: step.read.said, since: new Date(now), seenAt: new Date(now) }).onConflictDoNothing();
      else {
        const { id, read, since, openedAt, easedAt, closedAt } = step;
        await tx.update(diskAlerts).set({ said: read.said, seenAt: new Date(now), since: new Date(since), openedAt: at(openedAt), easedAt: at(easedAt), closedAt: at(closedAt) }).where(eq(diskAlerts.id, id));
        // Also for a channel that only now wants to hear of disks.
        const told = openedAt === null || easedAt !== null ? [] : people.filter(channel => wanted(channel, here.get(read.nodeUid)!));
        if (told.length) await tx.insert(diskDeliveries).values(told.map(channel => ({ alertId: id, channelId: channel.id }))).onConflictDoNothing();
      }
    }
    await tx.delete(diskAlerts).where(and(isNotNull(diskAlerts.closedAt), lt(diskAlerts.closedAt, new Date(now - KEEP_CLOSED))));
  });
  nextLook = now + MINUTE;
}
/** For a test, and after somebody chose something else to receive. */
export const disksSoon = () => { nextLook = 0; };

/** What one channel was told, or is to be told, of these. */
export const ofAlerts = (channelId: string, ids: string[]) => and(eq(diskDeliveries.channelId, channelId), inArray(diskDeliveries.alertId, ids));
