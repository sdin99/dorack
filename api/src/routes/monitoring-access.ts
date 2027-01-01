// What an AI connection may read of the monitoring: seen, changed and turned
// off by whoever made the connection. Changing it takes the password again
// (ai-connections.ts).

import { sql } from "drizzle-orm";
import { hasUsage } from "../agents/policy.js";
import { db } from "../db/index.js";
import { nodes } from "../db/schema.js";
import { checkKeys } from "../health/current.js";
import { lockSessionOwner } from "../lib/session.js";
import type { Tx } from "../lib/software-links.js";
import { uidPattern } from "../lib/status-summary.js";
import { zoneOf } from "../lib/time-zone.js";
import { record } from "../runbooks/excerpt.js";
import { activeLink, ids, type ActiveLink, verifyWatch } from "../runbooks/policy.js";
import type { WatchPolicy } from "../usage/ai-view.js";
import { MONITORING_TOOLS } from "../usage/mcp.js";
import { adoptZone, reportsSoon } from "../usage/reports.js";

/** The nodes there is something to read about: servers with readings, and whatever else is checked. */
async function watched(tx: Tx, uids: string[]) {
  const allowed = new Set(uids), rows = await tx.select({ uid: nodes.uid, name: nodes.name, meta: nodes.meta, archived: nodes.archivedAt }).from(nodes).orderBy(nodes.name, nodes.uid);
  return rows.filter(node => !node.archived && allowed.has(node.uid)).flatMap(({ uid, name, meta }) => {
    const server = hasUsage(meta.probe);
    return server || checkKeys(meta).length ? [{ uid, name, server }] : [];
  });
}

function parseWatch(input: unknown, there: string[]): WatchPolicy | null {
  if (!record(input)) return null;
  const { usage, events, processes, uids } = input, known = new Set(there);
  if (typeof usage !== "boolean" || typeof events !== "boolean" || typeof processes !== "boolean" || !usage && !events ||
      !ids(uids) || !uids.length || uids.some(uid => !known.has(uid))) return null;
  return { usage, events, processes, uids: [...uids].sort() };
}

/** What a new connection may read from the start. Without anything to read about it is nothing yet. */
export async function firstWatch(tx: Tx, uids: string[], { usage, events, zone }: { usage: boolean; events: boolean; zone: unknown }): Promise<WatchPolicy | null> {
  const there = usage || events ? (await watched(tx, uids)).map(node => node.uid) : [], known = zoneOf(zone);
  if (!there.length) return null;
  if (known) await adoptZone(tx, known);
  return { usage, events, processes: false, uids: there.sort() };
}

export async function manageMonitoring(action: string, body: Record<string, unknown>, owner: string, cookie: string, live: boolean) {
  const result = await db.transaction(async tx => {
    if (await lockSessionOwner(tx, cookie) !== owner) return null;
    if (body.id === undefined) {
      // A look at it before anything is connected.
      if (action !== "monitoring") return null;
      const all = await tx.select({ uid: nodes.uid }).from(nodes);
      return { revision: "preview", policy: null, active: false, direct: false, reads: { count: 0, latest: [] }, nodes: await watched(tx, all.map(node => node.uid)) };
    }
    const id = body.id;
    if (typeof id !== "string" || !uidPattern.test(id)) return null;
    const [link] = await tx.execute<ActiveLink>(sql`SELECT g.id, g.node_uids AS uids, l.generation, l.book_policy AS policy, l.watch_policy AS watch, l.watch_revision AS "watchRevision"
      FROM auth.mcp_connections g JOIN auth.ai_links l ON l.connection_id=g.id WHERE g.id=${id} AND g.issuer_id=${owner} AND l.books FOR UPDATE OF g,l`);
    if (!link) return null;
    const who = { owner, id }, there = await watched(tx, link.uids);
    if (action === "monitoring") {
      const names = sql`ARRAY[${sql.join(MONITORING_TOOLS.map(name => sql`${name}`), sql`, `)}]::text[]`;
      const [total] = await tx.execute<{ count: number }>(sql`SELECT count(*)::int AS count FROM auth.ai_book_calls WHERE connection_id=${id} AND tool = ANY(${names})`);
      const latest = await tx.execute<{ tool: string; at: string }>(sql`SELECT tool, at FROM auth.ai_book_calls WHERE connection_id=${id} AND tool = ANY(${names}) ORDER BY at DESC LIMIT 20`);
      return { revision: link.watchRevision, policy: link.watch, active: live && !!await activeLink(tx, who, false),
        // Something hidden in a name could then change a runbook as well.
        direct: link.policy?.create === "direct" || link.policy?.edit === "direct", reads: { count: total.count, latest: [...latest] }, nodes: there };
    }
    if (link.watchRevision !== body.revision) return null;
    if (action === "monitoring-off") {
      await tx.execute(sql`UPDATE auth.ai_links SET watch_policy=NULL, watch_revision=gen_random_uuid() WHERE connection_id=${id}`);
      return { ok: true };
    }
    const policy = action === "monitoring-apply" ? parseWatch(body.policy, there.map(node => node.uid)) : null;
    if (!policy || !live || !await activeLink(tx, who, false)) return null;
    await verifyWatch(tx, link, who);
    await tx.execute(sql`UPDATE auth.ai_links SET watch_policy=${JSON.stringify(policy)}::jsonb, watch_revision=gen_random_uuid() WHERE connection_id=${id}`);
    // The days it is told about are the ones of whoever allows it, unless they are known already.
    const zone = zoneOf(body.zone);
    if (zone) await adoptZone(tx, zone);
    return { ok: true, zone };
  });
  if (result && "zone" in result && result.zone) reportsSoon();
  return result && ("ok" in result ? { ok: true } : result);
}
