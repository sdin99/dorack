// Who may call what. Every route behind the sign-in is named here, with the
// least role that may use it. One that is missing is for admins only, and
// scripts/test-access.mjs fails until it has been added.
import type { Context, MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";

export const ROLES = ["viewer", "editor", "admin"] as const;
export type Role = typeof ROLES[number];
export const isRole = (value: unknown): value is Role => ROLES.includes(value as Role);

/** Without the patterns of the parameters. */
export const ROUTES: Record<Role, string[]> = {
  // Looks, and takes nothing with it that is a secret.
  viewer: [
    "GET /api/inventory", "GET /api/nodes", "GET /api/nodes/:id", "GET /api/edges", "GET /api/alerts", "GET /api/events",
    "GET /api/usage/:uid", "GET /api/agents/node/:uid", "GET /api/jobs", "GET /api/jobs/:id/runs",
    "GET /api/monitoring/now", "GET /api/monitoring/hour", "GET /api/monitoring/servers/:uid", "GET /api/monitoring/history",
    "GET /api/monitoring/export/:kind", "GET /api/monitoring/events", "GET /api/monitoring/events/find",
    "GET /api/monitoring/events/choices", "GET /api/monitoring/events/days", "GET /api/monitoring/events/:id",
    "GET /api/monitoring/reports", "GET /api/monitoring/reports/:id",
    "GET /api/runbooks", "GET /api/runbooks/:id", "GET /api/runbooks/:id/attachments", "GET /api/runbooks/:id/attachments/:name",
  ],
  // Changes what is on the map, in the runbooks and what is checked.
  editor: [
    "POST /api/nodes", "POST /api/nodes/batch", "PATCH /api/nodes/:id", "DELETE /api/nodes/:id", "POST /api/nodes/:id/probe/test",
    "GET /api/nodes/archive/list", "POST /api/nodes/archive/preview", "POST /api/nodes/archive/apply", "POST /api/nodes/archive/restore",
    "POST /api/edges", "PATCH /api/edges/:id", "DELETE /api/edges/:id", "POST /api/topology/changes",
    "POST /api/jobs", "POST /api/jobs/check", "PATCH /api/jobs/:id", "POST /api/jobs/:id/key", "DELETE /api/jobs/:id",
    "PATCH /api/monitoring/events/:id",
    "GET /api/runbooks/_templates", "POST /api/runbooks", "PATCH /api/runbooks/:id", "DELETE /api/runbooks/:id",
    "POST /api/runbooks/:id/attachments", "DELETE /api/runbooks/:id/attachments/:name",
    "GET /api/runbooks/:id/versions", "POST /api/runbooks/:id/versions", "GET /api/runbooks/:id/versions/:version",
    "POST /api/runbooks/:id/versions/:version/:action",
    "GET /api/git/status", "GET /api/git/diff/:id", "POST /api/git/pull", "POST /api/git/commit-push", "POST /api/git/push",
  ],
  // Reaches further than the map: servers, secrets, other people.
  admin: [
    "POST /api/nodes/archive/purge",
    "GET /api/agents", "GET /api/agents/updates", "POST /api/agents/updates", "POST /api/agents/updates/stop",
    "POST /api/agents/node/:uid/enrollment", "DELETE /api/agents/:id",
    "GET /api/monitoring/settings", "PATCH /api/monitoring/settings",
    "POST /api/monitoring/reports/:id/mail", "DELETE /api/monitoring/reports/:id",
    "GET /api/git/config", "PATCH /api/git/config", "POST /api/git/clone", "POST /api/git/adopt",
    "GET /api/git/branches", "POST /api/git/branches", "POST /api/git/checkout",
    "GET /api/notifications", "POST /api/notifications", "PATCH /api/notifications/:id", "DELETE /api/notifications/:id",
    "POST /api/notifications/test", "POST /api/notifications/telegram/bot", "POST /api/notifications/telegram/chat",
    "PATCH /api/notifications/settings", "POST /api/notifications/version", "GET /api/notifications/version/update", "POST /api/notifications/version/update",
    "POST /api/notifications/version/overlay", "DELETE /api/notifications/version/overlay", "POST /api/notifications/pulse", "DELETE /api/notifications/pulse",
    "GET /api/summary-keys", "GET /api/summary-keys/tls-notice", "POST /api/summary-keys/tls-recheck",
    "POST /api/summary-keys/preview", "POST /api/summary-keys/issue", "GET /api/summary-keys/:id/preview",
    "POST /api/summary-keys/pause", "POST /api/summary-keys/resume-preview", "POST /api/summary-keys/resume",
    "POST /api/summary-keys/:id/access-preview", "POST /api/summary-keys/:id/allow", "GET /api/summary-keys/:id/activity",
    "DELETE /api/summary-keys/:id",
    "GET /api/ai", "GET /api/ai/changes", "POST /api/ai/:action",
    "GET /api/users", "POST /api/users", "PATCH /api/users/:id", "POST /api/users/:id/:action", "GET /api/users/activity",
  ],
};
const least = new Map(ROLES.flatMap(role => ROUTES[role].map(route => [route, ROLES.indexOf(role)] as const)));

export const routeName = (route: { method: string; path: string }) => route.method + " " + route.path.replace(/\{[^/]*\}/g, "");
export const reaches = (role: Role, needed: Role) => ROLES.indexOf(role) >= ROLES.indexOf(needed);

// Everything that could answer counts, not only what will. So a new route next
// to one with a parameter cannot open more than it says.
function neededFor(c: Context) {
  const routes = matchedRoutes(c).filter(route => route.method !== "ALL" && route.path.startsWith("/api/"));
  const all = ROLES.length - 1;
  return routes.length ? Math.max(...routes.map(route => least.get(routeName(route)) ?? all)) : all;
}

export const requireRole: MiddlewareHandler = async (c, next) => {
  if (ROLES.indexOf(c.get("user").role) < neededFor(c)) return c.json({ error: "role" }, 403);
  await next();
};
