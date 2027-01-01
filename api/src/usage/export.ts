// What the history shows, as files for a spreadsheet: the values themselves
// where a report is a digest of them. Written piece by piece, so that a year of
// many servers does not have to fit into memory.

import { desc, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { events, nodes } from "../db/schema.js";
import { decimal, type Lang } from "../lib/languages.js";
import { reasonText } from "../notify/message.js";
import { programName } from "../notify/programs.js";
import { textsOf } from "../notify/words/index.js";
import { diskRowsFor } from "./disk-history.js";
import { grainOf, sourceOf, type Conditions } from "./history.js";
import { stamp } from "./keep-minutes.js";
import { eventName } from "./report-text.js";
import { MINUTE } from "./samples.js";
import { findEvents, idsOf, serversWith } from "./search.js";

export const EXPORTS = ["usage", "disks", "events"] as const;
export type ExportKind = typeof EXPORTS[number];
export interface Asked { from: number; to: number; conditions: Conditions; zone: string; lang: Lang }

type Cell = string | number | null | undefined;
/** Names come from servers. A spreadsheet must not take one of them for a formula. */
const cell = (lang: Lang) => (value: Cell) => {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return decimal(lang, String(Math.round(value * 10) / 10));
  const text = /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
  return /[",;\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
/** Excel in German has a comma before the decimals, and so takes only a semicolon between two columns. */
const lines = (lang: Lang) => (cells: Cell[]) => cells.map(cell(lang)).join(lang === "de" ? ";" : ",") + "\r\n";
const clock = (zone: string) => {
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  return (at: number) => format.format(at);
};
const parts = (span: Pick<Asked, "from" | "to">) => {
  const now = Date.now(), grain = grainOf(span.from, span.to, now, Infinity), source = sourceOf(grain);
  // The latest hour or two are not thinned out yet, so they come minute by minute.
  const thinned = stamp((Math.floor(now / (source * MINUTE)) - Math.ceil(20 / source)) * source * MINUTE);
  return { now, source, seconds: sql.raw(String(grain * 60)), rows: source === 1 ? sql`step = 1` : sql`(step = ${source} AND at < ${thinned} OR step = 1 AND at >= ${thinned})`, during: sql`at >= ${stamp(span.from)} AND at < ${stamp(span.to)}` };
};
const average = (column: string) => { const name = sql.raw(column); return sql`sum(${name} * step) / nullif(sum(step) FILTER (WHERE ${name} IS NOT NULL), 0)`; };

async function chosen({ from, to, conditions }: Asked) {
  const all = await db.select({ uid: nodes.uid, name: nodes.name }).from(nodes).orderBy(nodes.name, nodes.uid);
  if (!Object.keys(conditions).length) return all;
  // As on the page: asked for by name, or because something that fits happened there.
  const words = (conditions.text ?? []).map(word => word.toLowerCase()), some = await serversWith(conditions) ?? new Set((await findEvents(from, to, conditions, 1)).servers);
  return all.filter(one => some.has(one.uid) || words.some(word => one.name.toLowerCase().includes(word)));
}

async function* usageLines(asked: Asked) {
  const t = textsOf(asked.lang).csv, line = lines(asked.lang), at = clock(asked.zone), { seconds, rows, during } = parts(asked);
  const [{ gpus }] = await db.execute<{ gpus: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM monitoring.usage WHERE gpu > 0 AND ${during}) AS gpus`);
  yield line([t.time(asked.zone), t.server, t.average("CPU") + " (%)", t.highest("CPU") + " (%)", t.average(t.memory) + " (%)", t.highest(t.memory) + " (%)", t.size(t.memory) + " (GB)",
    ...[t.received, t.sent, t.read, t.written].map(name => name + " (B/s)"), ...(gpus ? [t.average("GPU") + " (%)", t.average("VRAM") + " (%)"] : [])]);
  for (const { uid, name } of await chosen(asked)) {
    const own = await db.execute<Record<"at" | "cpu" | "cpu_max" | "mem" | "mem_max" | "total" | "rx" | "tx" | "rd" | "wr" | "gpu" | "vram", number | null>>(sql`
      WITH mine AS (SELECT *, floor(extract(epoch FROM at) / ${seconds})::bigint AS slot FROM monitoring.usage WHERE node_uid = ${uid} AND ${during} AND ${rows}),
      machine AS (SELECT slot, ${average("busy")} AS cpu, max(busy_max) AS cpu_max, ${average("memory")} AS mem, max(memory_max) AS mem_max, max(memory_total) AS total, ${average("net_in")} AS rx, ${average("net_out")} AS tx, ${average("disk_read")} AS rd, ${average("disk_write")} AS wr FROM mine WHERE gpu = 0 GROUP BY slot),
      card AS (SELECT slot, ${average("busy")} AS gpu, ${average("memory")} AS vram FROM mine WHERE gpu > 0 GROUP BY slot)
      SELECT (slot * ${seconds})::float8 AS at, cpu, cpu_max, mem, mem_max, total, rx, tx, rd, wr, gpu, vram FROM machine LEFT JOIN card USING (slot) ORDER BY slot`);
    let text = "";
    for (const row of own) text += line([at(row.at! * 1000), name, row.cpu, row.cpu_max ?? row.cpu, row.mem, row.mem_max ?? row.mem, row.total, ...[row.rx, row.tx, row.rd, row.wr].map(value => value === null ? null : Math.round(value)), ...(gpus ? [row.gpu, row.vram] : [])]);
    if (text) yield text;
  }
}

async function* diskLines(asked: Asked) {
  const t = textsOf(asked.lang).csv, line = lines(asked.lang), at = clock(asked.zone), { now, source, seconds, rows, during } = parts(asked);
  const extra = diskRowsFor(source, now);
  yield line([t.time(asked.zone), t.server, t.disk, t.used + " (%)", t.size(t.disk) + " (GB)"]);
  for (const { uid, name } of await chosen(asked)) {
    const own = await db.execute<{ path: string | null; at: number; used: number; total: number | null }>(sql`SELECT path, (slot * ${seconds})::float8 AS at, used, total FROM (
      SELECT NULL::text AS path, true AS system, floor(extract(epoch FROM at) / ${seconds})::bigint AS slot, ${average("disk")} AS used, max(disk_total) AS total FROM monitoring.usage WHERE node_uid = ${uid} AND gpu = 0 AND disk IS NOT NULL AND ${during} AND ${rows} GROUP BY slot
      UNION ALL SELECT d.path, false, floor(extract(epoch FROM at) / ${seconds})::bigint AS slot, ${average("used")}, max(total) FROM monitoring.disks d JOIN monitoring.disk_usage u ON u.disk_id = d.id WHERE d.node_uid = ${uid} AND NOT d.system AND ${during} AND ${extra} GROUP BY d.path, slot) one ORDER BY system DESC, path, slot`);
    const [first] = await db.execute<{ path: string }>(sql`SELECT path FROM monitoring.disks WHERE node_uid = ${uid} AND system`);
    let text = "";
    for (const row of own) text += line([at(row.at * 1000), name, row.path ?? first?.path ?? t.system, row.used, row.total]);
    if (text) yield text;
  }
}

const BATCH = 500;
async function* eventLines(asked: Asked) {
  const { report, csv: t } = textsOf(asked.lang), { lang } = asked, line = lines(lang), at = clock(asked.zone), names = new Map((await db.select({ uid: nodes.uid, name: nodes.name }).from(nodes)).map(one => [one.uid, one.name]));
  yield line([t.start(asked.zone), t.end, t.minutes, t.node, t.event, t.reason, t.restarted, report.also, report.cause, t.sureness, t.marked]);
  const ids = await idsOf(asked.from, asked.to, asked.conditions);
  for (let i = 0; i < ids.length; i += BATCH) {
    const found = await db.select().from(events).where(sql`${events.id} = ANY(ARRAY[${sql.join(ids.slice(i, i + BATCH).map(id => sql`${id}`), sql`, `)}]::uuid[])`).orderBy(desc(events.startedAt), events.id);
    yield found.map(({ nodeUid, checkKey, kind, startedAt, endedAt, facts, causes, label }) => {
      const cause = causes?.[0], own = names.get(nodeUid) ?? facts.name, program = checkKey && checkKey !== "infra" ? facts.program ?? programName(checkKey) : undefined;
      return line([at(startedAt.getTime()), endedAt && at(endedAt.getTime()), kind === "boot" || !endedAt ? null : (endedAt.getTime() - startedAt.getTime()) / MINUTE, own, eventName({ kind, program }, lang),
        kind === "failed" ? reasonText(facts.reason ?? null, lang) : null, facts.boot ? at(facts.boot) : null, [...new Set((facts.others ?? []).map(other => [other.name, other.program].filter(Boolean).join(" ")))].join(", "),
        cause && (cause.node ? `${cause.node.name} ${report.what[cause.node.kind]}` : report.causes[cause.key]), cause && (cause.sure ? report.sure : report.likely), label && report[label]]);
    }).join("");
  }
}

const KINDS = { usage: usageLines, disks: diskLines, events: eventLines };
/** With a mark in front, without which Excel takes the letters of most languages for others. */
export function exported(kind: ExportKind, asked: Asked) {
  const rows = KINDS[kind](asked), encoder = new TextEncoder();
  let begun = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await rows.next();
      if (done) return controller.close();
      controller.enqueue(encoder.encode((begun ? "" : "\ufeff") + value));
      begun = true;
    },
    async cancel() { await rows.return(undefined); },
  });
}
export const exportName = (kind: ExportKind, { from, to, zone }: Asked) => {
  const day = (at: number) => clock(zone)(at).slice(0, 10), [first, last] = [day(from), day(to - 1)];
  return `dorack-${kind}-${first}${last === first ? "" : "_" + last}.csv`;
};
