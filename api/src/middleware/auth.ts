// Management routes accept a browser session only. The isolated status
// endpoint and remote MCP authenticate their own requests before this gate.
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Note } from "../lib/activity.js";
import { SESSION_COOKIE } from "../lib/cookie.js";
import { readSession, type SessionUser } from "../lib/session.js";

declare module "hono" {
  interface ContextVariableMap {
    user: SessionUser;
    /** Which of their sessions this is. */
    session: string;
    auth: { kind: "session"; user: SessionUser };
    notes: Note[] | undefined;
  }
}

export const requireAuth: MiddlewareHandler = async (c, next) => {
  // A retired credential must never inherit a concurrent browser session.
  if (c.req.header("authorization") !== undefined) return c.json({ error: "unauthorized" }, 401);
  const cookie = getCookie(c, SESSION_COOKIE);
  const found = cookie ? await readSession(cookie, c.req.header("user-agent")) : null;
  if (!found) return c.json({ error: "unauthorized" }, 401);
  c.set("user", found.user);
  c.set("session", found.id);
  c.set("auth", { kind: "session", user: found.user });
  await next();
};
