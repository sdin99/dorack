// Moving nodes to the archive, and back to the place and with the links they
// had. Used by the routes of the archive and for what an AI did (ai-nodes/).

import { and, arrayOverlaps, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { edges, nodes, summaryKeys } from "../db/schema.js";
import { awaitRecheck } from "../health/current.js";
import { linkedRunbooks, validParent } from "./node-lifecycle.js";
import { detach, type Tx } from "./software-links.js";

/** What goes along with archiving these. The token changes when any of it does. */
export async function impact(tx: Tx, ids: string[], session: boolean) {
  const selected = new Set(ids);
  const all = await tx.select({ id: nodes.id, uid: nodes.uid, name: nodes.name, parentId: nodes.parentId })
    .from(nodes).where(isNull(nodes.archivedAt)).orderBy(nodes.id);
  const byId = new Map(all.map(n => [n.id, n]));
  const targets = all.filter(n => selected.has(n.id));
  if (targets.length !== ids.length) return null;
  const children = all.filter(n => n.parentId && !selected.has(n.id) && selected.has(n.parentId))
    .map(n => {
      // Walk through a whole selected chain to the nearest surviving parent.
      let parent = n.parentId;
      const seen = new Set([n.id]);
      while (parent && selected.has(parent) && !seen.has(parent)) {
        seen.add(parent);
        parent = byId.get(parent)?.parentId ?? null;
      }
      return { ...n, destination: parent && !seen.has(parent) ? byId.get(parent) ?? null : null };
    });
  const links = await tx.select({ id: edges.id, sourceId: edges.sourceId, targetId: edges.targetId, type: edges.type })
    .from(edges).where(or(inArray(edges.sourceId, ids), inArray(edges.targetId, ids))).orderBy(edges.id);
  const books = (await linkedRunbooks(tx, selected)).map(({ id, title, nodeIds }) => ({ id, title, nodeIds }));
  const keys = session ? await tx.select({ id: summaryKeys.id }).from(summaryKeys).where(and(
    arrayOverlaps(summaryKeys.nodeUids, targets.map(n => n.uid)), isNotNull(summaryKeys.issuedAt),
    isNull(summaryKeys.revokedAt), isNull(summaryKeys.suspendedAt), gt(summaryKeys.expiresAt, new Date()),
  )).orderBy(summaryKeys.id) : [];
  const plan = { targets, children, links, books };
  const token = createHash("sha256").update(JSON.stringify({ ...plan, keys })).digest("hex");
  return { ...plan, token, ...(session ? { affectedKeys: keys.length } : {}) };
}
export type Impact = NonNullable<Awaited<ReturnType<typeof impact>>>;

/** Everything by uid, because an id can change before it is undone. */
export interface Archived {
  at: string;
  nodes: { uid: string; parent: string | null }[];
  children: { uid: string; from: string | null; to: string | null }[];
  links: { id: string; source: string; target: string; type: string; meta: Record<string, unknown> }[];
  programs: { node: string; program: string; links: string[] }[];
}

/** Archives them, under the lock of lockTopology. Children go one level up, or to the top. */
export async function archiveNodes(tx: Tx, plan: Impact, up: boolean): Promise<Archived> {
  const all = new Map((await tx.select({ id: nodes.id, uid: nodes.uid, parentId: nodes.parentId }).from(nodes)).map(n => [n.id, n]));
  const uidOf = (id: string | null | undefined) => (id ? all.get(id)?.uid : undefined) ?? null;
  const were = plan.targets.map(({ id, uid }) => ({ uid, parent: uidOf(all.get(id)?.parentId) }));
  const children = plan.children.map(child => ({ uid: child.uid, from: uidOf(child.parentId), to: up ? child.destination?.uid ?? null : null }));
  for (const child of plan.children) {
    await tx.update(nodes).set({ parentId: up ? child.destination?.id ?? null : null, updatedAt: new Date() }).where(eq(nodes.id, child.id));
  }
  let links: Archived["links"] = [], programs: Archived["programs"] = [];
  if (plan.links.length) {
    const ids = new Set(plan.links.map(e => e.id));
    const gone = await tx.delete(edges).where(inArray(edges.id, [...ids])).returning();
    links = gone.flatMap(({ id, sourceId, targetId, type, meta }) => {
      const source = uidOf(sourceId), target = uidOf(targetId);
      return source && target ? [{ id, source, target, type, meta }] : [];
    });
    const profiles = await tx.select({ id: nodes.id, uid: nodes.uid, meta: nodes.meta }).from(nodes).where(sql`${nodes.meta} ? 'softwareSettings'`);
    programs = profiles.flatMap(({ uid, meta }) => Object.entries(meta.softwareSettings as Record<string, { edgeIds?: string[] } | null> ?? {}).flatMap(([program, profile]) => {
      const lost = Array.isArray(profile?.edgeIds) ? profile.edgeIds.filter(id => ids.has(id)) : [];
      return lost.length ? [{ node: uid, program, links: lost }] : [];
    }));
    await detach(tx, profiles, ids);
  }
  const now = new Date();
  await tx.update(nodes).set({ archivedAt: now, parentId: null, updatedAt: now }).where(inArray(nodes.id, plan.targets.map(n => n.id)));
  return { at: now.toISOString(), nodes: were, children, links, programs };
}

/** Brings one back from the archive. It is checked again, and its place is chosen by the caller. */
export async function restoreNode(tx: Tx, row: Pick<typeof nodes.$inferSelect, "uid" | "meta">, parentId: string | null = null) {
  const [restored] = await tx.update(nodes).set({ archivedAt: null, parentId, updatedAt: new Date(), status: "unknown", meta: awaitRecheck(row.meta) })
    .where(eq(nodes.uid, row.uid)).returning();
  return restored;
}

/**
 * Undoes archiveNodes, under the same lock. Whatever somebody moved or removed
 * since then stays as it is. False if one of them is not in the archive any more.
 */
export async function undoArchive(tx: Tx, { at, nodes: were, children, links, programs }: Archived): Promise<boolean> {
  const rows = await tx.select({ id: nodes.id, uid: nodes.uid, parentId: nodes.parentId, meta: nodes.meta, archivedAt: nodes.archivedAt }).from(nodes);
  const all = new Map(rows.map(row => [row.uid, row]));
  if (were.some(({ uid }) => all.get(uid)?.archivedAt?.toISOString() !== at)) return false;
  for (const { uid } of were) await restoreNode(tx, all.get(uid)!);
  const back = new Set(were.map(({ uid }) => uid));
  const active = (uid: string | null) => { const row = uid ? all.get(uid) : undefined; return row && (!row.archivedAt || back.has(row.uid)) ? row : null; };
  const move = async (uid: string, to: string | null) => {
    const node = active(uid), parent = active(to);
    if (node && parent && await validParent(tx, node.id, parent.id)) await tx.update(nodes).set({ parentId: parent.id, updatedAt: new Date() }).where(eq(nodes.id, node.id));
  };
  for (const { uid, parent } of were) await move(uid, parent);
  // Only those that are still where they were put.
  for (const child of children) if (active(child.uid)?.parentId === (active(child.to)?.id ?? null)) await move(child.uid, child.from);
  const kept = new Set<string>();
  for (const { id, source, target, type, meta } of links) {
    const from = active(source), to = active(target);
    if (!from || !to) continue;
    const [twin] = await tx.select({ id: edges.id }).from(edges).where(and(eq(edges.sourceId, from.id), eq(edges.targetId, to.id), eq(edges.type, type)));
    if (twin) continue;
    await tx.insert(edges).values({ id, sourceId: from.id, targetId: to.id, type, meta }).onConflictDoNothing();
    kept.add(id);
  }
  for (const { node, program, links: lost } of programs) {
    const [row] = await tx.select({ meta: nodes.meta }).from(nodes).where(eq(nodes.uid, node));
    const settings = row?.meta.softwareSettings as Record<string, { edgeIds?: string[] } | null> | undefined, profile = settings?.[program];
    if (!settings || !profile) continue;
    settings[program] = { ...profile, edgeIds: [...new Set([...profile.edgeIds ?? [], ...lost.filter(id => kept.has(id))])] };
    await tx.update(nodes).set({ meta: row.meta, updatedAt: new Date() }).where(eq(nodes.uid, node));
  }
  return true;
}
