// The people who may sign in, and what an admin does with their accounts.
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { invites, mcpConnections, sessions, summaryKeys, users } from "../db/schema.js";
import type { Role } from "./access.js";
import { env } from "./env.js";
import { hashPassword } from "./password.js";
import { destroyAllSessions, lockSessionOwner } from "./session.js";
import type { Tx } from "./software-links.js";
import { endStreams } from "./streams.js";

export type User = typeof users.$inferSelect;
export const MIN_PASSWORD = 8, MAX_PASSWORD = 1024;
export const LINK_DAYS = 3;
const NONE = "!";

/** What somebody signs in with, or null while they have not chosen it. */
export const passwordOf = (user: Pick<User, "passwordHash" | "memberHash">) => user.memberHash ?? (user.passwordHash === NONE ? null : user.passwordHash);
/** Where it is kept. An older version, which knows no roles, only finds the one of an active admin. */
function kept(role: Role, suspended: boolean, hash: string | null) {
  const first = role === "admin" && !suspended;
  return { passwordHash: first && hash || NONE, memberHash: first ? null : hash };
}

async function writePassword(tx: Pick<Tx, "update">, user: User, plain: string) {
  await tx.update(users).set(kept(user.role, !!user.suspendedAt, hashPassword(plain))).where(eq(users.id, user.id));
}
const locked = async (tx: Tx, id: string): Promise<User | undefined> => (await tx.select().from(users).where(eq(users.id, id)).for("update"))[0];

/** Every session ends, because somebody else may know the one before. A link that is still open is over as well. */
export async function setPassword(id: string, plain: string) {
  const done = await db.transaction(async tx => {
    const user = await locked(tx, id);
    if (!user) return false;
    await writePassword(tx, user, plain);
    await tx.delete(invites).where(eq(invites.userId, id));
    return true;
  });
  if (done) await destroyAllSessions(id);
  return done;
}

// ── A link to choose a password with ──
const linkHash = (token: string) => createHash("sha256").update("invite:" + token + env.AUTH_SECRET).digest("hex");
async function makeLink(tx: Pick<Tx, "insert">, userId: string) {
  const token = randomBytes(32).toString("base64url");
  const fresh = { tokenHash: linkHash(token), expiresAt: sql`now() + make_interval(days => ${LINK_DAYS})` };
  const [row] = await tx.insert(invites).values({ userId, ...fresh }).onConflictDoUpdate({ target: invites.userId, set: fresh }).returning({ expiresAt: invites.expiresAt });
  return { token, expiresAt: row.expiresAt };
}
const open = (token: string) => and(eq(invites.tokenHash, linkHash(token)), gt(invites.expiresAt, sql`now()`), isNull(users.suspendedAt));

export async function readLink(token: unknown) {
  if (typeof token !== "string" || !/^[\w-]{43}$/.test(token)) return null;
  const [row] = await db.select({ user: users }).from(invites).innerJoin(users, eq(users.id, invites.userId)).where(open(token));
  return row ? { username: row.user.username, first: !passwordOf(row.user) } : null;
}
/** Uses it up. Whoever has two-factor authentication still has to pass it afterwards. */
export async function useLink(token: string, plain: string) {
  const used = await db.transaction(async tx => {
    const [row] = await tx.select({ user: users }).from(invites).innerJoin(users, eq(users.id, invites.userId)).where(open(token)).for("update");
    if (!row) return null;
    await tx.delete(invites).where(eq(invites.userId, row.user.id));
    await writePassword(tx, row.user, plain);
    return { user: row.user, first: !passwordOf(row.user) };
  });
  if (used) await destroyAllSessions(used.user.id);
  return used;
}

// ── What an admin does ──
export interface Listed {
  id: string; username: string; role: Role; createdAt: string; suspendedAt: string | null; seenAt: string | null;
  /** They have chosen a password. */
  ready: boolean;
  linkUntil: string | null; twoFactor: boolean; devices: number;
  /** AI connections and API keys that stop when they are no admin any more. */
  grants: number;
}
const iso = (at: string | null) => at && new Date(at).toISOString();
export async function listUsers(): Promise<Listed[]> {
  const live = sql`issuer_id = u.id AND revoked_at IS NULL AND suspended_at IS NULL AND expires_at > now()`;
  const rows = await db.execute<Listed & Record<string, unknown>>(sql`SELECT u.id, u.username, u.role, u.created_at AS "createdAt", u.suspended_at AS "suspendedAt", u.seen_at AS "seenAt",
    u.member_hash IS NOT NULL OR u.password_hash <> ${NONE} AS ready, i.expires_at AS "linkUntil",
    EXISTS (SELECT 1 FROM auth.two_factor t WHERE t.user_id = u.id) AS "twoFactor",
    (SELECT count(*) FROM auth.sessions s WHERE s.user_id = u.id AND s.expires_at > now())::int AS devices,
    ((SELECT count(*) FROM auth.mcp_connections WHERE ${live}) + (SELECT count(*) FROM auth.summary_keys WHERE ${live} AND issued_at IS NOT NULL))::int AS grants
    FROM auth.users u LEFT JOIN auth.invites i ON i.user_id = u.id ORDER BY u.created_at, u.username`);
  return rows.map(row => ({ ...row, createdAt: iso(row.createdAt)!, suspendedAt: iso(row.suspendedAt), seenAt: iso(row.seenAt), linkUntil: iso(row.linkUntil) }));
}

// Letters of any language, as people write their names. No spaces, which nobody sees.
const NAME = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}._@+-]{0,63}$/u;
export function userName(value: unknown) {
  const name = typeof value === "string" ? value.trim().normalize("NFC") : "";
  return NAME.test(name) ? name : null;
}

/** One change of the accounts at a time, by somebody who still is an admin at that moment. */
async function asAdmin<T>(cookie: string, change: (tx: Tx, admin: string) => Promise<T>): Promise<T | "role"> {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('dorack.users', 0))`);
    const admin = await lockSessionOwner(tx, cookie);
    return admin ? change(tx, admin) : "role";
  });
}

export const addUser = (cookie: string, username: string, role: Role) => asAdmin(cookie, async tx => {
  const [taken] = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.username}) = lower(${username})`).limit(1);
  if (taken) return "taken" as const;
  const [user] = await tx.insert(users).values({ username, role, ...kept(role, false, null) }).returning();
  return { user, ...await makeLink(tx, user.id) };
});

// Nobody changes their own account here. So whoever does it is still an admin
// afterwards, and there is always one left.
const onOther = <T>(cookie: string, id: string, change: (tx: Tx, user: User) => Promise<T>) => asAdmin(cookie, async (tx, admin) => {
  if (id === admin) return "self" as const;
  // An AI request locks its connection first, and then the maker. So does this, or the two could wait for each other.
  for (const table of [mcpConnections, summaryKeys]) await tx.select({ id: table.id }).from(table).where(and(eq(table.issuerId, id), isNull(table.revokedAt))).orderBy(table.id).for("update");
  const user = await locked(tx, id);
  return user ? change(tx, user) : "missing" as const;
});

export const newLink = (cookie: string, id: string) => onOther(cookie, id, async (tx, user) =>
  user.suspendedAt ? "suspended" as const : { user, ...await makeLink(tx, id) });

export async function changeUser(cookie: string, id: string, to: { role?: Role; suspended?: boolean }) {
  const done = await onOther(cookie, id, async (tx, user) => {
    const role = to.role ?? user.role, suspended = to.suspended ?? !!user.suspendedAt;
    const lost = user.role === "admin" && !user.suspendedAt && (role !== "admin" || suspended);
    await tx.update(users).set({ role, suspendedAt: suspended ? user.suspendedAt ?? new Date() : null, ...kept(role, suspended, passwordOf(user)) }).where(eq(users.id, id));
    // Making a link for an admin takes a password. One made before must not get around that.
    if (suspended || role === "admin" && user.role !== "admin") await tx.delete(invites).where(eq(invites.userId, id));
    return { user, out: suspended || lost };
  });
  if (typeof done === "string") return done;
  // An older version would take the session of somebody who was an admin for one.
  if (done.out) await destroyAllSessions(id);
  else endStreams((await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, id))).map(row => row.id));
  return done;
}

export async function deleteUser(cookie: string, id: string) {
  const done = await onOther(cookie, id, async (tx, user) => {
    await tx.delete(users).where(eq(users.id, id));
    return { user };
  });
  if (typeof done !== "string") await destroyAllSessions(id);
  return done;
}

export const findUser = async (id: string): Promise<User | undefined> => (await db.select().from(users).where(eq(users.id, id)))[0];
