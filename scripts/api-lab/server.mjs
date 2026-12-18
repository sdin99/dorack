// Exercise the production handlers and guards without starting background jobs.
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { requireAuth, requireWrite } from "../dist/middleware/auth.js";
import { inventoryRoutes } from "../dist/routes/inventory.js";
import { nodesRoutes } from "../dist/routes/nodes.js";
import { summaryKeysRoutes } from "../dist/routes/summary-keys.js";
import { eventBus } from "../dist/events.js";

if (!process.send || process.env.LAB_DISPOSABLE !== "local-only") throw Error("Lab only");
const app = new Hono();
let events = 0;
eventBus.on("event", e => { if (e.type === "inventory.changed") events++; });
app.onError((_, c) => c.json({ error: "unavailable" }, 500));
const allowed = new Map([
  ["GET", /^\/api\/(inventory|summary-keys\/[\da-f-]{36}\/preview)$/],
  ["PATCH", /^\/api\/nodes\/vm-\d+$/],
]);
app.use("*", (c, next) => allowed.get(c.req.method)?.test(c.req.path) ? next() : c.notFound());
app.use("/api/*", requireAuth, requireWrite);
app.route("/api/inventory", inventoryRoutes);
app.route("/api/nodes", nodesRoutes);
app.route("/api/summary-keys", summaryKeysRoutes);
process.on("message", () => {
  const { user, system } = process.cpuUsage();
  process.send({ rss: process.memoryUsage.rss(), cpuUs: user + system, events });
});
serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 3001 }, () => process.send("ready"));
