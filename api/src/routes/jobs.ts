// The jobs of a server, for a signed-in person. Their signals come in through agent.ts.

import { Hono } from "hono";
import { GRACE } from "../jobs/limits.js";
import { dueAfter, faultOf, readSchedule } from "../jobs/schedule.js";
import { addJob, changeJob, JOBS, JOBS_PER_NODE, removeJob, renewKey, type JobInput } from "../jobs/store.js";
import { viewJobs, viewRuns } from "../jobs/views.js";
import { env } from "../lib/env.js";
import { zoneOf } from "../lib/time-zone.js";

export const jobsRoutes = new Hono();
jobsRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
const id = "{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}}";
const asObject = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

/** The words for what is wrong, or what it says. A time that is never due, or too often, is found here. */
function inputOf(body: Record<string, unknown>, all = true): Partial<JobInput> | string {
  const input: Partial<JobInput> = {};
  if (all || body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) return "name";
    input.name = name;
  }
  if (all || ["schedule", "zone", "grace"].some(key => body[key] !== undefined)) {
    const schedule = readSchedule(body.schedule), zone = zoneOf(body.zone), grace = body.grace as number;
    if (!schedule) return "schedule";
    if (!zone) return "zone";
    if (!Number.isInteger(grace) || grace < GRACE.least || grace > GRACE.most) return "grace";
    const fault = faultOf(schedule, grace);
    if (fault) return fault;
    Object.assign(input, { schedule, zone, grace });
  }
  return input;
}

jobsRoutes.get("/", async c => c.json({ enabled: env.HEALTH_ENABLED, limits: { node: JOBS_PER_NODE, all: JOBS }, jobs: await viewJobs() }));

/** When it would be due, for somebody who is still filling in the form. */
jobsRoutes.post("/check", async c => {
  const body = asObject(await c.req.json().catch(() => null)), schedule = readSchedule(body.schedule), zone = zoneOf(body.zone);
  if (!schedule || !zone) return c.json({ error: schedule ? "zone" : "schedule", next: [] });
  const next: number[] = [];
  for (let at: number | null = Date.now(); next.length < 3 && at !== null;) if ((at = dueAfter(schedule, zone, at)) !== null) next.push(at);
  return c.json({ error: faultOf(schedule, Number.isInteger(body.grace) ? body.grace as number : GRACE.least), next });
});

jobsRoutes.post("/", async c => {
  const body = asObject(await c.req.json().catch(() => null)), input = inputOf(body);
  if (typeof input === "string") return c.json({ error: input }, 400);
  const made = await addJob(String(body.nodeId ?? ""), input as JobInput);
  return "error" in made ? c.json(made, made.error === "node" ? 404 : 409) : c.json(made, 201);
});

jobsRoutes.get(`/:id${id}/runs`, async c => c.json({ runs: await viewRuns(c.req.param("id")) }));

jobsRoutes.patch(`/:id${id}`, async c => {
  const body = asObject(await c.req.json().catch(() => null)), input = inputOf(body, false);
  if (typeof input === "string") return c.json({ error: input }, 400);
  if (body.paused !== undefined && typeof body.paused !== "boolean") return c.json({ error: "paused" }, 400);
  const change = { ...input, ...(body.paused !== undefined && { paused: body.paused as boolean }) };
  if (!Object.keys(change).length) return c.json({ error: "nothing to change" }, 400);
  return await changeJob(c.req.param("id"), change) ? c.json({ ok: true }) : c.json({ error: "missing" }, 404);
});

jobsRoutes.post(`/:id${id}/key`, async c => {
  const key = await renewKey(c.req.param("id"));
  return key ? c.json({ key }) : c.json({ error: "missing" }, 404);
});

jobsRoutes.delete(`/:id${id}`, async c => await removeJob(c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "missing" }, 404));
