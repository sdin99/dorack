import { eq, isNull, sql } from "drizzle-orm";
import { alerts, edges, nodes, runbooks } from "../db/schema.js";
import type { Tx } from "./software-links.js";

// Rare, multi-row identity changes. Keep reads available and take the same
// edge-before-node lock order as the ordinary write paths. No file I/O here.
export async function lockTopology(tx: Tx) {
  await tx.execute(sql`LOCK TABLE inventory.edges, inventory.nodes IN EXCLUSIVE MODE`);
  await tx.execute(sql`LOCK TABLE docs.runbooks IN SHARE MODE`);
}

/** For those who lock a connection and look at nodes after that: waits for lockTopology first, or each would wait for the other. */
export const holdNodes = (tx: Pick<Tx, "execute">) => tx.execute(sql`LOCK TABLE inventory.nodes IN ROW SHARE MODE`);

export async function linkedRunbooks(tx: Pick<Tx, "select">, ids: Set<string>) {
  if (!ids.size) return [];
  const docs = await tx.select({
    id: runbooks.id, title: runbooks.title, refs: runbooks.nodeRefs, body: runbooks.markdown,
  }).from(runbooks).orderBy(runbooks.id);
  return docs.flatMap(doc => {
    const listed = new Set(doc.refs.filter(id => ids.has(id)));
    const mentioned = new Set<string>();
    // Match explicit and legacy mentions, and already expanded Markdown links.
    for (const [, kind, id] of doc.body.matchAll(/\[\[(?:(node|runbook):)?([\w/-]+)\]\]/g)) {
      if ((kind === "node" || (!kind && !id.startsWith("rb-"))) && ids.has(id)) mentioned.add(id);
    }
    for (const [, id] of doc.body.matchAll(/dorack-node:([\w/-]+)/g)) {
      if (ids.has(id)) mentioned.add(id);
    }
    const nodeIds = [...new Set([...listed, ...mentioned])].sort();
    return nodeIds.length ? [{ id: doc.id, title: doc.title, nodeIds, listed, mentioned }] : [];
  });
}

export async function validParent(tx: Tx, id: string, parentId: string) {
  const rows = await tx.select({ id: nodes.id, parent: nodes.parentId }).from(nodes).where(isNull(nodes.archivedAt));
  const parents = new Map(rows.map(row => [row.id, row.parent]));
  const seen = new Set([id]);
  let cursor: string | null = parentId;
  while (cursor !== null) {
    if (seen.has(cursor) || !parents.has(cursor)) return false;
    seen.add(cursor);
    cursor = parents.get(cursor)!;
  }
  return true;
}

export async function moveReferences(tx: Tx, id: string, nextId: string) {
  await tx.update(nodes).set({ parentId: nextId, updatedAt: new Date() }).where(eq(nodes.parentId, id));
  await tx.update(nodes).set({
    meta: sql`jsonb_set(${nodes.meta}, '{discovered,by}', to_jsonb(${nextId}::text))`,
    updatedAt: new Date(),
  }).where(sql`${nodes.meta} #>> '{discovered,by}' = ${id}`);
  // Same endpoints, same edge IDs: preserve software assignments.
  await tx.update(edges).set({ sourceId: nextId }).where(eq(edges.sourceId, id));
  await tx.update(edges).set({ targetId: nextId }).where(eq(edges.targetId, id));
  await tx.update(alerts).set({ nodeId: nextId }).where(eq(alerts.nodeId, id));
}
