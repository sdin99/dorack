// The jobs of a server, for a signed-in person. Their signals come in through agent.ts.

import { Hono } from "hono";
import { GRACE } from "../jobs/limits.js";
import { dueAfter, faultOf, readSchedule } from "../jobs/schedule.js";
import { addJob, changeJob, jobName, JOBS, JOBS_PER_NODE, removeJob, renewKey, type JobInput } from "../jobs/store.js";
import { viewJobs, viewRuns } from "../jobs/views.js";
import { note } from "../lib/activity.js";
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
  if ("error" in made) return c.json(made, made.error === "node" ? 404 : 409);
  note(c, "watch.job-add", (input as JobInput).name);
  return c.json(made, 201);
});

jobsRoutes.get(`/:id${id}/runs`, async c => c.json({ runs: await viewRuns(c.req.param("id")) }));

jobsRoutes.patch(`/:id${id}`, async c => {
  const body = asObject(await c.req.json().catch(() => null)), input = inputOf(body, false);
  if (typeof input === "string") return c.json({ error: input }, 400);
  if (body.paused !== undefined && typeof body.paused !== "boolean") return c.json({ error: "paused" }, 400);
  const change = { ...input, ...(body.paused !== undefined && { paused: body.paused as boolean }) };
  if (!Object.keys(change).length) return c.json({ error: "nothing to change" }, 400);
  const was = body.was === undefined ? undefined : inputOf(asObject(body.was));
  if (typeof was === "string") return c.json({ error: "was" }, 400);
  const id = c.req.param("id"), name = await jobName(id), done = await changeJob(id, change, was);
  if (done !== "done") return c.json({ error: done }, done === "missing" ? 404 : 409);
  note(c, body.paused === undefined ? "watch.job-edit" : body.paused ? "watch.job-pause" : "watch.job-resume", name);
  return c.json({ ok: true });
});

jobsRoutes.post(`/:id${id}/key`, async c => {
  const id = c.req.param("id"), key = await renewKey(id);
  if (!key) return c.json({ error: "missing" }, 404);
  note(c, "watch.job-key", await jobName(id));
  return c.json({ key });
});

jobsRoutes.delete(`/:id${id}`, async c => {
  const id = c.req.param("id"), name = await jobName(id);
  if (!await removeJob(id)) return c.json({ error: "missing" }, 404);
  note(c, "watch.job-delete", name);
  return c.json({ ok: true });
});
