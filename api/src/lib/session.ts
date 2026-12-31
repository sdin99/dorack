// Opaque session tokens backed by the auth.sessions table. The raw token
// lives only in the user's cookie; we store sha256(token + AUTH_SECRET)
// so a DB leak can't be replayed as a live session. Server-side rows mean
// logout and "kill all sessions" actually revoke access (unlike stateless
// JWT).
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { Tx } from "./software-links.js";
import { db } from "../db/index.js";
import { sessions, users } from "../db/schema.js";
import type { Role } from "./access.js";
import { env } from "./env.js";
import { endStreams } from "./streams.js";

const TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
/** How old the time of the last use may be. It is not worth a write for each request. */
const SEEN_MS = 2 * 60_000;

function hashToken(token: string): string {
  return createHash("sha256").update(`${token}${env.AUTH_SECRET}`).digest("hex");
}
// An older version gives every session all rights, and finds it by the hash
// above. So the ones of editors and viewers are kept under another.
const memberHash = (hash: string) => createHash("sha256").update("member:" + hash).digest("hex");
const mine = (token: string) => {
  const hash = hashToken(token);
  return or(and(eq(sessions.tokenHash, hash), eq(users.role, "admin")), eq(sessions.tokenHash, memberHash(hash)));
};
const byToken = (token: string) => {
  const hash = hashToken(token);
  return inArray(sessions.tokenHash, [hash, memberHash(hash)]);
};

export interface SessionUser {
  id: string;
  username: string;
  role: Role;
}

/** "Chrome · Windows", as well as it can be told. Anything else is no name of a browser. */
export function deviceOf(agent: string | undefined): string | null {
  if (!agent) return null;
  const find = (names: [string, RegExp][]) => names.find(([, one]) => one.test(agent))?.[0];
  const browser = find([["Edge", /\bEdg(e|A|iOS)?\//], ["Opera", /\bOPR\//], ["Samsung Internet", /\bSamsungBrowser\//],
    ["Firefox", /\b(Firefox|FxiOS)\//], ["Chrome", /\b(Chrome|CriOS)\//], ["Safari", /\bVersion\/.*\bSafari\//]]);
  const system = find([["iPhone", /\biPhone\b/], ["iPad", /\biPad\b/], ["Android", /\bAndroid\b/], ["Windows", /\bWindows\b/],
    ["ChromeOS", /\bCrOS\b/], ["macOS", /\bMac OS X\b/], ["Linux", /\bLinux\b/]]);
  return [browser, system].filter(Boolean).join(" · ") || null;
}

// Create a session for a user; returns the raw token to put in the cookie. Null if
// they may not sign in now, or their password is not the one that was just checked.
export async function createSession(userId: string, agent?: string, checked?: Pick<typeof users.$inferSelect, "passwordHash" | "memberHash">): Promise<string | null> {
  const token = randomBytes(32).toString("base64url"), hash = hashToken(token);
  return db.transaction(async tx => {
    // A new password or a suspension either waits for this, and then ends the
    // session with the others, or has been before, and is seen here.
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("no key update");
    if (!user || user.suspendedAt || checked && (user.passwordHash !== checked.passwordHash || user.memberHash !== checked.memberHash)) return null;
    const seenAt = new Date();
    await tx.insert(sessions).values({ userId, tokenHash: user.role === "admin" ? hash : memberHash(hash),
      device: deviceOf(agent), seenAt, expiresAt: new Date(seenAt.getTime() + TTL_MS) });
    await tx.update(users).set({ seenAt }).where(eq(users.id, userId));
    return token;
  });
}

/** For what stays open after a request has been let through. */
export async function sessionLives(id: string) {
  const [row] = await db.select({ id: sessions.id }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), isNull(users.suspendedAt), gt(sessions.expiresAt, sql`now()`)));
  return !!row;
}

// Resolve a cookie token to the owning user, or null if missing/expired.
// Expired rows are cleaned up opportunistically.
export async function readSession(token: string, agent?: string): Promise<{ user: SessionUser; id: string } | null> {
  const [row] = await db.select({ id: sessions.id, expiresAt: sessions.expiresAt, seenAt: sessions.seenAt,
    user: { id: users.id, username: users.username, role: users.role }, suspended: users.suspendedAt })
    .from(sessions).innerJoin(users, eq(users.id, sessions.userId)).where(mine(token));
  if (!row || row.suspended) return null;
  const now = Date.now();
  if (row.expiresAt.getTime() < now) {
    await db.delete(sessions).where(eq(sessions.id, row.id));
    return null;
  }
  if (!row.seenAt || now - row.seenAt.getTime() > SEEN_MS) {
    const seenAt = new Date(now);
    await db.update(sessions).set({ seenAt, device: sql`coalesce(${sessions.device}, ${deviceOf(agent)})` }).where(eq(sessions.id, row.id));
    await db.update(users).set({ seenAt }).where(eq(users.id, row.user.id));
  }
  return { user: row.user, id: row.id };
}

// Bind a high-impact change to a still-live admin session until commit.
export async function lockSessionOwner(tx: Tx, token: string) {
  const [row] = await tx.select({ id: users.id }).from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(mine(token), eq(users.role, "admin"), isNull(users.suspendedAt), gt(sessions.expiresAt, sql`clock_timestamp()`)))
    .for("share");
  return row?.id;
}

/** Ends them for good, and what is open in a browser with them. */
async function destroy(which: SQL | undefined) {
  const gone = await db.delete(sessions).where(which).returning({ id: sessions.id });
  endStreams(gone.map(row => row.id));
  return gone.length;
}
export const destroySession = (token: string) => destroy(byToken(token));
export const destroyAllSessions = (userId: string) => destroy(eq(sessions.userId, userId));
export const destroyOtherSessions = (userId: string, id: string) => destroy(and(eq(sessions.userId, userId), ne(sessions.id, id)));
export const destroyOneSession = (userId: string, id: string) => destroy(and(eq(sessions.userId, userId), eq(sessions.id, id)));

/** Where somebody is signed in, the last used first. */
export const sessionsOf = (userId: string) => db.select({ id: sessions.id, device: sessions.device, seenAt: sessions.seenAt, createdAt: sessions.createdAt })
  .from(sessions).where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, sql`now()`))).orderBy(desc(sql`coalesce(${sessions.seenAt}, ${sessions.createdAt})`), sessions.id);
