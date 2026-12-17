import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { summaryKeys as keys, summaryReads } from "../db/schema.js";
import { collectorPolicy } from "./node-write.js";
import { summaryAccess, summaryDigest } from "./summary-access.js";
import { stillOpen } from "./summary-control.js";
import { readStatusSummary, SUMMARY_POLICY_VERSION, SUMMARY_SCOPE } from "./status-summary.js";
import type { Tx } from "./software-links.js";

type Actor = { id: string; policyVersion: number };
type Denial = "invalid" | "unauthorized" | "inactive" | "not_enabled" |
  "forbidden" | "rate_limited" | "unavailable";

// Never store credentials, identifiers from the caller, or request/response data.
// The primary key identifies an individual success or the first denial in a bucket.
export async function recordDenial(tx: Pick<Tx, "execute">, reason: Denial, key?: Actor) {
  await tx.execute(sql`
    INSERT INTO auth.summary_reads (key_id, policy_version, reason, occurred_at, minute)
    VALUES (${key?.id ?? null}, ${key?.policyVersion ?? null}, ${reason},
      statement_timestamp(), date_trunc('minute', statement_timestamp()))
    ON CONFLICT (key_id, reason, minute) WHERE minute IS NOT NULL
    DO UPDATE SET attempts = summary_reads.attempts + 1,
      occurred_at = greatest(summary_reads.occurred_at, excluded.occurred_at)`);
}

export async function pruneSummaryReads() {
  await db.execute(sql`
    DELETE FROM auth.summary_reads WHERE request_id IN (
      SELECT request_id FROM auth.summary_reads
      WHERE occurred_at < now() - interval '30 days'
      ORDER BY occurred_at LIMIT 5000 FOR UPDATE SKIP LOCKED
    )`);
}

export const SUMMARY_READ_LIMIT = 6;
const clock = sql`clock_timestamp()`;
const live = and(isNotNull(keys.issuedAt), isNull(keys.revokedAt), isNull(keys.suspendedAt),
  gt(keys.expiresAt, clock));
const allowed = and(live, isNotNull(keys.externalAllowedAt), eq(keys.scope, SUMMARY_SCOPE),
  eq(keys.policyVersion, SUMMARY_POLICY_VERSION));

// Commit a slot before aggregation. The short row lock serializes reservations
// across replicas but is released before taking any node locks.
async function reserve(hash: string) {
  return db.transaction(async tx => {
    const [row] = await tx.select({
      id: keys.id, policyVersion: keys.policyVersion, scope: keys.scope, expiresAt: keys.expiresAt,
      externalAllowedAt: keys.externalAllowedAt, attemptTimes: keys.attemptTimes,
      suspendedAt: keys.suspendedAt, revokedAt: keys.revokedAt,
    }).from(keys).where(and(eq(keys.keyHash, hash), isNotNull(keys.issuedAt))).for("update");
    if (!row) {
      await recordDenial(tx, "unauthorized");
      return { status: 401 } as const;
    }
    // Sample database time after any wait for the lock.
    const [stamp] = await tx.execute<{ ms: string }>(sql`
      SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms`);
    const now = Number(stamp.ms);
    if (!Number.isSafeInteger(now)) throw new Error("Invalid database clock");
    if (row.suspendedAt || row.revokedAt || row.expiresAt.getTime() <= now) {
      await recordDenial(tx, "inactive", row);
      return { status: 401 } as const;
    }
    if (!row.externalAllowedAt || row.scope !== SUMMARY_SCOPE || row.policyVersion !== SUMMARY_POLICY_VERSION) {
      await recordDenial(tx, row.externalAllowedAt ? "forbidden" : "not_enabled", row);
      return { status: 403 } as const;
    }
    if (!row.attemptTimes.every(Number.isSafeInteger)) throw new Error("Invalid quota state");
    const recent = row.attemptTimes.filter(t => t > now - 60_000);
    if (recent.length >= SUMMARY_READ_LIMIT) {
      await recordDenial(tx, "rate_limited", row);
      return { status: 429, retryAfter: Math.ceil((Math.min(...recent) + 60_000 - now) / 1000) } as const;
    }
    await tx.update(keys).set({ attemptTimes: [...recent, now] }).where(eq(keys.id, row.id));
    return { status: 200, id: row.id, policyVersion: row.policyVersion } as const;
  });
}

export async function externalSummary(token: string, revision: number) {
  const hash = summaryDigest(token);
  const slot = await reserve(hash);
  if (slot.status !== 200) return slot;

  return db.transaction(async tx => {
    const condition = and(eq(keys.id, slot.id), eq(keys.keyHash, hash), allowed);
    const loadGrant = async () => {
      const [row] = await tx.select({
        id: keys.id, issuerId: keys.issuerId, scope: keys.scope, policyVersion: keys.policyVersion,
        nodeUids: keys.nodeUids, expiresAt: keys.expiresAt,
      }).from(keys).where(condition);
      return row;
    };
    const first = await loadGrant();
    if (!first) {
      await recordDenial(tx, "inactive", slot);
      return { status: 401 } as const;
    }
    let initial = true;
    const result = await readStatusSummary(tx, async () => {
      const grant = initial ? first : await loadGrant();
      initial = false;
      if (!grant) return null;
      return summaryAccess(tx, { ...grant, state: "active", expiresAtMs: grant.expiresAt.getTime() });
    }, collectorPolicy);
    if (!result.ok) {
      await recordDenial(tx, result.reason, slot);
      const status = result.reason === "forbidden" ? 403 : result.reason === "unauthorized" ? 401 : 503;
      return { status } as const;
    }

    if (!await stillOpen(tx, revision)) return { status: 404 } as const;
    // A revoke may have committed after the second read. This conditional
    // update is the decision point and must commit with the audit insert.
    const [updated] = await tx.update(keys).set({ lastUsedAt: clock }).where(and(condition,
      eq(keys.issuerId, first.issuerId), eq(keys.nodeUids, first.nodeUids),
      eq(keys.expiresAt, first.expiresAt),
    )).returning({ id: keys.id });
    if (!updated) {
      await recordDenial(tx, "inactive", slot);
      return { status: 401 } as const;
    }
    await tx.insert(summaryReads).values({
      keyId: slot.id, policyVersion: slot.policyVersion, reason: "ok", occurredAt: clock,
    });
    return { status: 200, summary: result.summary } as const;
  });
}
