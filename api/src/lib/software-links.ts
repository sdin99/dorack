import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { db } from "../db/index.js";
import { nodes } from "../db/schema.js";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Lock endpoints and any existing references in one stable order. Concurrent
// writers of the same (source, target, type) serialize before the duplicate
// check. Include legacy references even when they are on the wrong node.
export async function lockNodes(tx: Tx, endpoints: string[], detachId?: string) {
  return tx.select({ id: nodes.id, uid: nodes.uid, meta: nodes.meta, archivedAt: nodes.archivedAt }).from(nodes)
    .where(or(
      endpoints.length ? and(inArray(nodes.id, endpoints), isNull(nodes.archivedAt)) : undefined,
      detachId ? sql`jsonb_path_exists(${nodes.meta}, '$.softwareSettings.*.edgeIds[*] ? (@ == $id)',
        jsonb_build_object('id', ${detachId}::text))` : undefined,
    ))
    .orderBy(nodes.id).for("update");
}

export async function detach(tx: Tx, locked: Pick<typeof nodes.$inferSelect, "id" | "meta">[], ids: Set<string>) {
  for (const node of locked) {
    const settings = node.meta.softwareSettings as Record<string, { edgeIds?: string[] } | null> | undefined;
    if (!settings) continue;
    let changed = false;
    for (const profile of Object.values(settings)) {
      if (!Array.isArray(profile?.edgeIds) || !profile.edgeIds.some(id => ids.has(id))) continue;
      profile.edgeIds = profile.edgeIds.filter(id => !ids.has(id));
      changed = true;
    }
    if (changed) {
      await tx.update(nodes).set({ meta: node.meta, updatedAt: new Date() }).where(eq(nodes.id, node.id));
    }
  }
}
