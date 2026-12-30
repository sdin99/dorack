// Certificate sessions and remote OAuth credentials have separate lookups.
// Both use the same grant checks, quota and audit path. No caller selects a grant ID.
import { and, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { mcpConnections as grants, mcpSessions as sessions, mcpReads } from "../db/schema.js";
import { collectorPolicy } from "./node-write.js";
import type { Tx } from "./software-links.js";
import { summaryAccess, summaryDigest } from "./summary-access.js";
import { summaryState } from "./summary-control.js";
import { SUMMARY_READ_LIMIT } from "./summary-reads.js";
import { readStatusSummary, SUMMARY_POLICY_VERSION, SUMMARY_SCOPE } from "./status-summary.js";

type Grant = typeof grants.$inferSelect;
type Credential = (Pick<McpPeer, "peerHash" | "leafHash"> & { tokenHash: string }) | { remote: string };
export type McpPeer = {
  peerHash: string;
  leafHash: string;
  expiresAtMs: number;
  isOpen: () => boolean;
};

// Even another certificate with the same SPKI cannot replay this session.
export function mcpSessionDigest(leafHash: string, token: string) {
  return summaryDigest("mcp-session:" + leafHash + ":" + token);
}
const clock = sql`clock_timestamp()`;
const unavailable = { status: 503 } as const;
class Invalidated extends Error {}

// Only the isolated lab installs scripts/mcp-lab/leaf-pin.sql. A missing
// column fails closed, and a legacy row cannot enroll on first contact.
export const approvedLeaf = sql<string>`${grants}.leaf_hash`;
export const eligible = and(isNull(grants.revokedAt), isNull(grants.suspendedAt),
  sql`${approvedLeaf} ~ '^[0-9a-f]{64}$'`,
  eq(grants.scope, SUMMARY_SCOPE), eq(grants.policyVersion, SUMMARY_POLICY_VERSION),
  lte(grants.issuedAt, clock), gt(grants.expiresAt, clock));

export function accessFor(tx: Tx, g: Grant) {
  return summaryAccess(tx, { id: g.id, issuerId: g.issuerId, nodeUids: g.nodeUids, scope: g.scope,
    policyVersion: g.policyVersion, state: "active", expiresAtMs: g.expiresAt.getTime() });
}

async function deny(tx: Tx, reason: "denied" | "rate_limited" | "unavailable", g?: Grant) {
  await tx.execute(sql`
    INSERT INTO auth.mcp_reads (connection_id, revision, policy_version, reason, minute)
    VALUES (${g?.id ?? null}, ${g?.revision ?? null}, ${g?.policyVersion ?? null},
      ${reason}, date_trunc('minute', statement_timestamp()))
    ON CONFLICT (connection_id, revision, reason, minute) WHERE minute IS NOT NULL
    DO UPDATE SET attempts = mcp_reads.attempts + 1,
      occurred_at = greatest(mcp_reads.occurred_at, excluded.occurred_at)`);
  return { status: reason === "rate_limited" ? 429 : reason === "denied" ? 403 : 503 } as const;
}

export function matchesMcpPeer(peer: Pick<McpPeer, "peerHash" | "leafHash">, generation: number) {
  return and(eligible, eq(grants.peerHash, peer.peerHash), eq(approvedLeaf, peer.leafHash),
    eq(grants.approvedGeneration, generation));
}

function bound(c: Exclude<Credential, { remote: string }>, generation: number) {
  return and(matchesMcpPeer(c, generation),
    eq(sessions.tokenHash, c.tokenHash), eq(sessions.generation, generation),
    eq(sessions.revision, grants.revision), lte(sessions.issuedAt, clock), gt(sessions.expiresAt, clock));
}

// The immutable grant carries the fixed UID set. Recheck the session at
// every step, including after waiting for the connection row lock.
async function lookup(tx: Tx, c: Credential, generation: number, lock = false) {
  if ("remote" in c) {
    const query = tx.select().from(grants).where(remoteAccess(c.remote, generation));
    const [grant] = await (lock ? query.for("update") : query);
    return grant;
  }
  const query = tx.select({ grant: grants }).from(grants)
    .innerJoin(sessions, eq(sessions.connectionId, grants.id)).where(bound(c, generation));
  const [row] = await (lock ? query.for("update") : query);
  return row?.grant;
}

export async function reserve(c: Credential) {
  return db.transaction(async tx => {
    const { stopGeneration: generation } = await summaryState(tx);
    const locked = await lookup(tx, c, generation, true);
    if (!locked) return deny(tx, "denied");
    const g = await lookup(tx, c, generation);
    if (!g) return deny(tx, "denied", locked);
    const [stamp] = await tx.execute<{ ms: string }>(sql`
      SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms`);
    const now = Number(stamp.ms);
    if (!Number.isSafeInteger(now) || !g.attemptTimes.every(Number.isSafeInteger)) return deny(tx, "unavailable", g);
    const recent = g.attemptTimes.filter(t => t > now - 60_000);
    if (recent.length >= SUMMARY_READ_LIMIT) return deny(tx, "rate_limited", g);
    await tx.update(grants).set({ attemptTimes: [...recent, now] }).where(eq(grants.id, g.id));
    return { status: 200, generation, g } as const;
  });
}

export async function mcpSummary(peer: McpPeer & { token: string }) {
  try {
    if (!peer.isOpen() || !/^[a-f0-9]{64}$/.test(peer.leafHash) ||
        !Number.isSafeInteger(peer.expiresAtMs) || peer.expiresAtMs <= Date.now()) return unavailable;
    if (!/^[a-f0-9]{64}$/.test(peer.peerHash) || !/^dorack_mcp_[A-Za-z0-9_-]{43}$/.test(peer.token)) {
      return db.transaction(tx => deny(tx, "denied")).catch(() => unavailable);
    }
    return await readBound({ peerHash: peer.peerHash, leafHash: peer.leafHash,
      tokenHash: mcpSessionDigest(peer.leafHash, peer.token) }, peer.isOpen);
  } catch {
    return unavailable;
  }
}

export function remoteAccess(hash: string, generation: number) {
  return and(isNull(grants.revokedAt), isNull(grants.suspendedAt),
    eq(grants.scope, SUMMARY_SCOPE), eq(grants.policyVersion, SUMMARY_POLICY_VERSION),
    eq(grants.approvedGeneration, generation), lte(grants.issuedAt, clock), gt(grants.expiresAt, clock),
    sql`EXISTS (SELECT 1 FROM auth.ai_links l WHERE l.connection_id = ${grants.id}
      AND l.revision = ${grants.revision} AND l.generation = ${generation}
      AND l.access_hash = ${hash} AND l.access_until > clock_timestamp())`);
}

export async function hasRemoteAccess(hash: string) {
  const { stopGeneration } = await summaryState();
  const [grant] = await db.select({ id: grants.id }).from(grants).where(remoteAccess(hash, stopGeneration));
  return !!grant;
}

export function remoteSummary(hash: string, isOpen: () => boolean) {
  return readBound({ remote: hash }, isOpen);
}

async function readBound(c: Credential, isOpen: () => boolean) {
  try {
    const slot = await reserve(c);
    if (!("g" in slot)) return slot;
    const { g, generation } = slot;
    const result = await db.transaction(async tx => {
      const matched = async (lock = false) => {
        const row = await lookup(tx, c, generation, lock);
        return row?.id === g.id && row.revision === g.revision ? row : null;
      };
      const read = await readStatusSummary(tx, async () => {
        const row = await matched();
        return row && accessFor(tx, row);
      }, collectorPolicy);
      if (!read.ok) return deny(tx, read.reason === "unavailable" ? "unavailable" : "denied", g);

      // Stage the audit BEFORE taking either final lock. An unavailable
      // audit sink must not prevent an emergency stop or revocation.
      await tx.insert(mcpReads).values({ connectionId: g.id, revision: g.revision,
        policyVersion: g.policyVersion, reason: "ok" });
      if (!await matched(true)) throw new Invalidated();
      const [updated] = await tx.update(grants).set({ lastUsedAt: clock }).where(and(
        eq(grants.id, g.id), eq(grants.revision, g.revision),
        "remote" in c ? remoteAccess(c.remote, generation) : matchesMcpPeer(c, generation))).returning({ id: grants.id });
      if (!updated) throw new Invalidated();
      const control = await summaryState(tx, "share");
      if (control.stopGeneration !== generation || !await matched() || !isOpen()) throw new Invalidated();
      return { status: 200, summary: read.summary } as const;
    }).catch(err => {
      // The tentative success and last-use timestamp have rolled back.
      if (err instanceof Invalidated) return db.transaction(tx => deny(tx, "denied", g));
      throw err;
    });
    return isOpen() ? result : unavailable;
  } catch {
    return unavailable;
  }
}

export async function pruneMcpHistory() {
  await db.execute(sql`DELETE FROM auth.ai_book_calls WHERE at < now() - interval '30 days'`);
  await db.execute(sql`DELETE FROM inventory.ai_changes WHERE decided_at < now() - interval '1 year'`);
  await db.execute(sql`DELETE FROM auth.ai_requests WHERE deadline <= clock_timestamp()`);
  await db.execute(sql`DELETE FROM auth.ai_rotations WHERE expires_at <= clock_timestamp()`);
  await db.execute(sql`DELETE FROM auth.mcp_reads WHERE request_id IN (
    SELECT request_id FROM auth.mcp_reads WHERE occurred_at < now() - interval '30 days'
    ORDER BY occurred_at LIMIT 5000 FOR UPDATE SKIP LOCKED)`);
  await db.execute(sql`DELETE FROM auth.mcp_sessions WHERE token_hash IN (
    SELECT token_hash FROM auth.mcp_sessions WHERE expires_at <= now()
    ORDER BY expires_at LIMIT 5000 FOR UPDATE SKIP LOCKED)`);
}
