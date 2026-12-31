// The reports of the monitoring page: which there are, one of them, off with it by mail, and away with it.

import { Hono } from "hono";
import { note } from "../lib/activity.js";
import { env } from "../lib/env.js";
import { rateLimit } from "../lib/ratelimit.js";
import { mailReport } from "../notify/runtime.js";
import { deleteReport, makingReports, readReport, reportList, reportSettings } from "../usage/reports.js";

export const reportRoutes = new Hono();
const UUID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";

reportRoutes.get("/reports", async c => {
  const [settings, reports] = await Promise.all([reportSettings(), reportList()]);
  // Nothing is made while nothing is collected, nor before the time zone is known.
  return c.json({ ...settings, enabled: env.HEALTH_ENABLED, making: env.HEALTH_ENABLED && settings.on && !!settings.zone && makingReports(), reports });
});
reportRoutes.get(`/reports/:id{${UUID}}`, async c => {
  const report = await readReport(c.req.param("id"));
  return report ? c.json(report) : c.json({ error: "not found" }, 404);
});
// Only to a connection that is there already, never to an address that comes along.
reportRoutes.post(`/reports/:id{${UUID}}/mail`, async c => {
  const { channel } = (await c.req.json().catch(() => null) ?? {}) as { channel?: unknown };
  if (typeof channel !== "string" || !new RegExp(`^${UUID}$`).test(channel)) return c.json({ error: "missing" }, 400);
  if (!rateLimit("report-mail", { windowMs: 60_000, max: 10 })) return c.json({ error: "limited" }, 429);
  const sent = await mailReport(channel, c.req.param("id"));
  if (sent.ok) note(c, "watch.report-mail");
  return sent.ok ? c.json({ ok: true, refused: sent.refused }) : c.json({ error: sent.error }, sent.error === "missing" ? 404 : sent.error === "nothing" ? 409 : 502);
});
reportRoutes.delete(`/reports/:id{${UUID}}`, async c => {
  if (!await deleteReport(c.req.param("id"))) return c.json({ error: "not found" }, 404);
  note(c, "watch.report-delete");
  return c.json({ ok: true });
});
