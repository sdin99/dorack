import { randomBytes } from "node:crypto";
import { and, count, eq, gt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { mcpConnections as grants, mcpSessions as sessions } from "../db/schema.js";
import { accessFor, eligible, mcpSessionDigest, type McpPeer } from "./mcp-reads.js";
import { summaryState } from "./summary-control.js";

const denied = { status: 403 } as const;
const unavailable = { status: 503 } as const;
const sessionLimit = 12;

// Authenticated TLS peers only. Never register, change or resume a grant
// during a session request. The issuer and target checks precede the final
// locks in the same order as summary reads and explicit recovery.
export async function issueMcpSession(peer: McpPeer) {
  try {
    if (!peer.isOpen() || !Number.isSafeInteger(peer.expiresAtMs) || peer.expiresAtMs <= Date.now() ||
        !/^[a-f0-9]{64}$/.test(peer.peerHash) || !/^[a-f0-9]{64}$/.test(peer.leafHash)) return denied;
    const result = await db.transaction(async tx => {
      const { stopGeneration: generation } = await summaryState(tx);
      const condition = and(eligible, eq(grants.peerHash, peer.peerHash), eq(grants.approvedGeneration, generation));
      const [initial] = await tx.select().from(grants).where(condition);
      if (!initial) return denied;
      const { issuer } = await accessFor(tx, initial);
      if (issuer?.readableUids.size !== initial.nodeUids.length) return denied;

      const [g] = await tx.select().from(grants).where(and(condition,
        eq(grants.id, initial.id), eq(grants.revision, initial.revision))).for("update");
      if (!g) return denied;
      // Serialize only this peer's issuances across replicas. Read slots
      // are counted separately and survive session changes.
      const [recent] = await tx.select({ n: count() }).from(sessions).where(and(
        eq(sessions.connectionId, g.id), gt(sessions.issuedAt, sql`clock_timestamp() - interval '60 seconds'`)));
      if (recent.n >= sessionLimit) return { status: 429 } as const;
      if (!peer.isOpen()) return unavailable;
      const token = "dorack_mcp_" + randomBytes(32).toString("base64url");
      const tokenHash = mcpSessionDigest(peer.leafHash, token);
      const deadline = new Date(Math.min(peer.expiresAtMs, g.expiresAt.getTime()));
      // A single database timestamp also satisfies the five-minute CHECK
      // when the process and the database clocks are slightly different.
      const [row] = await tx.insert(sessions).values({
        connectionId: g.id, revision: g.revision, generation, tokenHash,
        issuedAt: sql`statement_timestamp()`,
        expiresAt: sql`least(statement_timestamp() + interval '5 minutes', ${deadline.toISOString()}::timestamptz)`,
      }).returning({ expiresAt: sessions.expiresAt });
      const control = await summaryState(tx, "share");
      const [live] = await tx.select({ id: sessions.connectionId }).from(sessions)
        .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, sql`clock_timestamp()`)));
      if (!live || control.stopGeneration !== generation || !peer.isOpen()) throw new Error("Session invalidated");
      return { status: 200, token, expiresAt: row.expiresAt, count: g.nodeUids.length,
        revision: g.revision, generation } as const;
    });
    if (result.status !== 200) return result;
    const expiresInMs = Math.min(300_000, result.expiresAt.getTime() - Date.now());
    if (expiresInMs <= 0 || !peer.isOpen()) return unavailable;
    const { token, revision, generation } = result;
    return { status: 200, session: { token, expiresInMs, count: result.count, revision, generation } } as const;
  } catch {
    // Includes stop races after insertion and indeterminate commits.
    return unavailable;
  }
}
