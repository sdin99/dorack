// The monitoring page, looking back: values and marks of any stretch of time,
// and the events in it.

import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { db } from "../db/index.js";
import { langOf } from "../lib/languages.js";
import { zoneOf } from "../lib/time-zone.js";
import { events, nodes } from "../db/schema.js";
import { note } from "../lib/activity.js";
import { LABELS } from "../usage/events.js";
import { exported, exportName, EXPORTS } from "../usage/export.js";
import { ABOUT, GRAINS, type Conditions } from "../usage/history.js";
import { MINUTE } from "../usage/samples.js";
import { choicesFor, daysWith, eventDetail, findEvents, isMetric, lanesOf, marksOf } from "../usage/search.js";

export const historyRoutes = new Hono();
const UUID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", uuid = new RegExp(`^${UUID}$`);
// No date is further away than this, and no search needs more.
const FAR = 100 * 366 * 86_400_000, TERMS = 30, LETTERS = 200, STEPS = 800;

function rangeOf(c: Context) {
  const from = Number(c.req.query("from")), to = Number(c.req.query("to"));
  return Number.isInteger(from) && Number.isInteger(to) && from > 0 && to > from && to - from <= FAR && to < Date.now() + FAR ? { from, to } : null;
}
function conditionsOf(c: Context): Conditions | null {
  const conditions: Conditions = {};
  for (const about of [...ABOUT, "means"] as const) {
    const values = c.req.queries(about)?.map(value => value.trim()).filter(Boolean);
    if (!values?.length) continue;
    if (values.length > TERMS || values.some(value => value.length > LETTERS) || about === "server" && !values.every(value => uuid.test(value))) return null;
    conditions[about] = values;
  }
  if (!conditions.text) delete conditions.means;
  return conditions;
}
const refused = (c: Context) => c.json({ error: "invalid search" }, 400);

historyRoutes.get("/history", async c => {
  const range = rangeOf(c), metric = c.req.query("metric") ?? "cpu", every = GRAINS.find(one => String(one) === c.req.query("every"));
  if (!range || !every || !isMetric(metric) || (range.to - range.from) / MINUTE / every > STEPS) return refused(c);
  const { from, to } = range, [servers, marks] = await Promise.all([lanesOf(from, to, every, metric), marksOf(from, to)]);
  return c.json({ from, to, every, servers, marks });
});

// The same time and the same conditions, as a file.
historyRoutes.get("/export/:kind", c => {
  const range = rangeOf(c), conditions = conditionsOf(c), kind = EXPORTS.find(one => one + ".csv" === c.req.param("kind"));
  if (!kind) return c.json({ error: "not found" }, 404);
  if (!range || !conditions) return refused(c);
  const asked = { ...range, conditions, zone: zoneOf(c.req.query("tz")) ?? "UTC", lang: langOf(c.req.query("lang")) };
  return c.body(exported(kind, asked), 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${exportName(kind, asked)}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
});

historyRoutes.get("/events/find", async c => {
  const range = rangeOf(c), conditions = conditionsOf(c), limit = Number(c.req.query("limit") ?? 20);
  if (!range || !conditions || !Number.isInteger(limit) || limit < 1 || limit > 1000) return refused(c);
  return c.json(await findEvents(range.from, range.to, conditions, limit));
});
historyRoutes.get("/events/choices", async c => {
  const range = rangeOf(c), conditions = conditionsOf(c), typed = (c.req.query("typed") ?? "").trim(), means = c.req.queries("typedMeans") ?? [];
  if (!range || !conditions || typed.length > LETTERS || means.length > TERMS || means.some(one => one.length > LETTERS)) return refused(c);
  return c.json(await choicesFor(range.from, range.to, conditions, typed, means));
});
historyRoutes.get("/events/days", async c => {
  const range = rangeOf(c), conditions = conditionsOf(c);
  if (!range || !conditions) return refused(c);
  return c.json(await daysWith(range.from, range.to, conditions, zoneOf(c.req.query("tz")) ?? "UTC"));
});

historyRoutes.get(`/events/:id{${UUID}}`, async c => {
  const event = await eventDetail(c.req.param("id"));
  return event ? c.json(event) : c.json({ error: "not found" }, 404);
});
// The one thing about an event that only a person knows.
historyRoutes.patch(`/events/:id{${UUID}}`, async c => {
  const body = await c.req.json().catch(() => null) as { label?: unknown } | null, label = LABELS.find(one => one === body?.label) ?? null;
  if (!body || body.label !== null && !label) return c.json({ error: "invalid label" }, 400);
  const [row] = await db.update(events).set({ label }).where(eq(events.id, c.req.param("id"))).returning({ id: events.id, label: events.label });
  if (!row) return c.json({ error: "not found" }, 404);
  const [node] = await db.select({ name: nodes.name }).from(events).innerJoin(nodes, eq(nodes.uid, events.nodeUid)).where(eq(events.id, row.id));
  note(c, "watch.event", node?.name);
  return c.json(row);
});
