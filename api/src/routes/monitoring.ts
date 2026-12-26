// What the monitoring page shows: every server now, the last hour, what is
// worth a look, and what happened lately.

import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { agentOf } from "../agents/store.js";
import { db } from "../db/index.js";
import { monitoringSettings } from "../db/schema.js";
import { env } from "../lib/env.js";
import { KEEP_CHOICES } from "../usage/events.js";
import { DISK_HIGH, fullAt, MEMORY_HIGH, MEMORY_MINUTES } from "../usage/high.js";
import { keepDays } from "../usage/record-events.js";
import { liveValues, tidySoon } from "../usage/runtime.js";
import { MINUTE } from "../usage/samples.js";
import { latestEvents } from "../usage/search.js";
import { historyRoutes } from "./monitoring-history.js";

export const monitoringRoutes = new Hono();
monitoringRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

const short = (value?: number | null) => value === undefined || value === null ? null : Math.round(value * 10) / 10;
const whole = (value?: number | null) => value === undefined || value === null ? null : Math.round(value);
const HOUR = 60;

monitoringRoutes.get("/now", c => {
  const at = Date.now(), { latest, silences } = liveValues(at), servers: Record<string, unknown> = {};
  for (const uid of new Set([...latest.keys(), ...silences.keys()])) {
    const said = latest.get(uid), silence = silences.get(uid);
    if (silence) servers[uid] = { silent: { since: silence.since, cause: silence.cause ?? null } };
    else if (said) {
      const { sample: s } = said;
      servers[uid] = { at: said.at, cpu: short(s.busy), mem: short(s.memory), memTotal: short(s.memoryTotal), disk: short(s.disk), diskTotal: short(s.diskTotal),
        netIn: whole(s.netIn), netOut: whole(s.netOut), ...(s.gpus?.length && { gpus: s.gpus.map(g => ({ busy: short(g.busy), mem: short(g.memory), memTotal: short(g.memoryTotal) })) }) };
    }
  }
  return c.json({ at, enabled: env.HEALTH_ENABLED, servers });
});

type Minute = { uid: string; at: string; gpu: number; busy: number | null; memory: number | null; disk: number | null; net_in: number | null; net_out: number | null };
// An hour of minutes, one place for each. The last one is the last that is over.
function hourOf(rows: Iterable<Minute>, from: number) {
  const lines = new Map<string, (number | null)[]>(), servers: Record<string, Record<string, (number | null)[]>> = {};
  for (const row of rows) {
    const i = Math.round((Date.parse(row.at) - from) / MINUTE), gpu = row.gpu > 1 ? String(row.gpu) : "";
    const values = row.gpu ? { ["gpu" + gpu]: short(row.busy), ["vram" + gpu]: short(row.memory) }
      : { cpu: short(row.busy), mem: short(row.memory), disk: short(row.disk), netIn: whole(row.net_in), netOut: whole(row.net_out) };
    for (const [key, value] of Object.entries(values)) {
      if (value === null || i < 0 || i >= HOUR) continue;
      const id = row.uid + key;
      if (!lines.has(id)) lines.set(id, (servers[row.uid] ??= {})[key] = Array(HOUR).fill(null));
      lines.get(id)![i] = value;
    }
  }
  return servers;
}
const lastHour = () => Math.floor(Date.now() / MINUTE) * MINUTE - HOUR * MINUTE;
const minutes = (from: number, uid?: string) => db.execute<Minute>(sql`SELECT node_uid AS uid, at::text AS at, gpu, busy, memory, disk, net_in, net_out
  FROM monitoring.usage WHERE step = 1 AND at >= ${new Date(from).toISOString()}::timestamptz ${uid ? sql`AND node_uid = ${uid}` : sql``}`);

monitoringRoutes.get("/hour", async c => {
  const from = lastHour();
  const [rows, high] = await Promise.all([c.req.query("lines") === "1" ? minutes(from) : [], highValues()]);
  return c.json({ from, every: MINUTE, servers: hourOf(rows, from), high });
});

async function highValues() {
  const now = Date.now(), live = liveValues(now), here = (uid: string) => !live.silences.has(uid);
  const memory = await db.execute<{ uid: string; value: number; since: string | null }>(sql`
    WITH high AS (SELECT node_uid, (array_agg(memory ORDER BY at DESC))[1] AS value FROM monitoring.usage
      WHERE step = 1 AND gpu = 0 AND memory IS NOT NULL AND at >= now() - make_interval(mins => ${MEMORY_MINUTES + 2}::int)
      GROUP BY node_uid HAVING min(memory) >= ${MEMORY_HIGH} AND count(*) >= ${MEMORY_MINUTES})
    SELECT node_uid AS uid, value, (SELECT max(at)::text FROM monitoring.usage u WHERE u.step = 1 AND u.gpu = 0 AND u.node_uid = high.node_uid AND u.memory < ${MEMORY_HIGH}) AS since FROM high`);
  // The hour that is not over yet has no row, so look at the minutes as well.
  const disks = await db.execute<{ uid: string; value: number }>(sql`SELECT DISTINCT ON (node_uid) node_uid AS uid, disk AS value FROM monitoring.usage
    WHERE step = 1 AND gpu = 0 AND disk IS NOT NULL AND at >= now() - interval '10 minutes' ORDER BY node_uid, at DESC`);
  const full = disks.filter(({ uid, value }) => value >= DISK_HIGH && here(uid)), days = new Map<string, { at: number; value: number }[]>();
  if (full.length) {
    const uids = sql.join(full.map(row => sql`${row.uid}::uuid`), sql`, `);
    for (const row of await db.execute<{ uid: string; at: string; value: number }>(sql`SELECT node_uid AS uid, at::text AS at, disk AS value FROM monitoring.usage
      WHERE step = 60 AND gpu = 0 AND disk IS NOT NULL AND node_uid IN (${uids}) AND at >= now() - interval '30 days' ORDER BY at`)) {
      days.set(row.uid, [...(days.get(row.uid) ?? []), { at: Date.parse(row.at), value: row.value }]);
    }
  }
  return [
    ...memory.filter(row => here(row.uid)).map(({ uid, value, since }) => ({ uid, what: "mem", value: short(value), since: since ? Date.parse(since) + MINUTE : null })),
    ...full.map(({ uid, value }) => {
      const points = days.get(uid) ?? [], before = points.findLastIndex(point => point.value < DISK_HIGH);
      return { uid, what: "disk", value: short(value), since: before < 0 ? null : points[before + 1]?.at ?? points[before].at + HOUR * MINUTE, fullAt: fullAt(points, now) };
    }),
  ];
}

monitoringRoutes.get("/servers/:uid{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}}", async c => {
  const uid = c.req.param("uid"), from = lastHour(), { processes, update } = agentOf(uid)?.report ?? {};
  const rows = await minutes(from, uid);
  // Only an agent from 0.4.0 on knows what runs, and only where somebody allowed it.
  return c.json({ from, every: MINUTE, lines: hourOf(rows, from)[uid] ?? {}, processes: processes?.top ?? null, allowed: processes?.state ?? (update ? "off" : null) });
});

monitoringRoutes.get("/events", async c => {
  const limit = Number(c.req.query("limit") ?? 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return c.json({ error: "invalid limit" }, 400);
  return c.json({ events: await latestEvents(limit) });
});
monitoringRoutes.route("/", historyRoutes);

async function settings() {
  const [size] = await db.execute<{ bytes: string; oldest: string | null; servers: number }>(sql`SELECT
    (SELECT sum(pg_total_relation_size(('monitoring.' || name)::regclass)) FROM unnest(ARRAY['usage', 'processes', 'marks', 'events']) name)::text AS bytes,
    (SELECT least((SELECT min(at) FROM monitoring.usage), (SELECT min(started_at) FROM monitoring.events)))::text AS oldest,
    (SELECT count(DISTINCT node_uid) FROM monitoring.usage WHERE step = 1 AND at >= now() - interval '1 hour')::int AS servers`);
  return { keepDays: await keepDays(), choices: KEEP_CHOICES, bytes: Number(size.bytes), oldest: size.oldest ? Date.parse(size.oldest) : null, servers: size.servers };
}
monitoringRoutes.get("/settings", async c => c.json(await settings()));
monitoringRoutes.patch("/settings", async c => {
  const body = await c.req.json().catch(() => null) as { keepDays?: unknown } | null, days = KEEP_CHOICES.find(choice => choice === body?.keepDays);
  if (days === undefined) return c.json({ error: "invalid keepDays" }, 400);
  await db.insert(monitoringSettings).values({ id: 1, keepDays: days }).onConflictDoUpdate({ target: monitoringSettings.id, set: { keepDays: days } });
  tidySoon();
  return c.json(await settings());
});
