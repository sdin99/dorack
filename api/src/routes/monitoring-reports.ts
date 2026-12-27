// The reports of the monitoring page: which there are, one of them, and away with it.

import { Hono } from "hono";
import { env } from "../lib/env.js";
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
reportRoutes.delete(`/reports/:id{${UUID}}`, async c => await deleteReport(c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "not found" }, 404));
