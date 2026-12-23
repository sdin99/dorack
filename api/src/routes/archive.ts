import { endMonitoring } from "../health/incidents.js";
import { awaitRecheck } from "../health/current.js";
import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import { and, arrayOverlaps, eq, gt, inArray, isNull, isNotNull, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { alerts, edges, nodes, summaryKeys } from "../db/schema.js";
import { publicPostgresTargets } from "../health/adapters/postgresql.js";
import { linkedRunbooks, lockTopology } from "../lib/node-lifecycle.js";
import { editVersion, matchesNode, nodeWrite } from "../lib/node-write.js";
import { detach, type Tx } from "../lib/software-links.js";

export const archiveRoutes = new Hono();

async function impact(tx: Tx, ids: string[], session: boolean) {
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

export async function archive(c: Context, mode: "preview" | "apply" | "single") {
  const body = mode === "single" ? { ids: [c.req.param("id")] } : await c.req.json().catch(() => null);
  const ids: string[] = body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.some(i => typeof i !== "string" || !i) ||
      new Set(ids).size !== ids.length) return c.json({ error: "invalid ids" }, 400);

  if (mode === "preview") return db.transaction(async tx => {
    const plan = await impact(tx, ids, c.get("auth").kind === "session");
    return plan ? c.json(plan) : c.json({ error: "not found" }, 404);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  return nodeWrite(c, body, undefined, async tx => {
    await lockTopology(tx);
    const plan = await impact(tx, ids, c.get("auth").kind === "session");
    if (!plan) return c.json({ error: "not found" }, 404);
    const expected = c.req.header("If-Match");
    if (mode === "single" && expected) {
      const [row] = await tx.select().from(nodes).where(eq(nodes.id, ids[0]));
      if (!matchesNode(expected, row)) return c.json({ error: "node changed" }, 412);
    }
    if (mode === "apply" && body.token !== plan.token) return c.json({ error: "impact changed" }, 409);
    if ((plan.children.length && !["parent", "root"].includes(body.children)) ||
        (plan.links.length && body.detach !== true)) return c.json({ error: "review required" }, 409);

    for (const child of plan.children) {
      await tx.update(nodes).set({
        parentId: body.children === "parent" ? child.destination?.id ?? null : null, updatedAt: new Date(),
      }).where(eq(nodes.id, child.id));
    }
    if (plan.links.length) {
      const edgeIds = plan.links.map(e => e.id);
      await tx.delete(edges).where(inArray(edges.id, edgeIds));
      const profiles = await tx.select({ id: nodes.id, meta: nodes.meta }).from(nodes)
        .where(sql`${nodes.meta} ? 'softwareSettings'`);
      await detach(tx, profiles, new Set(edgeIds));
    }
    const now = new Date();
    await tx.update(nodes).set({ archivedAt: now, parentId: null, updatedAt: now })
      .where(inArray(nodes.id, ids));
    return c.json({ ok: true, archivedAt: now.toISOString() });
  });
}

archiveRoutes.post("/preview", c => archive(c, "preview"));
archiveRoutes.post("/apply", c => archive(c, "apply"));

archiveRoutes.get("/list", async c => {
  const rows = await db.select({ id: nodes.id, uid: nodes.uid, name: nodes.name, archivedAt: nodes.archivedAt })
    .from(nodes).where(isNotNull(nodes.archivedAt)).orderBy(nodes.name);
  const books = await linkedRunbooks(db, new Set(rows.map(n => n.id)));
  const managed = new Set(publicPostgresTargets(rows).map(t => t.nodeId));
  return c.json(rows.map(n => {
    const linked = books.filter(b => b.nodeIds.includes(n.id));
    // Titles repeat. References carry the ID and where each one must be removed.
    return { ...n, managed: managed.has(n.id), books: linked.map(b => b.title),
      references: linked.map(b => ({ id: b.id, title: b.title, listed: b.listed.has(n.id), mentioned: b.mentioned.has(n.id) })) };
  }));
});

async function archivedAction(c: Context, purge: boolean) {
  const body = await c.req.json().catch(() => null);
  if (typeof body?.id !== "string" || typeof body.uid !== "string" || typeof body.archivedAt !== "string") {
    return c.json({ error: "archived node identity required" }, 400);
  }
  return nodeWrite(c, body, undefined, async tx => {
    await lockTopology(tx);
    const [row] = await tx.select().from(nodes).where(eq(nodes.id, body.id));
    if (!row?.archivedAt || row.uid !== body.uid || row.archivedAt.toISOString() !== body.archivedAt) {
      return c.json({ error: "archive changed" }, 409);
    }
    if (!purge) {
      const [restored] = await tx.update(nodes).set({ archivedAt: null, updatedAt: new Date(), status: "unknown", meta: awaitRecheck(row.meta) })
        .where(eq(nodes.uid, row.uid)).returning();
      return c.json({ ok: true, editVersion: editVersion(restored) });
    }
    if ((await linkedRunbooks(tx, new Set([row.id]))).length || publicPostgresTargets([row]).length) {
      return c.json({ error: "still referenced" }, 409);
    }
    await endMonitoring(tx, row);
    await tx.update(alerts).set({ nodeId: null }).where(eq(alerts.nodeId, row.id));
    await tx.update(nodes).set({ meta: sql`${nodes.meta} #- '{discovered,by}'`, updatedAt: new Date() })
      .where(sql`${nodes.meta} #>> '{discovered,by}' = ${row.id}`);
    await tx.delete(nodes).where(eq(nodes.uid, row.uid));
    return c.json({ ok: true });
  });
}

archiveRoutes.post("/restore", c => archivedAction(c, false));
archiveRoutes.post("/purge", c => archivedAction(c, true));
