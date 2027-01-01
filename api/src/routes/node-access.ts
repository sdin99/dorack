// What an AI connection may change of the nodes, and what a person does with
// its requests: allow, approve, turn down, undo. Changing the permission takes
// the password again (ai-connections.ts).

import { sql } from "drizzle-orm";
import { agentAddress } from "../agents/command.js";
import { carryOut, continueWithAgents, endedBy, expireOld, Outdated, undo, type Row } from "../ai-nodes/changes.js";
import { isIp, isText, KINDS, takesIp, TYPES, typeOf, type Kind, type Mode, type NewNode, type NodePolicy } from "../ai-nodes/rules.js";
import { db } from "../db/index.js";
import { nodes } from "../db/schema.js";
import { emitEvent } from "../events.js";
import { linkFrom } from "../lib/client-label.js";
import { lockTopology } from "../lib/node-lifecycle.js";
import { lockSessionOwner } from "../lib/session.js";
import type { Tx } from "../lib/software-links.js";
import { uidPattern } from "../lib/status-summary.js";
import { record } from "../runbooks/excerpt.js";
import { activeLink, ids, verifyNodes, type ActiveLink } from "../runbooks/policy.js";

const isMode = (value: unknown): value is Mode => value === "off" || value === "propose" || value === "direct";
export function parseNodePolicy(input: unknown, there: Iterable<string>): NodePolicy | null {
  if (!record(input) || !KINDS.every(kind => isMode(input[kind])) || KINDS.every(kind => input[kind] === "off")) return null;
  const { ip, uids, install_options: options } = input, known = new Set(there);
  if (typeof ip !== "boolean" || !ids(uids) || uids.some(uid => !known.has(uid)) || !record(options)) return null;
  // Without a node there is nothing to change, unless it may add some.
  if (!uids.length && input.create === "off") return null;
  const { url, docker, processes, updates } = options, address = typeof url === "string" && url ? agentAddress(url) : null;
  if (typeof url !== "string" || url && !address || !address && input.install === "direct" || [docker, processes, updates].some(on => typeof on !== "boolean")) return null;
  const { create, edit, delete: remove, install } = input as Record<Kind, Mode>;
  return { create, edit, delete: remove, install, ip, uids: [...uids].sort(), install_options: { url: address?.url ?? "", docker: docker as boolean, processes: processes as boolean, updates: updates as boolean } };
}

type Group = { id: string; kind: Kind; state: Row["state"]; direct: boolean; at: string; items: { name: string; uid: string | null; change: unknown; before: unknown }[]; undo: boolean };
/** The latest first, and what belongs to one request together. */
async function historyOf(tx: Tx, id: string) {
  const rows = await tx.execute<Row>(sql`SELECT * FROM inventory.ai_changes WHERE connection_id=${id} ORDER BY coalesce(decided_at, created_at) DESC, position LIMIT 300`), groups = new Map<string, Group>();
  const keyOf = (row: Row) => [row.request_hash, row.kind, row.state].join();
  for (const row of rows) if (!groups.has(keyOf(row))) groups.set(keyOf(row), { id: row.id, kind: row.kind, state: row.state, direct: row.direct, at: row.decided_at ?? row.created_at, items: [], undo: row.state === "applied" && row.kind !== "install" });
  for (const row of [...rows].sort((a, b) => a.position - b.position)) {
    groups.get(keyOf(row))!.items.push({ name: row.name, uid: row.node_uid, change: row.change, before: row.kind === "delete" ? { links: (row.before?.links as unknown[] | undefined)?.length ?? 0 } : row.before });
  }
  // The names of places, also of those that are in the archive by now.
  const places = [...new Set(rows.flatMap(row => [row.change.parent, row.kind === "edit" ? row.before?.parent : null]).filter(uid => typeof uid === "string"))];
  const names = places.length ? await tx.execute<{ uid: string; name: string }>(sql`SELECT uid, name FROM inventory.nodes WHERE uid IN (${sql.join(places.map(uid => sql`${uid}::uuid`), sql`, `)})`) : [];
  return { history: [...groups.values()].slice(0, 50), names: Object.fromEntries(names.map(one => [one.uid, one.name])) };
}

export async function manageNodes(action: string, body: Record<string, unknown>, owner: string, cookie: string, live: boolean) {
  const result = await db.transaction(async tx => {
    if (await lockSessionOwner(tx, cookie) !== owner) return null;
    const all = (await tx.select({ uid: nodes.uid, name: nodes.name, type: nodes.type, archived: nodes.archivedAt }).from(nodes).orderBy(nodes.name, nodes.uid)).filter(node => !node.archived).map(({ archived: _, ...node }) => ({ ...node, type: typeOf(node.type) }));
    if (body.id === undefined) {
      // A look at it before anything is connected.
      return action === "nodes" ? { revision: "preview", policy: null, active: false, nodes: all, added: [], history: [], names: {} } : null;
    }
    const id = body.id;
    if (typeof id !== "string" || !uidPattern.test(id)) return null;
    if (action === "nodes-undo") await lockTopology(tx);
    const [link] = await tx.execute<ActiveLink>(sql`SELECT g.id, g.node_uids AS uids, l.generation, l.node_policy AS nodes, l.node_revision AS "nodeRevision"
      FROM auth.mcp_connections g JOIN auth.ai_links l ON l.connection_id=g.id WHERE g.id=${id} AND g.issuer_id=${owner} AND l.books FOR UPDATE OF g,l`);
    if (!link) return null;
    const who = { owner, id }, known = new Set(link.uids), there = all.filter(node => known.has(node.uid));
    if (action === "nodes") {
      await expireOld(tx);
      const own = new Set((await tx.execute<{ uid: string }>(sql`SELECT node_uid AS uid FROM inventory.ai_changes WHERE connection_id=${id} AND kind='create' AND state='applied'`)).map(row => row.uid));
      return { revision: link.nodeRevision, policy: link.nodes, active: live && !!await activeLink(tx, who, false), nodes: there, added: all.filter(node => own.has(node.uid)), ...await historyOf(tx, id) };
    }
    if (action === "nodes-undo") {
      if (typeof body.change !== "string" || !uidPattern.test(body.change)) return null;
      const rows = await tx.execute<Row>(sql`SELECT a.* FROM inventory.ai_changes a JOIN inventory.ai_changes one ON one.id=${body.change} AND one.connection_id=a.connection_id AND one.request_hash=a.request_hash AND one.kind=a.kind
        WHERE a.connection_id=${id} AND a.state='applied' AND a.kind<>'install' ORDER BY a.position FOR UPDATE OF a`);
      if (!rows.length) return null;
      await undo(tx, [...rows]);
      return { ok: true, changed: true };
    }
    if (link.nodeRevision !== body.revision) return null;
    if (action === "nodes-off") {
      await tx.execute(sql`UPDATE auth.ai_links SET node_policy=NULL, node_revision=gen_random_uuid() WHERE connection_id=${id}`);
    } else {
      const policy = action === "nodes-apply" ? parseNodePolicy(body.policy, there.map(node => node.uid)) : null;
      if (!policy || !live || !await activeLink(tx, who, false)) return null;
      await verifyNodes(tx, link, who);
      await tx.execute(sql`UPDATE auth.ai_links SET node_policy=${JSON.stringify(policy)}::jsonb, node_revision=gen_random_uuid() WHERE connection_id=${id}`);
    }
    // Its open requests may be over with that.
    await expireOld(tx);
    return { ok: true };
  });
  if (result && "ok" in result) tell("changed" in result);
  return result && ("ok" in result ? { ok: true } : result);
}
function tell(inventory: boolean) {
  if (inventory) emitEvent({ type: "inventory.changed" });
  emitEvent({ type: "ai.changed" });
}

export interface OpenChange { id: string; connection: string; app: string; request: string; position: number; kind: Kind; state: "pending" | "waiting"; byPerson: boolean; uid: string | null; name: string; change: Record<string, unknown>; before: Record<string, unknown> | null; ends?: number; at: string }
/** For the bell: what waits for this person, and what happened without anybody. */
export async function changesFor(owner: string, label: (uri: string) => string) {
  return db.transaction(async tx => {
    await expireOld(tx);
    const open = await tx.execute<Row & { uri: string }>(sql`SELECT a.*, ${linkFrom} AS uri FROM inventory.ai_changes a JOIN auth.mcp_connections g ON g.id=a.connection_id JOIN auth.ai_links l ON l.connection_id=g.id
      WHERE g.issuer_id=${owner} AND a.state IN ('pending','waiting') ORDER BY a.created_at, a.position LIMIT 500`);
    const ends = new Map<string, number>();
    for (const connection of new Set(open.map(row => row.connection_id))) {
      for (const [uid, count] of await endedBy(tx, connection, open.flatMap(row => row.kind === "delete" && row.connection_id === connection && row.node_uid || []))) ends.set(connection + uid, count);
    }
    const news = await tx.execute<{ id: string; connection: string; uri: string; kind: Kind; at: string; names: string[] }>(sql`SELECT min(a.id::text) AS id, a.connection_id AS connection, ${linkFrom} AS uri, a.kind, max(a.decided_at) AS at, array_agg(a.name ORDER BY a.position) AS names
      FROM inventory.ai_changes a JOIN auth.mcp_connections g ON g.id=a.connection_id JOIN auth.ai_links l ON l.connection_id=g.id
      WHERE g.issuer_id=${owner} AND a.state='applied' AND a.direct AND a.decided_at > clock_timestamp() - interval '7 days' GROUP BY a.connection_id, a.request_hash, a.kind, l.name, l.redirect_uri ORDER BY at DESC LIMIT 5`);
    return { open: open.map((row): OpenChange => ({ id: row.id, connection: row.connection_id, app: label(row.uri), request: row.request_hash, position: row.position, kind: row.kind, state: row.state as OpenChange["state"], byPerson: row.by_person,
      uid: row.node_uid, name: row.name, change: row.change, before: row.before, ends: row.kind === "delete" ? ends.get(row.connection_id + row.node_uid) : undefined, at: row.created_at })), news: news.map(({ uri, ...one }) => ({ ...one, app: label(uri) })) };
  });
}

/** What a person corrected in a proposed node. Only for one that is added. */
function corrected(row: Row, set: unknown): NewNode | null {
  const now = row.change as unknown as NewNode;
  if (set === undefined) return now;
  if (!record(set) || row.kind !== "create") return null;
  const { name = now.name, type = now.type, ip = now.ip ?? "", parent } = set;
  if (!isText(name, 200) || typeof type !== "string" || !TYPES.includes(type) || typeof ip !== "string" || ip && (!isIp(ip) || !takesIp(type)) || parent !== undefined && parent !== null && (typeof parent !== "string" || !uidPattern.test(parent))) return null;
  return { name, type, tags: now.tags, ...(ip && { ip }), ...(parent === undefined ? { parent: now.parent, parentAt: now.parentAt, place: now.place } : { parent }) };
}

export async function decideChanges(body: Record<string, unknown>, owner: string, cookie: string): Promise<{ ok: true } | "invalid" | "changed"> {
  const { apply = [], reject = [], agents = false } = body;
  if (!Array.isArray(apply) || !ids(reject) || typeof agents !== "boolean" || apply.length > 500 || !apply.every(record)) return "invalid";
  const chosen = apply.map(one => one.id), all = [...chosen, ...reject];
  if (!all.length || !ids(all)) return "invalid";
  const list = sql.join(all.map(id => sql`${id}::uuid`), sql`, `);
  try {
    const result = await db.transaction(async tx => {
      if (await lockSessionOwner(tx, cookie) !== owner) return "invalid" as const;
      if (apply.length) await lockTopology(tx);
      await tx.execute(sql`SELECT 1 FROM auth.mcp_connections g JOIN auth.ai_links l ON l.connection_id=g.id WHERE g.issuer_id=${owner} AND g.id IN (SELECT connection_id FROM inventory.ai_changes WHERE id IN (${list})) ORDER BY g.id FOR UPDATE OF g,l`);
      await expireOld(tx);
      const rows = await tx.execute<Row>(sql`SELECT a.* FROM inventory.ai_changes a JOIN auth.mcp_connections g ON g.id=a.connection_id WHERE g.issuer_id=${owner} AND a.id IN (${list}) AND a.state IN ('pending','waiting') ORDER BY a.created_at, a.position FOR UPDATE OF a`);
      if (rows.length !== all.length) return "changed" as const;
      const no = new Set(reject), approved = rows.filter(row => !no.has(row.id));
      // An agent is installed on its server, there is nothing to approve about it.
      if (approved.some(row => row.kind === "install")) return "invalid" as const;
      for (const row of approved) {
        const change = row.kind === "create" ? corrected(row, apply.find(one => one.id === row.id)!.set) : row.change;
        if (!change) return "invalid" as const;
        row.change = { ...change };
      }
      if (no.size) await tx.execute(sql`UPDATE inventory.ai_changes SET state='rejected', decided_at=clock_timestamp() WHERE id IN (${sql.join(reject.map(id => sql`${id}::uuid`), sql`, `)})`);
      if (approved.length) {
        await carryOut(tx, approved);
        if (agents) await continueWithAgents(tx, [...await tx.execute<Row>(sql`SELECT * FROM inventory.ai_changes WHERE kind='create' AND id IN (${sql.join(approved.map(row => sql`${row.id}::uuid`), sql`, `)}) ORDER BY position`)]);
      }
      return { ok: true, changed: approved.length > 0 } as const;
    });
    if (typeof result === "string") return result;
    tell(result.changed);
    return { ok: true };
  } catch (error) {
    if (error instanceof Outdated) return "changed";
    throw error;
  }
}
