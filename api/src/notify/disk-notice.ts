// What a message about the disks of a server says. Pure.

import { sizeOf } from "../usage/report-text.js";
import type { DiskSaid } from "./disk-plan.js";
import { linkTo, type Channel, type Named, type Notice } from "./message.js";
import { textsOf } from "./words/index.js";

export interface DiskNews {
  /** The same for the warning and for the room there is again. */
  id: string;
  /** Of the first of these disks alone. */
  own: string;
  node: Named & { id: string };
  since: number;
  /** When there was room again. */
  easedAt: number | null;
  disks: DiskSaid[];
}

/** `zone` decides which day it is, for a disk that is expected to be full. */
export function diskNotice(channel: Pick<Channel, "lang" | "baseUrl">, { id, own, node, since, easedAt, disks }: DiskNews, zone: string, now = Date.now()): Notice {
  const { lang } = channel, t = textsOf(lang).disks, year = (at: number) => new Date(at).getUTCFullYear();
  const day = (at: number) => new Intl.DateTimeFormat(lang, { timeZone: zone, month: "long", day: "numeric", ...(year(at) !== year(now) && { year: "numeric" }) }).format(at);
  const title = easedAt === null ? t.low(node.name) : t.room(node.name);
  const rows = [...disks].sort((a, b) => b.used - a.used).map(({ path, system, used, left, fullAt }) => ({
    name: system || !path ? t.system : path, text: [t.used(Math.round(used) + "%"), left !== null && t.left(sizeOf(left, lang))].filter(Boolean).join(" · "),
    ...(easedAt === null && fullAt !== null && { more: t.full(day(fullAt)) }) }));
  return { tone: easedAt === null ? "warn" : "ok", title, at: easedAt ?? since, line: "", brief: "", rows, lists: [], runbooks: [], id, own,
    url: linkTo(channel.baseUrl, "/monitoring?server=" + encodeURIComponent(node.id)),
    facts: { node: { id: node.id, name: node.name, tags: node.tags, program: null }, reason: null, since, recoveredAt: easedAt, others: [], remaining: [],
      disks: disks.map(({ path, system, used, left, fullAt }) => ({ path: path || null, system, usedPercent: tenth(used), freeGb: left === null ? null : tenth(left), fullAt })) } };
}
const tenth = (value: number) => Math.round(value * 10) / 10;
