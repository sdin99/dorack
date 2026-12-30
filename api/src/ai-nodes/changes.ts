// What an AI asked to change of the nodes: kept, carried out and undone.
//
// A request with a mistake in it changes nothing. What needs a person is only
// kept, and the rest of that request happens. Each function runs in a
// transaction of its caller, which takes lockTopology before the rows of the
// connection: archiving a node does it in that order.

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { agentAddress, CODE_MINUTES, installCommand } from "../agents/command.js";
import { isAgentProbe } from "../agents/policy.js";
import { agentOf, codeHash, newCode } from "../agents/store.js";
import { agentEnrollments, edges, nodes } from "../db/schema.js";
import { endMonitoring } from "../health/incidents.js";
import { archiveNodes, impact, undoArchive, type Archived } from "../lib/node-archive.js";
import { validParent } from "../lib/node-lifecycle.js";
import { hash } from "../lib/node-write.js";
import { slugify, uniqueSlug } from "../lib/slug.js";
import type { Tx } from "../lib/software-links.js";
import { mergeNodeMeta } from "../routes/nodes.js";
import { linkInUse, type ActiveLink } from "../runbooks/policy.js";
import { labelsOf, plain, uidOf } from "../usage/ai-view.js";
import { A_DAY, checksByName, clashOf, enteredIp, isServer, PROPOSAL_DAYS, PROPOSALS, sendsToken, takesIp, type Edit, type Kind, type Mode, type NewNode, type NodePolicy } from "./rules.js";

/** Why nothing was done, in words that the AI may read. */
export class Refused extends Error {}
/** Something changed since a person looked at it. */
export class Outdated extends Error {}

export type State = "pending" | "waiting" | "applied" | "rejected" | "reverted" | "expired";
export type Row = {
  id: string; connection_id: string; request_hash: string; payload_hash: string; position: number; kind: Kind; state: State;
  by_person: boolean; direct: boolean; node_uid: string | null; name: string; change: Record<string, unknown>; before: Record<string, unknown> | null;
  created_at: string; decided_at: string | null;
};
type Node = Pick<typeof nodes.$inferSelect, "id" | "uid" | "name" | "type" | "parentId" | "tags" | "meta">;
type NodeLink = ActiveLink & { nodes: NodePolicy };

// ── What it may touch ────────────────────────────────────────────────
const itsOwn = sql`SELECT c.node_uid FROM inventory.ai_changes c WHERE c.kind='create' AND c.state='applied' AND c.node_uid IS NOT NULL`;

/** Every node, and which of them are for this connection: the chosen ones and those it added. */
export async function nodesFor(tx: Tx, link: NodeLink) {
  const all: Node[] = await tx.select({ id: nodes.id, uid: nodes.uid, name: nodes.name, type: nodes.type, parentId: nodes.parentId, tags: nodes.tags, meta: nodes.meta })
    .from(nodes).where(isNull(nodes.archivedAt));
  const own = new Set((await tx.execute<{ node_uid: string }>(sql`${itsOwn} AND c.connection_id=${link.id}`)).map(row => row.node_uid));
  const known = new Set(link.uids), chosen = new Set(link.nodes.uids.filter(uid => known.has(uid)));
  const scope = all.filter(node => chosen.has(node.uid) || own.has(node.uid));
  return { all, own, scope, labels: labelsOf(scope) };
}
type Scope = Awaited<ReturnType<typeof nodesFor>>;

/** Changes with anything that a request may change, and with nothing else. */
export const versionOf = (node: Node) => hash([node.uid, node.name, node.type, node.parentId, node.tags, enteredIp(node.meta)]).slice(0, 16);

/** What is over: it is too old, its node is gone, its connection may not do that now, or its code does not work any more. */
export async function expireOld(tx: Pick<Tx, "execute">) {
  await tx.execute(sql`UPDATE inventory.ai_changes a SET state='expired', decided_at=clock_timestamp()
    WHERE a.state IN ('pending','waiting') AND (a.created_at < clock_timestamp() - make_interval(days => ${PROPOSAL_DAYS})
      OR (a.kind<>'create' AND NOT EXISTS (SELECT 1 FROM inventory.nodes n WHERE n.uid=a.node_uid AND n.archived_at IS NULL))
      OR (a.state='waiting' AND NOT EXISTS (SELECT 1 FROM monitoring.agent_enrollments e WHERE e.change_id=a.id AND e.used_at IS NULL AND e.expires_at>clock_timestamp()))
      OR (NOT a.by_person AND NOT ${allowed(sql`(l.node_policy->>a.kind='direct' OR a.state='pending' AND l.node_policy->>a.kind='propose')`)}))`);
}
const allowed = (mode: ReturnType<typeof sql>) => sql`EXISTS (SELECT 1 FROM auth.mcp_connections g JOIN auth.ai_links l ON l.connection_id=g.id
  WHERE g.id=a.connection_id AND ${linkInUse} AND ${mode} AND (a.kind='create' OR a.node_uid IN (${itsOwn} AND c.connection_id=g.id)
    OR (l.node_policy->'uids' ? a.node_uid::text AND a.node_uid=ANY(g.node_uids))))`;

/** Whether the code that an AI got may still connect an agent. Its connection may be stopped by now. */
export async function mayEnroll(tx: Tx, changeId: string) {
  const [row] = await tx.execute(sql`SELECT 1 FROM inventory.ai_changes a WHERE a.id=${changeId} AND a.kind='install' AND a.state='waiting' AND ${allowed(sql`l.node_policy->>'install'='direct'`)}`);
  return !!row;
}
export async function agentConnected(tx: Tx, nodeUid: string) {
  await tx.execute(sql`UPDATE inventory.ai_changes SET state='applied', decided_at=clock_timestamp() WHERE node_uid=${nodeUid} AND kind='install' AND state IN ('pending','waiting')`);
}

// ── Asking ───────────────────────────────────────────────────────────
export type Asked = { node?: string; version?: string; name?: string; type?: string; place?: string; ip?: string; tags?: string[]; os?: "linux" | "windows" };
type Draft = { name: string; node?: Node; change: Record<string, unknown>; before?: Record<string, unknown>; approve: boolean };
const at = (i: number) => `nodes[${i}]: `;
const UNKNOWN = "There is no node of that name, or it is not shared with this connection. Use a name from list_nodes.";

function placeOf({ scope, labels }: Scope, name: string) {
  const uid = uidOf(labels, name);
  return uid ? scope.find(node => node.uid === uid) : undefined;
}

function newNodes(asked: Asked[], where: Scope): Draft[] {
  const names = asked.map(one => one.name!.toLowerCase());
  const twice = names.findIndex((name, i) => names.indexOf(name) !== i);
  if (twice >= 0) throw new Refused(at(twice) + "Two nodes of one request cannot have the same name.");
  const drafts = asked.map(({ name, type, place, ip, tags }, i): Draft => {
    if (ip && !takesIp(type!)) throw new Refused(at(i) + "Only host, vm, container and router have an address.");
    const change: NewNode = { name: name!, type: type!, tags: tags ?? [], ...(ip && { ip }) }, parent = place ? placeOf(where, place) : null, beside = parent === undefined ? names.indexOf(place!.toLowerCase()) : -1;
    if (beside === i) throw new Refused(at(i) + "A node cannot be inside itself.");
    if (parent) change.parent = parent.uid;
    else if (beside >= 0) change.parentAt = beside;
    else if (place) change.place = place;
    return { name: name!, change: { ...change }, approve: !!change.place || !!clashOf(change, where.all) };
  });
  // Inside one another, and then inside something that a person has to look at.
  for (const [i, draft] of drafts.entries()) {
    const path = new Set([i]);
    for (let up = draft.change.parentAt as number | undefined; up !== undefined; up = drafts[up].change.parentAt as number | undefined) {
      if (path.has(up)) throw new Refused(at(i) + "These nodes are inside one another.");
      path.add(up);
      if (drafts[up].approve) draft.approve = true;
    }
  }
  return drafts;
}

function known(asked: Asked, i: number, where: Scope) {
  const node = placeOf(where, asked.node!);
  if (!node) throw new Refused(at(i) + UNKNOWN);
  if (asked.version !== undefined && asked.version !== versionOf(node)) throw new Refused(at(i) + "It changed since you read it. Call list_nodes again and check whether this is still wanted.");
  return node;
}
/** The nodes that are asked for, each of them once. */
function knownOnce(asked: Asked[], where: Scope) {
  const found = asked.map((one, i) => known(one, i, where)), twice = found.findIndex((node, i) => found.indexOf(node) !== i);
  if (twice >= 0) throw new Refused(at(twice) + "This node is in the request twice.");
  return found;
}

/** What the node has now of the things that this would change. */
function valuesOf(node: Node, parent: string | null, of: Edit) {
  return { ...("name" in of && { name: node.name }), ...("ip" in of && { ip: enteredIp(node.meta) }), ...("tags" in of && { tags: node.tags }), ...("parent" in of && { parent }) } as Edit;
}
const parentUid = (all: Node[], node: Node) => all.find(one => one.id === node.parentId)?.uid ?? null;

async function edits(tx: Tx, asked: Asked[], where: Scope, seesIp: boolean): Promise<Draft[]> {
  const drafts: Draft[] = [], found = knownOnce(asked, where);
  for (const [i, one] of asked.entries()) {
    const node = found[i], change: Edit = {}, now = parentUid(where.all, node);
    if (one.name !== undefined && one.name !== node.name) change.name = one.name;
    // Who may not see the address does not hear that it is the same either.
    if (one.ip !== undefined && (!seesIp || (one.ip || null) !== enteredIp(node.meta))) {
      if (one.ip && !takesIp(node.type)) throw new Refused(at(i) + "Only host, vm, container and router have an address.");
      change.ip = one.ip || null;
    }
    // A tag that came out shorter in list_nodes is still the same one.
    const tags = one.tags?.map(tag => node.tags.find(old => plain(old) === tag) ?? tag);
    if (tags && !isDeepStrictEqual(tags, node.tags)) change.tags = tags;
    if (one.place !== undefined) {
      const parent = one.place ? placeOf(where, one.place) : null;
      if (parent === undefined) throw new Refused(at(i) + UNKNOWN.replace("node", "place"));
      if (parent && !await validParent(tx, node.id, parent.id)) throw new Refused(at(i) + "A node cannot be inside itself.");
      if ((parent?.uid ?? null) !== now) change.parent = parent?.uid ?? null;
    }
    if (!Object.keys(change).length) throw new Refused(at(i) + "It already is like that. Leave it out.");
    drafts.push({ name: node.name, node, change: { ...change }, before: { ...valuesOf(node, now, change) }, approve: "ip" in change && sendsToken(node.meta) || "name" in change && checksByName(node.meta) });
  }
  return drafts;
}

const TAKEN = "Somebody else is installing it already.";
async function installs(tx: Tx, asked: Asked[], where: Scope, link: NodeLink): Promise<Draft[]> {
  const drafts = knownOnce(asked, where).map((node, i) => ({ name: node.name, node, change: { os: asked[i].os }, approve: false }));
  for (const [i, { node }] of drafts.entries()) {
    if (!isServer(node.type)) throw new Refused(at(i) + "An agent runs on a host, a vm or a container.");
    if (agentOf(node.uid)) throw new Refused(at(i) + "An agent is connected to it already.");
    const [code] = await tx.select().from(agentEnrollments).where(eq(agentEnrollments.nodeUid, node.uid)).for("update");
    const [open] = await tx.execute<{ connection_id: string; by_person: boolean }>(sql`SELECT connection_id, by_person FROM inventory.ai_changes WHERE node_uid=${node.uid} AND kind='install' AND state IN ('pending','waiting') FOR UPDATE`);
    if (open && (open.by_person || open.connection_id !== link.id) || code && !code.usedAt && code.expiresAt.getTime() > Date.now() && !code.changeId) throw new Refused(at(i) + TAKEN);
    // The earlier try of this connection. A code that it got ends with it.
    if (open) await tx.execute(sql`UPDATE inventory.ai_changes SET state='expired', decided_at=clock_timestamp() WHERE node_uid=${node.uid} AND kind='install' AND state IN ('pending','waiting')`);
  }
  return drafts;
}

async function removals(tx: Tx, asked: Asked[], where: Scope, link: NodeLink): Promise<Draft[]> {
  const found = knownOnce(asked, where), ids = found.map(node => node.id), going = new Set(found.map(node => node.uid));
  const ends = await endedBy(tx, link.id, [...going]), last = link.uids.every(uid => going.has(uid));
  // Nodes that this connection does not have would move up or lose a link, too.
  const inside = new Set(where.scope.map(node => node.id)), links = await tx.select({ source: edges.sourceId, target: edges.targetId }).from(edges).where(or(inArray(edges.sourceId, ids), inArray(edges.targetId, ids)));
  const reaches = (id: string) => where.all.some(node => node.parentId === id && !inside.has(node.id)) || links.some(({ source, target }) => source === id && !inside.has(target) || target === id && !inside.has(source));
  return found.map(node => ({ name: node.name, node, change: {}, approve: last || ends.has(node.uid) || reaches(node.id) }));
}
/** How many connections and API keys end when these go to the archive. This one only with its last node. */
export async function endedBy(tx: Tx, connection: string, uids: string[]) {
  if (!uids.length) return new Map<string, number>();
  const rows = await tx.execute<{ uid: string; ends: number }>(sql`SELECT u.uid, (SELECT count(*) FROM auth.mcp_connections g WHERE g.node_uids @> ARRAY[u.uid] AND (g.id<>${connection} OR cardinality(g.node_uids)=1) AND g.revoked_at IS NULL AND g.suspended_at IS NULL AND g.expires_at>clock_timestamp())::int
    + (SELECT count(*) FROM auth.summary_keys k WHERE k.node_uids @> ARRAY[u.uid] AND k.issued_at IS NOT NULL AND k.revoked_at IS NULL AND k.suspended_at IS NULL AND k.expires_at>clock_timestamp())::int AS ends
    FROM (VALUES ${sql.join(uids.map(uid => sql`(${uid}::uuid)`), sql`, `)}) u(uid)`);
  return new Map(rows.filter(row => row.ends).map(row => [row.uid, row.ends]));
}

/** A command with a fresh code in it. The one before it stops working, unless it is one of a person. */
async function commandFor(tx: Tx, link: NodeLink, row: Row) {
  const { url, ...chosen } = link.nodes.install_options, target = agentAddress(url);
  if (!target) throw new Refused("Somebody has to enter the address of Dorack in the node permissions of this connection first.");
  const code = newCode(), windows = row.change.os === "windows";
  const fresh = { codeHash: codeHash(code)!, expiresAt: sql`now() + make_interval(mins => ${CODE_MINUTES})`, usedAt: null, agentId: null, changeId: row.id };
  const [made] = await tx.insert(agentEnrollments).values({ nodeUid: row.node_uid!, ...fresh }).onConflictDoUpdate({ target: agentEnrollments.nodeUid, set: fresh,
    setWhere: sql`${agentEnrollments.changeId} IS NOT NULL OR ${agentEnrollments.usedAt} IS NOT NULL OR ${agentEnrollments.expiresAt} <= clock_timestamp()` }).returning({ uid: agentEnrollments.nodeUid });
  if (!made) throw new Refused(at(row.position) + TAKEN);
  return installCommand(windows, target.url, code, { ...chosen, updates: chosen.updates && !(target.plain && !target.local) });
}

export type Answer = { rows: Row[]; commands: Map<string, string>; repeated: boolean };
export async function requestChanges(tx: Tx, link: NodeLink, kind: Kind, mode: Mode, requestId: string, asked: Asked[]): Promise<Answer> {
  const direct = mode === "direct", request = hash(["request", requestId]), payload = hash([kind, mode, asked]);
  await expireOld(tx);
  const prior = await tx.execute<Row>(sql`SELECT * FROM inventory.ai_changes WHERE connection_id=${link.id} AND request_hash=${request} ORDER BY position`);
  const commands = new Map<string, string>();
  if (prior.length) {
    if (prior[0].payload_hash !== payload) throw new Refused("This request_id was used for something else. Use a new one.");
    // The answer may have been lost on its way, and nobody can read a code again.
    if (kind === "install" && direct) for (const row of prior) if (row.state === "waiting" && !agentOf(row.node_uid!)) commands.set(row.id, await commandFor(tx, link, row));
    return { rows: [...prior], commands, repeated: true };
  }
  const [used] = await tx.execute<{ today: number; open: number }>(sql`SELECT count(*) FILTER (WHERE kind=${kind} AND created_at > clock_timestamp() - interval '24 hours')::int AS today,
    count(DISTINCT request_hash) FILTER (WHERE state='pending')::int AS open FROM inventory.ai_changes WHERE connection_id=${link.id} AND NOT by_person`);
  if (used.today + asked.length > A_DAY[kind]) throw new Refused(`This connection may ask for ${A_DAY[kind]} of these in 24 hours. ${Math.max(0, A_DAY[kind] - used.today)} are left.`);

  const where = await nodesFor(tx, link);
  const drafts = kind === "create" ? newNodes(asked, where) : kind === "edit" ? await edits(tx, asked, where, link.nodes.ip)
    : kind === "install" ? await installs(tx, asked, where, link) : await removals(tx, asked, where, link);
  const pending = drafts.some(draft => !direct || draft.approve);
  if (pending && used.open >= PROPOSALS) throw new Refused(`${PROPOSALS} proposals of this connection are waiting for a person already. Ask them to look at those in Dorack first.`);

  const rows: Row[] = [];
  for (const [position, draft] of drafts.entries()) {
    const state = !direct || draft.approve ? "pending" : "waiting";
    rows.push((await tx.execute<Row>(sql`INSERT INTO inventory.ai_changes (connection_id, request_hash, payload_hash, position, kind, state, direct, node_uid, name, change, before)
      VALUES (${link.id}, ${request}, ${payload}, ${position}, ${kind}, ${state}, ${state === "waiting"}, ${draft.node?.uid ?? null}, ${draft.name}, ${JSON.stringify(draft.change)}::jsonb, ${draft.before ? JSON.stringify(draft.before) : null}::jsonb) RETURNING *`))[0]);
  }
  const now = rows.filter(row => row.state === "waiting");
  if (kind === "install") for (const row of now) commands.set(row.id, await commandFor(tx, link, row));
  else await carryOut(tx, now);
  // What waits for a person may be inside something that is there by now.
  if (kind === "create" && now.length < rows.length) await tx.execute(sql`UPDATE inventory.ai_changes a SET change=(a.change - 'parentAt') || jsonb_build_object('parent', up.node_uid) FROM inventory.ai_changes up
    WHERE a.connection_id=${link.id} AND a.request_hash=${request} AND a.state='pending' AND up.connection_id=a.connection_id AND up.request_hash=a.request_hash AND up.state='applied' AND up.position=(a.change->>'parentAt')::int`);
  return { rows: await again(tx, rows), commands, repeated: false };
}
const again = async (tx: Tx, rows: Row[]) => rows.length ? [...await tx.execute<Row>(sql`SELECT * FROM inventory.ai_changes WHERE id IN (${sql.join(rows.map(row => sql`${row.id}::uuid`), sql`, `)}) ORDER BY request_hash, position`)] : [];

export async function requestState(tx: Tx, link: NodeLink, requestId: string) {
  await expireOld(tx);
  return [...await tx.execute<Row>(sql`SELECT * FROM inventory.ai_changes WHERE connection_id=${link.id} AND request_hash=${hash(["request", requestId])} ORDER BY position`)];
}

// ── Doing ────────────────────────────────────────────────────────────
const done = (tx: Tx, row: Row, more: ReturnType<typeof sql> = sql``) => tx.execute(sql`UPDATE inventory.ai_changes SET state='applied', decided_at=clock_timestamp() ${more} WHERE id=${row.id}`);
const nodeOf = async (tx: Tx, uid: unknown): Promise<Node | undefined> => typeof uid === "string" ? (await tx.select().from(nodes).where(and(eq(nodes.uid, uid), isNull(nodes.archivedAt))))[0] : undefined;

/** Carries out what was asked. The caller holds lockTopology. */
export async function carryOut(tx: Tx, rows: Row[]) {
  const made = new Map<string, string>(), key = (row: Row, position: number) => row.request_hash + position;
  const create = async (row: Row) => {
    const { name, type, ip, tags, parent, parentAt } = row.change as unknown as NewNode;
    let place = parent ?? null;
    if (parentAt !== undefined) {
      const up = rows.find(one => one.request_hash === row.request_hash && one.position === parentAt);
      if (up && !made.has(key(up, parentAt))) await create(up);
      place = made.get(key(row, parentAt)) ?? null;
    }
    if (made.has(key(row, row.position))) return;
    const above = place ? await nodeOf(tx, place) : null;
    if (above === undefined) throw new Outdated(row.name);
    const taken = new Set((await tx.select({ id: nodes.id }).from(nodes)).map(one => one.id));
    const [node] = await tx.insert(nodes).values({ id: uniqueSlug(slugify(name).slice(0, 100) || "node", taken), name, type, parentId: above?.id ?? null, tags, status: "unknown", meta: ip ? { manual: { ip } } : {} }).returning({ uid: nodes.uid });
    made.set(key(row, row.position), node.uid);
    await done(tx, row, sql`, node_uid=${node.uid}, name=${name}, change=${JSON.stringify({ ...row.change, parent: place, parentAt: undefined, place: undefined })}::jsonb`);
  };
  for (const row of rows) {
    if (row.kind === "create") { await create(row); continue; }
    if (row.kind === "edit") { await write(tx, row, row.before as Edit, row.change as Edit); await done(tx, row); continue; }
    if (row.kind !== "delete") continue;
    const node = await nodeOf(tx, row.node_uid), plan = node && await impact(tx, [node.id], false);
    if (!plan) throw new Outdated(row.name);
    const shared = await share(tx, row, null);
    await done(tx, row, sql`, before=${JSON.stringify({ ...await archiveNodes(tx, plan, true), shared })}::jsonb`);
  }
}

/** What a node was chosen for, with the revision of that permission. */
type Shared = Partial<Record<"status" | "book" | "watch" | "node", string>>;
/**
 * A connection that deletes a node gives it up, or it would be suspended by
 * that. Undoing it gives the node back to what it was chosen for, but not to a
 * permission that somebody has changed since.
 */
async function share(tx: Tx, row: Row, back: Shared | null) {
  const shared: Shared = {}, uid = row.node_uid!;
  await tx.execute(sql`SELECT set_config('dorack.own_nodes_of', ${row.connection_id}, true)`);
  const [grant] = back && !("status" in back) ? [] : await tx.execute(back
    ? sql`UPDATE auth.mcp_connections SET node_uids=ARRAY(SELECT u FROM unnest(node_uids || ${uid}::uuid) u ORDER BY u) WHERE id=${row.connection_id} AND NOT node_uids @> ARRAY[${uid}::uuid] AND revoked_at IS NULL AND suspended_at IS NULL RETURNING 1`
    : sql`UPDATE auth.mcp_connections SET node_uids=array_remove(node_uids, ${uid}::uuid) WHERE id=${row.connection_id} AND node_uids @> ARRAY[${uid}::uuid] AND cardinality(node_uids)>1 RETURNING 1`);
  await tx.execute(sql`SELECT set_config('dorack.own_nodes_of', '', true)`);
  if (!grant) return shared;
  shared.status = "";
  for (const name of ["book", "watch", "node"] as const) {
    const policy = sql.identifier(name + "_policy"), revision = sql.identifier(name + "_revision");
    if (back && !back[name]) continue;
    const [changed] = await tx.execute<{ revision: string }>(back
      ? sql`UPDATE auth.ai_links SET ${policy}=jsonb_set(${policy}, '{uids}', (SELECT jsonb_agg(u ORDER BY u) FROM jsonb_array_elements_text(${policy}->'uids' || to_jsonb(${uid}::text)) u)) WHERE connection_id=${row.connection_id} AND ${policy} IS NOT NULL AND ${revision}=${back[name]} AND NOT ${policy}->'uids' ? ${uid} RETURNING ${revision} AS revision`
      : sql`UPDATE auth.ai_links SET ${policy}=jsonb_set(${policy}, '{uids}', (${policy}->'uids') - ${uid}::text) WHERE connection_id=${row.connection_id} AND ${policy}->'uids' ? ${uid} RETURNING ${revision} AS revision`);
    if (changed) shared[name] = changed.revision;
  }
  return shared;
}

/** Only if the node still has what it had, so nothing of somebody else is lost. */
async function write(tx: Tx, row: Row, from: Edit, to: Edit) {
  const node = await nodeOf(tx, row.node_uid);
  if (!node) throw new Outdated(row.name);
  const above = node.parentId ? (await tx.select({ uid: nodes.uid }).from(nodes).where(eq(nodes.id, node.parentId)))[0]?.uid ?? null : null;
  if (!isDeepStrictEqual({ ...valuesOf(node, above, from) }, { ...from })) throw new Outdated(row.name);
  const parent = to.parent ? await nodeOf(tx, to.parent) : null;
  if (parent === undefined || parent && !await validParent(tx, node.id, parent.id)) throw new Outdated(row.name);
  const ended: string[] = [], renamed = to.name !== undefined && to.name !== node.name;
  const [saved] = await tx.update(nodes).set({ updatedAt: new Date(), ...(to.name !== undefined && { name: to.name }), ...(to.tags && { tags: to.tags }), ...("parent" in to && { parentId: parent?.id ?? null }),
    ...(("ip" in to || renamed) && { meta: mergeNodeMeta(node.meta, "ip" in to ? { manual: { ip: to.ip } } : {}, ended, renamed) }) }).where(eq(nodes.uid, node.uid)).returning();
  if (ended.length) await endMonitoring(tx, saved, ended);
}

/** Whether a node has nothing but what this connection gave it, and perhaps the agent that it installed itself. */
async function asAdded(tx: Tx, node: Node, { change, connection_id: connection }: Row) {
  const { manual, observed: _, probe, ...more } = node.meta as { manual?: object; observed?: unknown; probe?: unknown };
  if (Object.keys(more).length || Object.keys(manual ?? {}).some(key => key !== "ip")) return false;
  const later = await tx.execute<Row>(sql`SELECT * FROM inventory.ai_changes WHERE connection_id=${connection} AND node_uid=${node.uid} AND state='applied' AND (kind='edit' OR kind='install' AND direct) ORDER BY decided_at`);
  if (probe && !(isAgentProbe(probe) && later.some(row => row.kind === "install"))) return false;
  const { name, tags, ip = null, parent = null } = Object.assign({}, change, ...later.filter(row => row.kind === "edit").map(row => row.change)) as Edit;
  const above = node.parentId ? (await tx.select({ uid: nodes.uid }).from(nodes).where(eq(nodes.id, node.parentId)))[0]?.uid ?? null : null;
  return node.type === change.type && isDeepStrictEqual({ ...valuesOf(node, above, { name, tags, ip, parent }) }, { name, ip, tags, parent });
}

/** Puts back what one request did. The caller holds lockTopology. */
export async function undo(tx: Tx, rows: Row[]) {
  const back = [...rows].sort((a, b) => b.position - a.position), added = back.filter(row => row.kind === "create");
  if (added.length) {
    const there: Node[] = await tx.select().from(nodes).where(and(inArray(nodes.uid, added.flatMap(row => row.node_uid ?? [])), isNull(nodes.archivedAt)));
    const plan = there.length ? await impact(tx, there.map(node => node.id), false) : null;
    // Something of a person is on it by now, or somebody else uses it. The archive says what comes of that, and asks.
    if (plan && (plan.children.length || plan.links.length || plan.books.length || (await endedBy(tx, added[0].connection_id, there.map(node => node.uid))).size)) throw new Outdated("in use");
    for (const node of there) if (!await asAdded(tx, node, added.find(row => row.node_uid === node.uid)!)) throw new Outdated(node.name);
    if (plan) await archiveNodes(tx, plan, true);
  }
  for (const row of back) {
    if (row.kind === "edit") await write(tx, row, row.change as Edit, row.before as Edit);
    if (row.kind === "delete") {
      const { shared, ...archived } = row.before as unknown as Archived & { shared: Shared };
      if (!await undoArchive(tx, archived)) throw new Outdated(row.name);
      await share(tx, row, shared);
    }
    await tx.execute(sql`UPDATE inventory.ai_changes SET state='reverted', decided_at=clock_timestamp() WHERE id=${row.id}`);
  }
}

/** The agents of nodes that a person approved. They install them, in the window that lists these. */
export async function continueWithAgents(tx: Tx, rows: Row[]) {
  for (const row of rows) {
    if (!isServer(String(row.change.type)) || !row.node_uid) continue;
    await tx.execute(sql`INSERT INTO inventory.ai_changes (connection_id, request_hash, payload_hash, position, kind, state, by_person, node_uid, name)
      VALUES (${row.connection_id}, ${hash(["agents", row.request_hash])}, '', ${row.position}, 'install', 'pending', true, ${row.node_uid}, ${row.name}) ON CONFLICT DO NOTHING`);
  }
}
