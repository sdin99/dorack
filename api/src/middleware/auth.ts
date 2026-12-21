// Management routes accept a browser session only. The isolated status
// endpoint and remote MCP authenticate their own requests before this gate.
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE } from "../lib/cookie.js";
import { readSession, type SessionUser } from "../lib/session.js";

declare module "hono" {
  interface ContextVariableMap {
    user: SessionUser;
    auth: { kind: "session"; user: SessionUser };
  }
}

export const requireAuth: MiddlewareHandler = async (c, next) => {
  // A retired credential must never inherit a concurrent browser session.
  if (c.req.header("authorization") !== undefined) return c.json({ error: "unauthorized" }, 401);
  const cookie = getCookie(c, SESSION_COOKIE);
  const user = cookie ? await readSession(cookie) : null;
  if (!user) return c.json({ error: "unauthorized" }, 401);
  c.set("user", user);
  c.set("auth", { kind: "session", user });
  await next();
};
