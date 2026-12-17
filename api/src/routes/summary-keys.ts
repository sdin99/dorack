// Session-only administration. No public Bearer verifier or MCP endpoint.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { and, arrayOverlaps, eq, gt, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { db } from "../db/index.js";
import { nodes, summaryKeys as keys, users } from "../db/schema.js";
import { SESSION_COOKIE } from "../lib/cookie.js";
import { env } from "../lib/env.js";
import { collectorPolicy } from "../lib/node-write.js";
import type { Tx } from "../lib/software-links.js";
import {
  readStatusSummary, SUMMARY_POLICY_VERSION, SUMMARY_SCOPE, uidPattern, type SummaryAccess,
} from "../lib/status-summary.js";

export const summaryKeysRoutes = new Hono();
const day = 86_400_000;
const digest = (value: string) => createHmac("sha256", env.AUTH_SECRET).update(value).digest("hex");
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

// The single admin can read every active node. Limit even this lookup to
// the fixed snapshot, and recheck the issuer on each authorization pass.
async function access(tx: Tx, grant: SummaryAccess["grant"]): Promise<SummaryAccess> {
  const [issuer] = await tx.select({ id: users.id }).from(users).where(eq(users.id, grant.issuerId));
  if (!issuer) return { grant, issuer: null };
  const rows = await tx.select({ uid: nodes.uid }).from(nodes)
    .where(and(isNull(nodes.archivedAt), inArray(nodes.uid, [...grant.nodeUids])))
    .orderBy(nodes.uid).for("share");
  return { grant, issuer: { id: issuer.id, readableUids: new Set(rows.map(r => r.uid)) } };
}

const visible = {
  id: keys.id, name: keys.name, nodeUids: keys.nodeUids, expiresAt: keys.expiresAt,
  issuedAt: keys.issuedAt, suspendedAt: keys.suspendedAt, revokedAt: keys.revokedAt,
  lastUsedAt: keys.lastUsedAt,
};
summaryKeysRoutes.get("/", async c => {
  const rows = await db.select(visible).from(keys)
    .where(and(eq(keys.issuerId, c.get("user").id), isNotNull(keys.issuedAt)))
    .orderBy(sql`${keys.issuedAt} desc`);
  return c.json(rows);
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
    const key = "dorack_summary_" + randomBytes(32).toString("base64url");
    // A concurrent second confirmation must match the same predicate again.
    const [issued] = await tx.update(keys).set({
      issuedAt: new Date(), keyHash: digest(key), previewHash: null,
    }).where(pending).returning(visible);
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

summaryKeysRoutes.delete("/:id", async c => {
  const id = c.req.param("id");
  if (!uidPattern.test(id)) return invalid(c);
  const [row] = await db.update(keys).set({ revokedAt: new Date() }).where(and(
    eq(keys.id, id), eq(keys.issuerId, c.get("user").id), isNotNull(keys.issuedAt), isNull(keys.revokedAt),
  )).returning(visible);
  return row ? c.json(row) : conflict(c);
});
