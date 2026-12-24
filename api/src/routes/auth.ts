import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono, type Context } from "hono";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { createSession, destroySession, destroyAllSessions } from "../lib/session.js";
import { setSessionCookie, clearSessionCookie, SESSION_COOKIE } from "../lib/cookie.js";
import { getCookie } from "hono/cookie";
import { clientAddress, plainAddress, visitor } from "../lib/client-address.js";
import { env } from "../lib/env.js";
import { rateLimit, rateLimitReset } from "../lib/ratelimit.js";
import { reauth } from "../lib/reauth.js";
import {
  checkSetup, finishRecovery, finishSetup, forgetFailures, passSecondStep, recordFailure, startRecovery, startSetup,
  turnOff, twoFactorOf,
} from "../lib/two-factor.js";
import { RECOVERY_CODES } from "../lib/totp.js";
import { requireAuth } from "../middleware/auth.js";

export const authRoutes = new Hono();

// Constant-cost dummy verify for unknown usernames — keeps login response
// time uniform whether or not the user exists (blocks enumeration).
const DUMMY_HASH = hashPassword("dummy-password-not-real");

// brute-force throttle: 10 attempts / 15 min per visitor
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX = 10;

let warned = false;
function clientIp(c: Context): string {
  const peer = getConnInfo(c).remote.address;
  const forwarded = c.req.header("x-forwarded-for");
  const ip = clientAddress(peer, forwarded, env.TRUSTED_PROXIES);
  if (forwarded && !warned && ip === plainAddress(peer)) {
    warned = true;
    console.warn(`[auth] A sign-in from ${ip} carries X-Forwarded-For. If that address is your reverse proxy, ` +
      "add it to DORACK_TRUSTED_PROXIES. Until then everyone behind it shares one sign-in limit.");
  }
  return visitor(ip);
}

authRoutes.post("/login", async (c) => {
  const ip = clientIp(c);
  if (!rateLimit(`login:${ip}`, { windowMs: LOGIN_WINDOW_MS, max: LOGIN_MAX })) {
    return c.json({ error: "too many attempts" }, 429);
  }

  const body = await c.req.json().catch(() => ({}));
  const username = typeof body.username === "string" ? body.username : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!username || !password) return c.json({ error: "invalid credentials" }, 400);

  const [user] = await db.select().from(users).where(eq(users.username, username));
  // Always run a verify so timing doesn't reveal whether the user exists.
  const ok = user
    ? verifyPassword(password, user.passwordHash)
    : (verifyPassword(password, DUMMY_HASH), false);

  if (!ok || !user) return c.json({ error: "invalid credentials" }, 401);

  // The password is right, so it is safe to say that a second step follows.
  if (await twoFactorOf(user.id)) {
    if (body.code === undefined && body.recovery === undefined) return c.json({ error: "code_required" }, 401);
    const step = await passSecondStep(user.id, body);
    if (step !== "ok") {
      await recordFailure(user.id);
      return c.json({ error: step }, step === "code_limited" ? 429 : 401);
    }
    await forgetFailures(user.id, body.mistakes); // the ones just made on this screen
  }

  rateLimitReset(`login:${ip}`); // legit login — clear the counter
  const token = await createSession(user.id);
  setSessionCookie(c, token);
  return c.json({ user: { username: user.username } });
});

authRoutes.post("/logout", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await destroySession(token);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

// requireAuth applied per-route: /me is the one auth route that needs a
// valid session (login/logout stay public).
authRoutes.get("/me", requireAuth, async (c) => {
  const row = await twoFactorOf(c.get("user").id);
  // Someone had the right password but not the second step.
  const failed = row?.failures ? { count: row.failures, at: row.failedAt } : null;
  return c.json({ user: c.get("user"), failed });
});

// ── two-factor authentication ──
// Every change asks for the password again. Turning it off or replacing the
// recovery codes also takes a code, so a borrowed session is not enough.
const refuse = (c: Context, result: "wrong" | "limited") =>
  result === "limited" ? c.json({ error: "limited" }, 429) : c.json({ error: "password" }, 403);

authRoutes.get("/two-factor", requireAuth, async (c) => {
  const row = await twoFactorOf(c.get("user").id);
  return c.json({ enabledAt: row?.enabledAt ?? null, codesLeft: row?.recovery.length ?? 0,
    codesTotal: RECOVERY_CODES, available: env.AUTH_SECRET_SET });
});

authRoutes.post("/two-factor/:action", requireAuth, async (c) => {
  c.header("Cache-Control", "no-store");
  const id = c.get("user").id;
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ error: "invalid" }, 400);
  switch (c.req.param("action")) {
    case "setup": {
      // Without a fixed secret the key would be unreadable after a restart.
      if (!env.AUTH_SECRET_SET) return c.json({ error: "no_secret" }, 409);
      const asked = await reauth(id, body.password);
      if (asked !== "ok") return refuse(c, asked);
      if (await twoFactorOf(id)) return c.json({ error: "already_on" }, 409);
      return c.json(startSetup(id));
    }
    case "verify": {
      const checked = checkSetup(id, body.setup, body.code);
      return c.json(checked, "error" in checked ? 409 : 200);
    }
    case "enable": {
      const done = await finishSetup(id, body.ready);
      if (done !== "ok") return c.json({ error: done }, 409);
      await destroyAllSessions(id);
      setSessionCookie(c, await createSession(id));
      return c.json({ ok: true });
    }
    case "disable":
    case "codes": {
      const asked = await reauth(id, body.password);
      if (asked !== "ok") return refuse(c, asked);
      if (!await twoFactorOf(id)) return c.json({ error: "already_off" }, 409);
      const step = await passSecondStep(id, body);
      if (step !== "ok") return c.json({ error: step }, step === "code_limited" ? 429 : 403);
      if (c.req.param("action") === "codes") return c.json(startRecovery(id));
      await turnOff(id);
      return c.json({ ok: true });
    }
    case "codes-saved":
      return await finishRecovery(id, body.ready) ? c.json({ ok: true }) : c.json({ error: "expired" }, 409);
    case "seen":
      await forgetFailures(id, body.count);
      return c.json({ ok: true });
    default:
      return c.json({ error: "not_found" }, 404);
  }
});

const MIN_PASSWORD_LEN = 8;

authRoutes.patch("/password", requireAuth, async (c) => {
  const me = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const current = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const next = typeof body.newPassword === "string" ? body.newPassword : "";
  if (next.length < MIN_PASSWORD_LEN) {
    return c.json({ error: "password too short" }, 400);
  }
  const checked = await reauth(me.id, current);
  if (checked === "limited") return c.json({ error: "too many attempts" }, 429);
  if (checked === "wrong") return c.json({ error: "current password incorrect" }, 401);
  await db.update(users).set({ passwordHash: hashPassword(next) }).where(eq(users.id, me.id));
  // Revoke every existing session (in case the old password leaked), then
  // issue a fresh one for the current client so they stay logged in.
  await destroyAllSessions(me.id);
  const token = await createSession(me.id);
  setSessionCookie(c, token);
  return c.json({ ok: true });
});
