// The history of one node, ready to draw.

import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db/index.js";
import { env } from "../lib/env.js";
import { diskSeries } from "../usage/disk-history.js";
import { liveValues } from "../usage/runtime.js";
import { gapsBetween, isRange, MINUTE, outside, RANGES } from "../usage/samples.js";

export const usageRoutes = new Hono();
usageRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

function zoneOf(value: string | undefined) {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

type Reading = {
  at: string; gpu: number; busy: number | null; busy_max: number | null; memory: number | null; memory_max: number | null;
  memory_total: number | null; disk: number | null; disk_total: number | null;
};
const short = (value: number | null | undefined) => value === null || value === undefined ? null : Math.round(value * 10) / 10;

usageRoutes.get("/:uid{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}}", async c => {
  const uid = c.req.param("uid"), range = c.req.query("range") ?? "24h";
  if (!isRange(range)) return c.json({ error: "invalid range" }, 400);
  const [node] = await db.execute(sql`SELECT 1 FROM inventory.nodes WHERE uid = ${uid}`);
  if (!node) return c.json({ error: "not found" }, 404);
  const { hours, step, every } = RANGES[range], to = Date.now(), from = to - hours * 60 * MINUTE;
  const start = new Date(from).toISOString();
  // The latest hour or two are not thinned out yet, so they come minute by minute.
  const thinned = new Date((Math.floor(to / (step * MINUTE)) - Math.ceil(20 / step)) * step * MINUTE).toISOString();
  const bin = every < 1440 ? sql`date_bin(make_interval(mins => ${every}::int), at, 'epoch')` : sql`date_trunc('day', at, ${zoneOf(c.req.query("tz"))}::text)`;
  const mean = (column: string) => sql`(sum(${sql.identifier(column)} * step) / nullif(sum(step) FILTER (WHERE ${sql.identifier(column)} IS NOT NULL), 0))::real`;
  const rows = [...await db.execute<Reading>(sql`
    SELECT ${bin}::text AS at, gpu, ${mean("busy")} AS busy, max(busy_max) AS busy_max, ${mean("memory")} AS memory, max(memory_max) AS memory_max,
      max(memory_total) AS memory_total, ${mean("disk")} AS disk, max(disk_total) AS disk_total
    FROM monitoring.usage WHERE node_uid = ${uid} AND at >= ${start}::timestamptz AND ${step === 1 ? sql`step = 1`
      : sql`(step = ${step} AND at < ${thinned}::timestamptz OR step = 1 AND at >= ${thinned}::timestamptz)`}
    GROUP BY 1, 2 ORDER BY min(at), 2`)];

  const at = [...new Set(rows.map(row => Date.parse(row.at)))], place = new Map(at.map((time, i) => [time, i]));
  const column = (gpu: number, key: Exclude<keyof Reading, "at" | "gpu">) => {
    const values: (number | null)[] = at.map(() => null);
    for (const row of rows) if (row.gpu === gpu) values[place.get(Date.parse(row.at))!] = short(row[key]);
    return values;
  };
  // The disk of the system is with the other values, as it was before there were more.
  const live = liveValues(to), disks = await diskSeries(uid, { from, now: to, step, every, bin, at, live: live.silences.has(uid) ? undefined : live.latest.get(uid)?.sample });
  const system = disks.find(disk => disk.system), named = (disk: { path: string; label: string | null }) => ({ path: disk.path, ...(disk.label && { label: disk.label }) });
  const series = [...new Set(rows.map(row => row.gpu))].sort((a, b) => a - b).flatMap(gpu => [
    { key: gpu ? "gpu" : "cpu", gpu, mean: column(gpu, "busy"), max: column(gpu, "busy_max") },
    { key: gpu ? "vram" : "mem", gpu, mean: column(gpu, "memory"), max: column(gpu, "memory_max"), total: column(gpu, "memory_total") },
    ...(gpu ? [] : [{ key: "disk", gpu, ...(system && { ...named(system), system: true }), mean: column(gpu, "disk"), total: column(gpu, "disk_total") },
      ...disks.filter(disk => !disk.system).map(({ mean, total, goneSince, ...disk }) => ({ key: "disk", gpu, ...named(disk), ...(goneSince && { goneSince }), mean, total }))]),
  ]).filter(({ mean }) => mean.some(value => value !== null));

  const events = (await db.execute<{ node_uid: string | null; kind: string; cause: string | null; from: string; to: string | null }>(sql`
    SELECT node_uid, kind, cause, started_at::text AS "from", ended_at::text AS "to" FROM monitoring.marks
    WHERE (node_uid = ${uid} OR kind = 'run') AND (ended_at IS NULL OR ended_at >= ${start}::timestamptz) ORDER BY started_at`))
    .map(({ kind, cause, from, to: end }) => ({ kind, ...(cause && { cause }), from: Date.parse(from), to: end ? Date.parse(end) : to }));
  const away = gapsBetween(events.filter(event => event.kind === "run"), from, to);
  const marks = [
    // Nobody knows whether it was silent while Dorack was away.
    ...events.flatMap(({ from, to, ...what }) => what.kind === "run" ? [] : (what.kind === "silent" ? outside({ from, to }, away) : [{ from, to }]).map(part => ({ ...what, ...part }))),
    ...away.map(gap => ({ kind: "away", ...gap })),
  ];
  const [oldest] = await db.execute<{ at: string | null }>(sql`SELECT min(at)::text AS at FROM (VALUES (1), (10), (60)) steps(step),
    LATERAL (SELECT at FROM monitoring.usage u WHERE u.step = steps.step AND node_uid = ${uid} ORDER BY at LIMIT 1) first`);

  // Farther apart than this, two readings have nothing between them.
  const apart = 2.5 * Math.max(every * MINUTE, env.HEALTH_INTERVAL_MS);
  return c.json({ range, from, to, since: oldest?.at ? Date.parse(oldest.at) : null, every: every * MINUTE, apart, at, series, marks });
});
