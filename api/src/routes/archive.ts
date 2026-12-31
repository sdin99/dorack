import { endMonitoring } from "../health/incidents.js";
import { Hono, type Context } from "hono";
import { eq, isNotNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { alerts, nodes } from "../db/schema.js";
import { publicPostgresTargets } from "../health/adapters/postgresql.js";
import { archiveNodes, impact, restoreNode } from "../lib/node-archive.js";
import { linkedRunbooks, lockTopology } from "../lib/node-lifecycle.js";
import { noteNodes } from "../lib/node-notes.js";
import { editVersion, matchesNode, nodeWrite } from "../lib/node-write.js";

export const archiveRoutes = new Hono();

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

    const { at } = await archiveNodes(tx, plan, body.children === "parent");
    noteNodes(c, "node.archive", plan.targets.map(node => node.name));
    return c.json({ ok: true, archivedAt: at });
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
      noteNodes(c, "node.restore", [row.name]);
      return c.json({ ok: true, editVersion: editVersion(await restoreNode(tx, row)) });
    }
    if ((await linkedRunbooks(tx, new Set([row.id]))).length || publicPostgresTargets([row]).length) {
      return c.json({ error: "still referenced" }, 409);
    }
    await endMonitoring(tx, row);
    await tx.update(alerts).set({ nodeId: null }).where(eq(alerts.nodeId, row.id));
    await tx.update(nodes).set({ meta: sql`${nodes.meta} #- '{discovered,by}'`, updatedAt: new Date() })
      .where(sql`${nodes.meta} #>> '{discovered,by}' = ${row.id}`);
    await tx.delete(nodes).where(eq(nodes.uid, row.uid));
    noteNodes(c, "node.purge", [row.name]);
    return c.json({ ok: true });
  });
}

archiveRoutes.post("/restore", c => archivedAction(c, false));
archiveRoutes.post("/purge", c => archivedAction(c, true));
