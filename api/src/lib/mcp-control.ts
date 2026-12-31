// Service functions for already registered connections. Not mounted on
// any route. A future management UI must also enforce its origin/CSRF gate.
import { timingSafeEqual } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { mcpConnections as grants, mcpActions } from "../db/schema.js";
import { accessFor, approvedLeaf, eligible } from "./mcp-reads.js";
import { summaryDigest } from "./summary-access.js";
import { summaryState } from "./summary-control.js";
import { lockSessionOwner } from "./session.js";
import { uidPattern } from "./status-summary.js";
import type { Tx } from "./software-links.js";

type Action = "pause" | "revoke" | "resume";
type Review = { until: number; proof: string };
const lifetime = 600_000;

async function log(tx: Tx, connectionId: string, actorId: string, revision: number, action: Action) {
  await tx.insert(mcpActions).values({ connectionId, actorId, revision, action });
}

/** Any admin may stop one. To let it go on is up to whoever made it. */
export async function stopMcpConnection(session: string, id: string, action: "pause" | "revoke") {
  if (!uidPattern.test(id) || (action !== "pause" && action !== "revoke")) return false;
  return db.transaction(async tx => {
    const actor = await lockSessionOwner(tx, session);
    if (!actor) return false;
    const [row] = await tx.update(grants).set(action === "pause"
      ? { approvedGeneration: null, revision: sql`${grants.revision} + 1` }
      : { revokedAt: sql`clock_timestamp()` })
      .where(and(eq(grants.id, id), isNull(grants.revokedAt)))
      .returning({ revision: grants.revision });
    if (!row) return false;
    await log(tx, id, actor, row.revision, action);
    return true;
  });
}

async function review(session: string, id: string, confirmation?: Review) {
  if (!uidPattern.test(id)) return null;
  return db.transaction(async tx => {
    const actor = await lockSessionOwner(tx, session);
    if (!actor) return null;
    const condition = and(eq(grants.id, id), eq(grants.issuerId, actor), eligible);
    const [initial] = await tx.select().from(grants).where(condition);
    if (!initial) return null;
    const { issuer } = await accessFor(tx, initial);
    if (issuer?.readableUids.size !== initial.nodeUids.length) return null;
    const [row] = await tx.select({ grant: grants, leafHash: approvedLeaf }).from(grants)
      .where(condition).for("update");
    const g = row?.grant;
    if (!g || initial.revision !== g.revision) return null;
    const { stopGeneration } = await summaryState(tx, "share");
    if (g.approvedGeneration === stopGeneration) return null;
    const now = Date.now();
    const until = confirmation ? confirmation.until : Math.min(now + lifetime, g.expiresAt.getTime());
    if (!Number.isSafeInteger(until) || until <= now || until > now + lifetime) return null;
    const proof = summaryDigest(JSON.stringify(["mcp-resume", session, actor, g.id, g.peerHash, row.leafHash, g.scope,
      g.policyVersion, g.nodeUids, g.expiresAt, g.revision, stopGeneration, until]));
    if (!confirmation) return { proof, until, count: g.nodeUids.length, expiresAt: g.expiresAt };
    if (!/^[a-f0-9]{64}$/.test(confirmation.proof) ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(confirmation.proof))) return null;
    const [updated] = await tx.update(grants).set({ approvedGeneration: stopGeneration })
      .where(and(condition, eq(grants.revision, g.revision))).returning({ revision: grants.revision });
    if (!updated) return null;
    await log(tx, id, actor, updated.revision, "resume");
    return true;
  });
}

export async function previewMcpResume(session: string, id: string) {
  const result = await review(session, id);
  return result && typeof result === "object" ? result : null;
}

export async function resumeMcpConnection(session: string, id: string, confirmation: Review) {
  return !!confirmation && await review(session, id, confirmation) === true;
}
