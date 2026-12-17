import { and, inArray, isNull } from "drizzle-orm";
import type { db } from "../db/index.js";
import { nodes } from "../db/schema.js";
import { currentHealth, validMultiplier, type HealthPolicy } from "../health/current.js";
import type { HealthStatus } from "../health/types.js";

export const SUMMARY_SCOPE = "status.summary.read";
export const SUMMARY_POLICY_VERSION = 1;

// Server-side only. Bind the reader to the authenticated credential (or an
// admin preview). Resolve the issuer's current access independently of the
// stored grant, limited to the requested UIDs. Never accept this from a client.
export type SummaryAccess = {
  grant: {
    id: string;
    issuerId: string;
    scope: string;
    state: "active" | "revoked" | "suspended";
    policyVersion: number;
    expiresAtMs: number;
    nodeUids: readonly string[];
  };
  issuer: { id: string; readableUids: ReadonlySet<string> } | null;
};

type Summary = Record<HealthStatus | "unmonitored" | "maintenance", number>;
type Result = { ok: true; summary: Summary } |
  { ok: false; reason: "unauthorized" | "forbidden" | "unavailable" };

const unauthorized = { ok: false, reason: "unauthorized" } as const;
const forbidden = { ok: false, reason: "forbidden" } as const;
const unavailable = { ok: false, reason: "unavailable" } as const;
export const uidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function authorize(access: SummaryAccess | null, now: number) {
  if (!Number.isSafeInteger(now)) return unavailable;
  if (!access) return unauthorized;
  const { grant, issuer } = access;
  if (!grant.id || grant.state !== "active" || !Number.isSafeInteger(grant.expiresAtMs) ||
      grant.expiresAtMs <= now) return unauthorized;
  if (grant.scope !== SUMMARY_SCOPE || grant.policyVersion !== SUMMARY_POLICY_VERSION ||
      !issuer?.id || issuer.id !== grant.issuerId || !Array.isArray(grant.nodeUids) ||
      !grant.nodeUids.length) return forbidden;

  const uids = new Set<string>();
  for (const uid of grant.nodeUids) {
    if (typeof uid !== "string" || !uidPattern.test(uid) || uids.has(uid) ||
        !issuer.readableUids.has(uid)) return forbidden;
    uids.add(uid);
  }
  // Snapshot values, including the set, before yielding to the database.
  return { ok: true, id: grant.id, issuerId: issuer.id, expiresAtMs: grant.expiresAtMs, uids } as const;
}

// Both access reads must see committed changes. Do not cache the first
// decision or run the second read on a repeatable-read snapshot of the first.
export async function readStatusSummary(
  database: Pick<typeof db, "select">,
  readAccess: () => Promise<SummaryAccess | null>,
  policy: HealthPolicy,
  clock: () => number = Date.now,
): Promise<Result> {
  try {
    const access = await readAccess();
    const now = clock();
    const before = authorize(access, now);
    if (!before.ok) return before;
    if (typeof policy.enabled !== "boolean" || !Number.isSafeInteger(policy.intervalMs) ||
        policy.intervalMs <= 0 || !validMultiplier(policy.freshnessMultiplier)) return unavailable;

    const rows = await database.select({ uid: nodes.uid, meta: nodes.meta })
      .from(nodes).where(and(inArray(nodes.uid, [...before.uids]), isNull(nodes.archivedAt)));

    // Never publish a partial aggregate, even if a node disappeared between
    // the policy lookup and the query. Check membership before reading meta.
    const remaining = new Set(before.uids);
    for (const row of rows) {
      if (!remaining.delete(row.uid)) return unavailable;
    }
    if (remaining.size) return forbidden;

    const summary: Summary = { ok: 0, warn: 0, err: 0, unknown: 0, unmonitored: 0, maintenance: 0 };
    for (const { meta } of rows) {
      const health = currentHealth(meta, policy, now);
      // Match inventoryTone: any current secondary failure counts once.
      const status = health.extraFailures.length ? "err" : health.status;
      if (typeof status !== "string" || !Object.hasOwn(summary, status)) return unavailable;
      summary[status]++;
    }

    const after = authorize(await readAccess(), clock());
    if (!after.ok) return after;
    if (before.id !== after.id || before.issuerId !== after.issuerId ||
        before.expiresAtMs !== after.expiresAtMs || before.uids.size !== after.uids.size ||
        [...before.uids].some(uid => !after.uids.has(uid))) return forbidden;
    return { ok: true, summary };
  } catch {
    // Database and policy errors can contain identifiers and raw SQL.
    return unavailable;
  }
}
