// The second step of signing in. Off unless a user turns it on.
import { randomBytes } from "node:crypto";
import { and, arrayContains, eq, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { twoFactor } from "../db/schema.js";
import { rateLimit, rateLimitReset } from "./ratelimit.js";
import { seal, unseal } from "./seal.js";
import { destroySession } from "./session.js";
import { base32, clockGap, matchStep, newRecoveryCodes, recoveryHash } from "./totp.js";

const CODE_LIMIT = { windowMs: 15 * 60_000, max: 5 };
const SETUP_MS = 15 * 60_000;
const keyContext = (userId: string) => "key:" + userId;

export type SecondStep = { code?: unknown; recovery?: unknown };
export type StepResult = "ok" | "code_invalid" | "code_used" | "code_limited" | "code_unreadable" | "recovery_invalid";

export async function twoFactorOf(userId: string) {
  const [row] = await db.select().from(twoFactor).where(eq(twoFactor.userId, userId));
  return row;
}

/** Checks a code or a recovery code and spends it. Neither works twice. */
export async function passSecondStep(userId: string, given: SecondStep): Promise<StepResult> {
  const result = await spend(userId, given);
  if (result === "ok") rateLimitReset("code:" + userId);
  return result;
}

async function spend(userId: string, given: SecondStep): Promise<StepResult> {
  if (given.recovery !== undefined) {
    // Too long to guess, so the limit below cannot lock out someone who has one.
    const hash = recoveryHash(given.recovery);
    if (!hash) return "recovery_invalid";
    const [spent] = await db.update(twoFactor).set({ recovery: sql`array_remove(${twoFactor.recovery}, ${hash})` })
      .where(and(eq(twoFactor.userId, userId), arrayContains(twoFactor.recovery, [hash]))).returning();
    return spent ? "ok" : "recovery_invalid";
  }
  if (!rateLimit("code:" + userId, CODE_LIMIT)) return "code_limited";
  return spendCode(userId, given.code);
}

async function spendCode(userId: string, code: unknown): Promise<StepResult> {
  const row = await twoFactorOf(userId);
  const key = row && unseal(keyContext(userId), row.secret);
  if (!key) {
    console.warn("[auth] The authenticator key cannot be read because DORACK_AUTH_SECRET has changed. " +
      "Sign in with a recovery code, or run: node dist/cli/account.js disable-2fa");
    return "code_unreadable";
  }
  const step = matchStep(Buffer.from(key, "base64"), code);
  if (step === null) return "code_invalid";
  const [spent] = await db.update(twoFactor).set({ lastStep: step })
    .where(and(eq(twoFactor.userId, userId), lt(twoFactor.lastStep, step))).returning();
  return spent ? "ok" : "code_used";
}

const CONFIRM_TRIES = 5;
const tries = new Map<string, number>();
/**
 * Confirms one action of somebody who is signed in, by a code from the app only.
 * Whoever took over a session gets five guesses, and then it is over. They are
 * counted apart from signing in, or guessing here would lock the owner out.
 */
export async function confirmByCode(userId: string, session: string, code: unknown): Promise<{ result: StepResult | "signed_out"; left?: number }> {
  const count = (tries.get(session) ?? 0) + 1; // before the answer is known, for guesses made at once
  tries.set(session, count);
  const result = count > CONFIRM_TRIES ? "code_invalid" : await spendCode(userId, code);
  if (result === "ok") tries.delete(session);
  else if (result !== "code_invalid") tries.set(session, (tries.get(session) ?? 1) - 1);
  else if (count >= CONFIRM_TRIES) {
    await destroySession(session);
    tries.delete(session);
    console.warn("[auth] a session was ended after five wrong codes for an update");
    return { result: "signed_out" };
  } else return { result, left: CONFIRM_TRIES - count };
  return { result };
}

/** A sign-in with the right password that stopped here. */
export async function recordFailure(userId: string) {
  await db.update(twoFactor).set({ failures: sql`${twoFactor.failures} + 1`, failedAt: sql`now()` })
    .where(eq(twoFactor.userId, userId));
}

/** Failures the user has seen, or made on the way in. */
export async function forgetFailures(userId: string, count: number) {
  if (!Number.isSafeInteger(count) || count < 1) return;
  await db.update(twoFactor).set({ failures: sql`greatest(0, ${twoFactor.failures}::bigint - ${count}::bigint)` })
    .where(eq(twoFactor.userId, userId));
}

// Nothing is stored until the last step, so a setup left halfway leaves no
// trace. What the server must remember travels with the browser, sealed.
type Pending = { until: number; key?: string; step?: number; recovery?: string[] };
const hold = (context: string, value: Omit<Pending, "until">) =>
  seal(context, JSON.stringify({ ...value, until: Date.now() + SETUP_MS }));
function held(context: string, sealed: unknown): Pending | null {
  const value: Pending | null = JSON.parse(unseal(context, sealed) ?? "null");
  return value && value.until > Date.now() ? value : null;
}

export function startSetup(userId: string) {
  const key = randomBytes(20);
  return { key: base32(key), setup: hold("setup:" + userId, { key: key.toString("base64") }) };
}

export function checkSetup(userId: string, setup: unknown, code: unknown) {
  const pending = held("setup:" + userId, setup);
  if (!pending?.key) return { error: "expired" as const };
  const key = Buffer.from(pending.key, "base64");
  const step = matchStep(key, code);
  if (step === null) {
    const minutes = clockGap(key, code);
    return minutes ? { error: "clock" as const, minutes } : { error: "code_invalid" as const };
  }
  const codes = newRecoveryCodes();
  return { codes, ready: hold("ready:" + userId, { ...pending, step, recovery: codes.map(code => recoveryHash(code)!) }) };
}

export async function finishSetup(userId: string, ready: unknown): Promise<"ok" | "expired" | "already_on"> {
  const pending = held("ready:" + userId, ready);
  if (!pending?.key || !pending.recovery) return "expired";
  const [row] = await db.insert(twoFactor).values({
    userId, secret: seal(keyContext(userId), pending.key), recovery: pending.recovery, lastStep: pending.step!,
  }).onConflictDoNothing().returning();
  return row ? "ok" : "already_on";
}

/** New recovery codes replace the old ones only after the user has saved them. */
export function startRecovery(userId: string) {
  const codes = newRecoveryCodes();
  return { codes, ready: hold("recovery:" + userId, { recovery: codes.map(code => recoveryHash(code)!) }) };
}

export async function finishRecovery(userId: string, ready: unknown) {
  const pending = held("recovery:" + userId, ready);
  if (!pending?.recovery) return false;
  const [row] = await db.update(twoFactor).set({ recovery: pending.recovery })
    .where(eq(twoFactor.userId, userId)).returning();
  return !!row;
}

export async function turnOff(userId: string) {
  const [row] = await db.delete(twoFactor).where(eq(twoFactor.userId, userId)).returning();
  return !!row;
}
