// Session-only administration. No public Bearer verifier or MCP endpoint.
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, arrayOverlaps, eq, gt, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { db } from "../db/index.js";
import { summaryControl, summaryKeys as keys, summaryReads, users } from "../db/schema.js";
import { note } from "../lib/activity.js";
import { stillOpen, summaryState } from "../lib/summary-control.js";
import { recheckSummaryTls, summaryStatus, summaryTlsCheck, summaryTlsDetails } from "../lib/summary-transport.js";
import { summaryActivity } from "../lib/summary-activity.js";
import { SUMMARY_READ_LIMIT } from "../lib/summary-reads.js";
import { SESSION_COOKIE } from "../lib/cookie.js";
import { env } from "../lib/env.js";
import { collectorPolicy } from "../lib/node-write.js";
import { summaryAccess as access, summaryDigest as digest, SUMMARY_PREFIX } from "../lib/summary-access.js";
import {
  readStatusSummary, SUMMARY_POLICY_VERSION, SUMMARY_SCOPE, uidPattern,
} from "../lib/status-summary.js";

export const summaryKeysRoutes = new Hono();
const day = 86_400_000;
const binding = (c: Context) => digest("preview:" + getCookie(c, SESSION_COOKIE));
const conflict = (c: Context) => c.json({ error: "review_required" }, 409);
const invalid = (c: Context) => c.json({ error: "invalid_request" }, 400);

summaryKeysRoutes.onError((_err, c) => c.json({ error: "unavailable" }, 503));
summaryKeysRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  const origin = c.req.header("origin");
  const site = c.req.header("sec-fetch-site");
  const host = c.req.header("host");
  // Require a non-simple request from our own UI, also on loopback HTTP.
  const sameOrigin = host && (origin === "https://" + host || (!env.COOKIE_SECURE && origin === "http://" + host));
  if (c.get("auth").kind !== "session" || c.req.header("authorization") !== undefined ||
      c.req.header("x-dorack-ui") !== "summary-keys" || (site && site !== "same-origin") ||
      ((origin || c.req.method !== "GET") && !sameOrigin)) {
    return c.json({ error: "session_required" }, 403);
  }
  if (c.req.method === "POST" && c.req.header("content-type")?.split(";")[0] !== "application/json") {
    return invalid(c);
  }
  await next();
});

const visible = {
  id: keys.id, name: keys.name, nodeUids: keys.nodeUids, expiresAt: keys.expiresAt,
  issuedAt: keys.issuedAt, suspendedAt: keys.suspendedAt, revokedAt: keys.revokedAt,
  lastUsedAt: keys.lastUsedAt, externalAllowedAt: keys.externalAllowedAt,
};
summaryKeysRoutes.get("/", async c => {
  const control = await summaryState(), me = c.get("user").id;
  // Every admin sees all of them, and can end them. The rest is up to whoever made it.
  const all = await db.select({ ...visible, issuerId: keys.issuerId, maker: users.username }).from(keys)
    .leftJoin(users, eq(users.id, keys.issuerId)).where(isNotNull(keys.issuedAt))
    .orderBy(sql`${keys.issuedAt} desc`);
  const rows = all.map(({ issuerId, ...row }) => ({ ...row, mine: issuerId === me }));
  const status = summaryStatus();
  c.header("X-Dorack-Summary-Enabled", String(status === "ready"));
  const tls = summaryTlsCheck();
  if (tls) {
    c.header("X-Dorack-Summary-TLS", tls);
    // The settings page gets an atomic snapshot from the instance serving this list.
    c.header("X-Dorack-TLS-Details", JSON.stringify(summaryTlsDetails()));
  }
  if (status !== "ready" && status !== "off") c.header("X-Dorack-Summary-Error", status);
  c.header("X-Dorack-Summary-Paused", String(control.paused));
  return c.json(rows);
});

// No authority, paths, key list, raw diagnostics or certificate material in the bell.
summaryKeysRoutes.get("/tls-notice", async c => {
  const notice = summaryTlsDetails()?.notice;
  if (!notice) return c.json(null);
  const { paused } = await summaryState();
  return c.json({ ...notice, paused });
});

summaryKeysRoutes.post("/tls-recheck", async c => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length ||
      c.req.url.includes("?")) return invalid(c);
  if (!summaryTlsCheck()) return c.json({ error: "unavailable" }, 403);
  await recheckSummaryTls();
  return c.json({ checked: true });
});

summaryKeysRoutes.post("/preview", async c => {
  const body = await c.req.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const uids: string[] = body?.nodeUids;
  const now = Date.now();
  const expiresAtMs = typeof body?.expiresAt === "string" ? Date.parse(body.expiresAt) : NaN;
  if (!name || name.length > 128 || /[\x00-\x1f\x7f]/.test(name) ||
      !Array.isArray(uids) || !uids.length || uids.length > 10000 ||
      uids.some(v => typeof v !== "string" || !uidPattern.test(v)) || new Set(uids).size !== uids.length ||
      !Number.isFinite(expiresAtMs) || new Date(expiresAtMs).toISOString() !== body.expiresAt ||
      expiresAtMs <= now || expiresAtMs > now + 90 * day ||
      Object.keys(body).length !== 3) return invalid(c);
  const grant = {
    id: randomUUID(), issuerId: c.get("user").id, scope: SUMMARY_SCOPE, state: "active" as const,
    policyVersion: SUMMARY_POLICY_VERSION, expiresAtMs, nodeUids: uids,
  };
  return db.transaction(async tx => {
    const result = await readStatusSummary(tx, () => access(tx, grant), collectorPolicy);
    if (!result.ok) return result.reason === "unavailable" ? c.json({ error: "unavailable" }, 503) : conflict(c);
    await tx.delete(keys).where(and(isNull(keys.issuedAt), lt(keys.previewUntil, new Date())));
    const overlaps = await tx.select({ id: keys.id }).from(keys).where(and(
      isNotNull(keys.issuedAt), isNull(keys.revokedAt), isNull(keys.suspendedAt),
      gt(keys.expiresAt, new Date()), arrayOverlaps(keys.nodeUids, uids),
    )).limit(1);
    await tx.insert(keys).values({
      id: grant.id, issuerId: grant.issuerId, name, scope: grant.scope, nodeUids: uids,
      policyVersion: grant.policyVersion, expiresAt: new Date(expiresAtMs),
      previewHash: binding(c), previewUntil: new Date(now + 10 * 60_000),
    });
    return c.json({ previewId: grant.id, summary: result.summary, overlap: !!overlaps.length });
  });
});

summaryKeysRoutes.post("/issue", async c => {
  const body = await c.req.json().catch(() => null);
  if (typeof body?.previewId !== "string" || !uidPattern.test(body.previewId) ||
      body.confirm !== true || Object.keys(body).length !== 2) return invalid(c);
  const issuerId = c.get("user").id;
  const pending = and(eq(keys.id, body.previewId), eq(keys.issuerId, issuerId),
    eq(keys.previewHash, binding(c)), eq(keys.policyVersion, SUMMARY_POLICY_VERSION),
    eq(keys.scope, SUMMARY_SCOPE), isNull(keys.issuedAt), isNull(keys.suspendedAt), isNull(keys.revokedAt),
    gt(keys.previewUntil, sql`clock_timestamp()`), gt(keys.expiresAt, sql`clock_timestamp()`));
  return db.transaction(async tx => {
    const [row] = await tx.select({ id: keys.id, nodeUids: keys.nodeUids, expiresAt: keys.expiresAt })
      .from(keys).where(pending);
    if (!row) return conflict(c);
    // Acquire node locks before the grant lock, in the same order as archive.
    const grant = { ...row, issuerId, scope: SUMMARY_SCOPE, policyVersion: SUMMARY_POLICY_VERSION,
      state: "active" as const, expiresAtMs: row.expiresAt.getTime() };
    const result = await readStatusSummary(tx, () => access(tx, grant), collectorPolicy);
    if (!result.ok) return result.reason === "unavailable" ? c.json({ error: "unavailable" }, 503) : conflict(c);
    const key = SUMMARY_PREFIX + randomBytes(32).toString("base64url");
    // A concurrent second confirmation must match the same predicate again.
    const [issued] = await tx.update(keys).set({
      issuedAt: new Date(), keyHash: digest(key), previewHash: null,
    }).where(pending).returning(visible);
    if (issued) note(c, "settings.key-add", issued.name);
    return issued ? c.json({ ...issued, key }, 201) : conflict(c);
  });
});

summaryKeysRoutes.get("/:id/preview", async c => {
  const id = c.req.param("id");
  if (!uidPattern.test(id)) return invalid(c);
  const issuerId = c.get("user").id;
  return db.transaction(async tx => {
    const result = await readStatusSummary(tx, async () => {
      const [row] = await tx.select({ ...visible, scope: keys.scope, policyVersion: keys.policyVersion })
        .from(keys).where(and(eq(keys.id, id), eq(keys.issuerId, issuerId), isNotNull(keys.issuedAt)));
      if (!row) return null;
      return access(tx, { ...row, issuerId, expiresAtMs: row.expiresAt.getTime(),
        state: row.revokedAt ? "revoked" : row.suspendedAt ? "suspended" : "active" });
    }, collectorPolicy);
    if (!result.ok) return result.reason === "unavailable" ? c.json({ error: "unavailable" }, 503) : conflict(c);
    return c.json(result.summary);
  });
});

// An issued key may move from unapproved to allowed only once. The signed
// snapshot is useful only to this session, for ten minutes and for this grant.
const reviewLifetime = 10 * 60_000;
function validConfirmation(body: Record<string, unknown>) {
  return body.confirm === true && Object.keys(body).length === 3 &&
    Number.isSafeInteger(body.until) && typeof body.proof === "string" && /^[a-f0-9]{64}$/.test(body.proof);
}

// Stop without reading inventory, waiting for a collector, or writing a read
// audit. A repeat stop also invalidates any outstanding recovery confirmation.
summaryKeysRoutes.post("/pause", async c => {
  const body = await c.req.json().catch(() => null);
  if (body?.confirm !== true || Object.keys(body).length !== 1) return invalid(c);
  const [row] = await db.update(summaryControl).set({
    paused: true, stoppedAt: sql`clock_timestamp()`, stoppedBy: c.get("user").id,
    revision: sql`${summaryControl.revision} + 1`,
  }).where(eq(summaryControl.id, 1)).returning({ paused: summaryControl.paused });
  if (row) note(c, "settings.keys-pause");
  return row ? c.json(row) : c.json({ error: "unavailable" }, 503);
});

async function resume(c: Context, confirm: boolean) {
  if (summaryStatus() !== "ready") return c.json({ error: "disabled" }, 403);
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      (confirm ? !validConfirmation(body) : Object.keys(body).length !== 0)) return invalid(c);
  const user = c.get("user").id;
  return db.transaction(async tx => {
    const control = await summaryState(tx, confirm ? "update" : "share");
    if (!control.paused) return conflict(c);
    const until = confirm ? body.until : Date.now() + reviewLifetime;
    if (until <= Date.now() || until > Date.now() + reviewLifetime) return conflict(c);
    const rows = await tx.select({ id: keys.id, name: keys.name, nodeUids: keys.nodeUids,
      issuerId: keys.issuerId, expiresAt: keys.expiresAt }).from(keys).where(and(
      isNotNull(keys.issuedAt), isNotNull(keys.externalAllowedAt), isNull(keys.suspendedAt),
      isNull(keys.revokedAt), gt(keys.expiresAt, sql`clock_timestamp()`),
      eq(keys.scope, SUMMARY_SCOPE), eq(keys.policyVersion, SUMMARY_POLICY_VERSION),
    )).orderBy(keys.id);
    const proof = digest(JSON.stringify(["summary-resume", binding(c), user, control.revision,
      SUMMARY_POLICY_VERSION, env.SUMMARY_TRANSPORT, env.SUMMARY_HOST, rows, until]));
    if (!confirm) return c.json({ rows: rows.map(({ id, name, expiresAt, nodeUids }) =>
      ({ id, name, expiresAt, count: nodeUids.length })), until, proof });
    if (until <= Date.now() || !timingSafeEqual(Buffer.from(proof), Buffer.from(body.proof))) return conflict(c);
    if (summaryStatus() !== "ready") return conflict(c);
    await tx.update(summaryControl).set({ paused: false, resumedBy: user,
      resumedAt: sql`clock_timestamp()`, revision: control.revision + 1 }).where(eq(summaryControl.id, 1));
    note(c, "settings.keys-resume");
    return c.json({ paused: false });
  });
}
summaryKeysRoutes.post("/resume-preview", c => resume(c, false));
summaryKeysRoutes.post("/resume", c => resume(c, true));

async function externalAccess(c: Context, confirm: boolean) {
  if (summaryStatus() !== "ready") return c.json({ error: "disabled" }, 403);
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  if (!id || !uidPattern.test(id) || !body || typeof body !== "object" || Array.isArray(body)) return invalid(c);
  if (confirm ? !validConfirmation(body) : Object.keys(body).length !== 0) return invalid(c);

  const issuerId = c.get("user").id;
  const eligible = and(eq(keys.id, id), eq(keys.issuerId, issuerId), isNotNull(keys.issuedAt),
    isNull(keys.externalAllowedAt), isNull(keys.suspendedAt), isNull(keys.revokedAt),
    eq(keys.scope, SUMMARY_SCOPE), eq(keys.policyVersion, SUMMARY_POLICY_VERSION),
    gt(keys.expiresAt, sql`clock_timestamp()`));
  return db.transaction(async tx => {
    const control = await summaryState(tx);
    if (control.paused) return conflict(c);
    const [row] = await tx.select(visible).from(keys).where(eligible);
    if (!row) return conflict(c);
    const grant = { id, issuerId, nodeUids: row.nodeUids, scope: SUMMARY_SCOPE,
      state: "active" as const, policyVersion: SUMMARY_POLICY_VERSION, expiresAtMs: row.expiresAt.getTime() };
    const until = confirm ? body.until : Math.min(Date.now() + reviewLifetime, grant.expiresAtMs);
    if (until <= Date.now() || until > Date.now() + reviewLifetime) return conflict(c);
    const [other] = await tx.select({ id: keys.id }).from(keys).where(and(
      ne(keys.id, id), isNotNull(keys.issuedAt), isNull(keys.revokedAt), isNull(keys.suspendedAt),
      gt(keys.expiresAt, sql`clock_timestamp()`), arrayOverlaps(keys.nodeUids, row.nodeUids),
    )).limit(1);
    const overlap = !!other;
    const proof = digest(JSON.stringify(["external-access", binding(c), grant, row.name, row.issuedAt,
      until, overlap, SUMMARY_READ_LIMIT, control.revision, env.SUMMARY_TRANSPORT, env.SUMMARY_HOST]));
    if (confirm && !timingSafeEqual(Buffer.from(proof), Buffer.from(body.proof))) return conflict(c);

    // Take node locks before the conditional key update, as in archive.
    const result = await readStatusSummary(tx, () => access(tx, grant), collectorPolicy);
    if (!result.ok) return result.reason === "unavailable" ? c.json({ error: "unavailable" }, 503) : conflict(c);
    if (!confirm) return c.json({ row, summary: result.summary, overlap, until, proof, limit: SUMMARY_READ_LIMIT });

    if (!await stillOpen(tx, control.revision)) return conflict(c);
    const [updated] = await tx.update(keys).set({ externalAllowedAt: sql`clock_timestamp()` })
      .where(and(eligible, eq(keys.name, row.name), eq(keys.expiresAt, row.expiresAt),
        eq(keys.nodeUids, row.nodeUids), sql`clock_timestamp() < ${new Date(until).toISOString()}::timestamptz`))
      .returning(visible);
    if (!updated) return conflict(c);
    await tx.insert(summaryReads).values({ keyId: id, operation: "allow", policyVersion: SUMMARY_POLICY_VERSION,
      reason: "ok", occurredAt: updated.externalAllowedAt! });
    note(c, "settings.key-allow", row.name);
    return c.json(updated);
  });
}

summaryKeysRoutes.post("/:id/access-preview", c => externalAccess(c, false));
summaryKeysRoutes.post("/:id/allow", c => externalAccess(c, true));

summaryKeysRoutes.get("/:id/activity", async c => {
  const id = c.req.param("id");
  const { filter = "all", before } = c.req.query();
  if (!uidPattern.test(id) || !["all", "allowed", "denied", "management"].includes(filter) ||
      (before !== undefined && (!/^\d{13}$/.test(before) || Number(before) % 60_000 !== 0))) return invalid(c);
  const result = await summaryActivity(id, filter, before ? Number(before) : Date.now() + 1);
  return result ? c.json(result) : c.json({ error: "not_found" }, 404);
});

summaryKeysRoutes.delete("/:id", async c => {
  const id = c.req.param("id");
  if (!uidPattern.test(id)) return invalid(c);
  const [row] = await db.update(keys).set({ revokedAt: new Date() }).where(and(
    eq(keys.id, id), isNotNull(keys.issuedAt), isNull(keys.revokedAt),
  )).returning(visible);
  if (row) note(c, "settings.key-revoke", row.name);
  return row ? c.json(row) : conflict(c);
});
