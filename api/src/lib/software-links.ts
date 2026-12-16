import { eq } from "drizzle-orm";
import type { db } from "../db/index.js";
import { nodes } from "../db/schema.js";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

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
