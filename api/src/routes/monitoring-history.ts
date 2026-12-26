// The monitoring page, looking back: values and marks of any stretch of time,
// and the events in it.

import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { db } from "../db/index.js";
import { events } from "../db/schema.js";
import { LABELS } from "../usage/events.js";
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
function zoneOf(value: string | undefined) {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}
const refused = (c: Context) => c.json({ error: "invalid search" }, 400);

historyRoutes.get("/history", async c => {
  const range = rangeOf(c), metric = c.req.query("metric") ?? "cpu", every = GRAINS.find(one => String(one) === c.req.query("every"));
  if (!range || !every || !isMetric(metric) || (range.to - range.from) / MINUTE / every > STEPS) return refused(c);
  const { from, to } = range, [servers, marks] = await Promise.all([lanesOf(from, to, every, metric), marksOf(from, to)]);
  return c.json({ from, to, every, servers, marks });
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
  return c.json(await daysWith(range.from, range.to, conditions, zoneOf(c.req.query("tz"))));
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
  return row ? c.json(row) : c.json({ error: "not found" }, 404);
});
