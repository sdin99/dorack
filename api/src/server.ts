import { readFile } from "node:fs/promises";
import path from "node:path";
import { Hono, type MiddlewareHandler } from "hono";
import { getRequestListener, serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { logger } from "hono/logger";
import { cors } from "hono/cors";
import { env } from "./lib/env.js";
import { ensureAdminUser } from "./lib/bootstrap.js";
import { pagePolicy } from "./lib/page-policy.js";
import { noteForBackup } from "./lib/update-backup.js";
import { runMigrations } from "./db/migrate.js";
import { startCollector, stopCollector } from "./health/collector.js";
import { startAgentMonitor, stopAgentMonitor } from "./agents/monitor.js";
import { startJobs, stopJobs } from "./jobs/runtime.js";
import { startPulse, stopPulse } from "./notify/pulse.js";
import { startNotifier, stopNotifier } from "./notify/runtime.js";
import { startVersionCheck, stopVersionCheck } from "./notify/version.js";
import { pruneAgents } from "./agents/store.js";
import { makeReports } from "./usage/reports.js";
import { pruneProcesses } from "./usage/processes.js";
import { startUsage, stopUsage } from "./usage/runtime.js";
import { initialScan, startWatcher, stopWatcher } from "./runbooks/sync.js";
import { requireAuth } from "./middleware/auth.js";
import { requireRole } from "./lib/access.js";
import { keepActivity, pruneActivity } from "./lib/activity.js";
import { summaryApi } from "./middleware/summary-api.js";
import { startSummaryTls, stopSummaryTls } from "./lib/summary-transport.js";
import { pruneSummaryReads } from "./lib/summary-reads.js";
import { pruneMcpHistory } from "./lib/mcp-reads.js";
import { authRoutes } from "./routes/auth.js";
import { nodesRoutes } from "./routes/nodes.js";
import { agentRoutes } from "./routes/agent.js";
import { agentsRoutes } from "./routes/agents.js";
import { topologyRoutes } from "./routes/topology.js";
import { edgesRoutes } from "./routes/edges.js";
import { runbooksRoutes } from "./routes/runbooks.js";
import { alertsRoutes } from "./routes/alerts.js";
import { monitoringRoutes } from "./routes/monitoring.js";
import { usageRoutes } from "./routes/usage.js";
import { jobsRoutes } from "./routes/jobs.js";
import { notificationsRoutes } from "./routes/notifications.js";
import { inventoryRoutes } from "./routes/inventory.js";
import { eventsRoutes } from "./routes/events.js";
import { gitRoutes } from "./routes/git.js";
import { usersRoutes } from "./routes/users.js";
import { summaryKeysRoutes } from "./routes/summary-keys.js";
import { aiConnections } from "./routes/ai-connections.js";
import { bootstrapClone, startGitBackground, stopGitBackground } from "./git/runtime.js";

const app = new Hono();

// Baseline security headers on every response. HSTS is for the reverse proxy,
// which is where HTTPS ends.
const policy = pagePolicy(env.STATIC_DIR ? await readFile(path.join(env.STATIC_DIR, "index.html"), "utf8").catch(() => "") : "");
const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "no-referrer");
  if (!c.res.headers.has("Content-Security-Policy")) c.header("Content-Security-Policy", policy);
};
app.use("*", securityHeaders);
app.use("*", summaryApi);
// The private MCP paths must never reach the SPA fallback or access log.
app.use("/internal/mcp/*", async c => c.body(null, 404, { "Cache-Control": "no-store" }));
const requestLog = logger();
// Hono's default formatter includes the raw query string. Every agent reports
// every few seconds, which would bury the rest. The address of a job is a secret.
app.use("*", (c, next) => c.req.url.includes("?") || c.req.path === "/api/agent/report" || c.req.path.startsWith("/api/agent/job/") ? next() : requestLog(c, next));

// Same-origin in practice (Vite proxy / Traefik). credentials:true so the
// session cookie is allowed. Reflective CORS + credentials is a CSRF
// surface if the deployment ever ends up reachable from arbitrary origins,
// so we only accept:
//   1. requests without an Origin header (same-origin / curl / server-to-server)
//   2. origins explicitly listed in DORACK_ALLOWED_ORIGINS (comma-separated)
// Default = (1) only, which is what a same-origin reverse-proxy setup
// produces. Self-hosters serving on multiple origins set the env.
const allowedOrigins = (process.env.DORACK_ALLOWED_ORIGINS ?? "")
  .split(",").map((s) => s.trim()).filter(Boolean);
app.use("/api/*", cors({
  credentials: true,
  origin: (o) => {
    if (!o) return o; // no Origin header → same-origin / server-to-server
    return allowedOrigins.includes(o) ? o : null;
  },
}));

// ── public routes ──
app.get("/api/health", (c) => c.json({ status: "ok" }));
app.route("/api/auth", authRoutes); // login/logout public; /me self-guards
app.route("/api/agent", agentRoutes); // hosts and their jobs, by one-time code, signature or an address of their own

// ── auth gate ── ORDER MATTERS: everything mounted below requires a valid
// session. New data routes MUST be added after this line, and get a role in
// lib/access.ts. Without one they are for admins only.
app.use("/api/*", requireAuth, requireRole, keepActivity);
// Never let the SPA fallback serve an HTML success for retired API paths.
app.all("/api/keys", c => c.notFound());
app.all("/api/keys/*", c => c.notFound());

app.route("/api/nodes", nodesRoutes);
app.route("/api/agents", agentsRoutes);
app.route("/api/edges", edgesRoutes);
app.route("/api/topology", topologyRoutes);
app.route("/api/runbooks", runbooksRoutes);
app.route("/api/alerts", alertsRoutes);
app.route("/api/usage", usageRoutes);
app.route("/api/jobs", jobsRoutes);
app.route("/api/monitoring", monitoringRoutes);
app.route("/api/notifications", notificationsRoutes);
app.route("/api/inventory", inventoryRoutes);
app.route("/api/events", eventsRoutes);
app.route("/api/git", gitRoutes);
app.route("/api/summary-keys", summaryKeysRoutes);
app.route("/api/ai", aiConnections);
app.route("/api/users", usersRoutes);

// ── static web bundle ── ORDER MATTERS: mounted AFTER every /api route so an
// unmatched /api/* path still 404s as JSON instead of being answered with
// index.html. Only active when DORACK_STATIC_DIR is set (the packaged image);
// in dev Vite owns the frontend and this whole block is skipped.
//
// Two layers: hashed build assets are served straight from disk, and every
// other GET falls back to index.html so client-side routes (/runbooks/:id,
// /settings/:category) survive a page reload or a deep link.
if (env.STATIC_DIR) {
  const root = env.STATIC_DIR;
  app.use("/assets/*", serveStatic({ root }));
  app.get("/favicon.ico", serveStatic({ root }));
  app.get("/dorack-pc.mjs", async (c, next) => {
    c.header("Content-Disposition", 'attachment; filename="dorack-pc.mjs"');
    c.header("Cache-Control", "no-store");
    return serveStatic({ root })(c, next);
  });
  app.get("*", async (c, next) => {
    // Never let the SPA fallback answer for the API surface.
    if (c.req.path.startsWith("/api/")) return next();
    return serveStatic({ root, path: "index.html" })(c, next);
  });
}

const port = env.PORT;

// Apply DB migrations BEFORE anything that reads/writes — ensureAdminUser
// queries auth.users, so without this a fresh DB throws "relation does not
// exist" and the api crash-loops until the operator runs `pnpm db:migrate`
// by hand. Drizzle is idempotent: applied migrations are skipped.
await runMigrations();
// Process data expires even on an installation that stopped collecting it.
const expireProcesses = () => pruneProcesses().catch(() => console.warn("[usage] process cleanup failed"));
await expireProcesses();
setInterval(expireProcesses, 60_000).unref();
// Keep expiring audit data even after the external endpoint is switched off.
const prune = () => Promise.all([pruneSummaryReads(), pruneMcpHistory()])
  .catch(() => console.warn("[summary] audit cleanup failed"));
void prune();
setInterval(prune, 60_000).unref();
setInterval(() => pruneAgents().catch(() => console.warn("[agents] cleanup failed")), 60 * 60_000).unref();
setInterval(() => pruneActivity().catch(() => console.warn("[activity] cleanup failed")), 60 * 60_000).unref();
// Create the admin user on first boot before accepting traffic.
await ensureAdminUser();
// If a git remote is configured and the runbooks dir is empty, clone it
// before the initial scan so the file watcher / DB sync see the cloned
// content from the first request. Bootstrap is best-effort — a failure
// (network down, bad PAT) is logged and the api still serves whatever is
// already on disk; the user can fix config + retry via /api/git/pull.
await bootstrapClone()
  .then((r) => { if (r.cloned) console.log("[git] cloned remote into RUNBOOKS_DIR"); })
  .catch((e) => console.warn("[git] bootstrap clone failed:", e?.message ?? e));
// Reconcile runbook files ↔ DB before traffic so GET /api/runbooks reflects
// disk state from the first request (skipped silently if the dir is empty).
await initialScan().catch((e) => console.warn("[runbooks] initial scan failed:", e));

// Before the first reading comes in: it has to know when each host was last heard.
await startUsage(makeReports).catch(e => console.error("[usage] no history is kept:", e));

// Keep the dedicated socket independent of the UI, static files, sessions
// and normal API. Only the management listener starts background jobs.
const summaryOnly = new Hono();
summaryOnly.use("*", securityHeaders);
summaryOnly.use("*", summaryApi);
summaryOnly.onError((_err, c) => c.json({ error: "unavailable" }, 503, { "Cache-Control": "no-store" }));
await startSummaryTls(getRequestListener(summaryOnly.fetch));

// Node closes a connection after 5 seconds without a request, and a request
// that is on its way at that moment is lost. Agents and reverse proxies keep
// theirs for up to 2 minutes, so this has to be longer.
serve({ fetch: app.fetch, port, serverOptions: { keepAliveTimeout: 125_000 } }, (info) => {
  console.log(`[api] listening on :${info.port}`);
  startCollector(); // begin health polling; no-op if DORACK_HEALTH_ENABLED=false
  startAgentMonitor(); // hosts that report by themselves
  startJobs(); // renewals, dumps and the like that say when they are done
  startNotifier(); // groups failures by cause and sends them to the channels
  startPulse(); // tells a service outside that all of this runs, if one is set up
  void noteForBackup(); // what to save before the next version starts, on Kubernetes
  startVersionCheck(); // asks GitHub once a day, only if switched on
  startWatcher(); // chokidar — external edits to RUNBOOKS_DIR flow into DB
  startGitBackground(); // 5-min `git fetch` + SSE emit on snapshot change
});

// Graceful shutdown: stop the interval so a tsx-watch restart or a k8s pod
// termination doesn't leave a dangling timer / in-flight sweep.
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, async () => {
    stopSummaryTls();
    stopCollector();
    stopAgentMonitor();
    stopPulse();
    stopVersionCheck();
    stopNotifier();
    stopGitBackground();
    // A database that is gone must not hold up the exit.
    await Promise.race([Promise.all([stopUsage(), stopJobs()]), new Promise(done => setTimeout(done, 3_000))]);
    await stopWatcher();
    process.exit(0);
  });
}

