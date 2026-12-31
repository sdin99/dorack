import { createHmac } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { nodes, users } from "../db/schema.js";
import { env } from "./env.js";
import type { Tx } from "./software-links.js";
import type { SummaryAccess } from "./status-summary.js";

export const SUMMARY_PREFIX = "dorack_summary_";
export const summaryDigest = (value: string) => createHmac("sha256", env.AUTH_SECRET).update(value).digest("hex");

// An admin can read every active node, and only an admin makes a grant. Whoever
// is none any more has none that work. Lock only the grant's
// snapshot, in stable order, before the final key update.
export async function summaryAccess(tx: Tx, grant: SummaryAccess["grant"]): Promise<SummaryAccess> {
  const [issuer] = await tx.select({ id: users.id }).from(users)
    .where(and(eq(users.id, grant.issuerId), eq(users.role, "admin"), isNull(users.suspendedAt))).for("share");
  if (!issuer) return { grant, issuer: null };
  const rows = await tx.select({ uid: nodes.uid }).from(nodes)
    .where(and(isNull(nodes.archivedAt), inArray(nodes.uid, [...grant.nodeUids])))
    .orderBy(nodes.uid).for("share");
  return { grant, issuer: { id: issuer.id, readableUids: new Set(rows.map(r => r.uid)) } };
}
