import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { summaryKeys as keys } from "../db/schema.js";

type Event = { at: number; reason: string; count: number };
const pageSize = 30;

export async function summaryActivity(id: string, issuerId: string, filter: string, before: number) {
  const [key] = await db.select({
    issued: keys.issuedAt, enabled: keys.externalAllowedAt,
    suspended: keys.suspendedAt, revoked: keys.revokedAt,
  }).from(keys).where(and(eq(keys.id, id), eq(keys.issuerId, issuerId), isNotNull(keys.issuedAt)));
  if (!key) return null;

  const since = Date.now() - 30 * 86_400_000;
  const items: Event[] = [];
  // Key timestamps also cover events before 04-C and revocations during
  // audit outages. Don't count permission changes as successful reads.
  if (filter === "all" || filter === "management") {
    for (const [reason, date] of Object.entries(key)) {
      if (date && date.getTime() >= since && date.getTime() < before) {
        items.push({ at: date.getTime(), reason, count: 1 });
      }
    }
  }
  if (filter !== "management") {
    const condition = filter === "allowed" ? sql`reason = 'ok'` :
      filter === "denied" ? sql`reason <> 'ok'` : sql`true`;
    const reads = await db.execute<{ at: string; reason: string; count: number }>(sql`
      SELECT floor(extract(epoch FROM max(occurred_at)) * 1000)::bigint AS at,
        reason, sum(attempts)::int AS count
      FROM auth.summary_reads
      WHERE key_id = ${id} AND operation = 'read' AND ${condition}
        AND occurred_at >= ${new Date(since).toISOString()}::timestamptz
        AND occurred_at < ${new Date(before).toISOString()}::timestamptz
      GROUP BY date_trunc('minute', occurred_at), reason
      ORDER BY max(occurred_at) DESC, reason LIMIT ${pageSize + 1}`);
    for (const r of reads) items.push({ at: Number(r.at), reason: r.reason, count: r.count });
  }
  items.sort((a, b) => b.at - a.at);
  // Never split a minute across two pages, even when multiple reasons tie.
  if (items.length <= pageSize) return { items, before: null };
  const cursor = Math.floor(items[pageSize].at / 60_000) * 60_000 + 60_000;
  return { items: items.filter(e => e.at >= cursor), before: cursor };
}
