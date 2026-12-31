import { Hono, type Context } from "hono";
import { and, eq, ne } from "drizzle-orm";
import { detach, lockNodes } from "../lib/software-links.js";
import { db } from "../db/index.js";
import { edges } from "../db/schema.js";
import { noteEdge } from "../lib/node-notes.js";
import { isEdgeId, validateEdge, ValidationError } from "../lib/validate.js";

export const edgesRoutes = new Hono();

edgesRoutes.get("/", async (c) => {
  const rows = await db.select().from(edges);
  return c.json(rows);
});

async function saveEdge(c: Context, id?: string) {
  if (id && !isEdgeId(id)) return c.json({ error: "invalid edge id" }, 400);
  let input;
  try {
    input = validateEdge(await c.req.json().catch(() => null), { partial: id !== undefined });
  } catch (e) {
    if (e instanceof ValidationError) return c.json({ error: e.message }, 400);
    throw e;
  }

  return db.transaction(async tx => {
    const [current] = id
      ? await tx.select().from(edges).where(eq(edges.id, id)).for("update")
      : [];
    if (id && !current) return c.json({ error: "not found" }, 404);

    // A PATCH may change just one end. Validate the resulting relationship.
    const { sourceId, targetId, type = "contains" } = { ...current, ...input };
    if (sourceId === targetId) return c.json({ error: "sourceId and targetId must differ" }, 400);
    const detachId = current && (current.sourceId !== sourceId || current.targetId !== targetId ||
      type === "contains") ? current.id : undefined;
    const locked = await lockNodes(tx, [sourceId, targetId], detachId);
    for (const [field, value] of Object.entries({ sourceId, targetId })) {
      if (!locked.some(n => n.id === value && !n.archivedAt)) return c.json({ error: `${field} does not exist` }, 400);
    }
    const [dupe] = await tx.select({ id: edges.id }).from(edges).where(and(
      eq(edges.sourceId, sourceId), eq(edges.targetId, targetId), eq(edges.type, type),
      id ? ne(edges.id, id) : undefined,
    )).limit(1);
    if (dupe) return c.json({ error: "this edge already exists", id: dupe.id }, 409);

    if (!id) {
      const [row] = await tx.insert(edges).values({ sourceId, targetId, type, meta: input.meta }).returning();
      await noteEdge(c, tx, "node.link", row);
      return c.json(row, 201);
    }
    const [row] = await tx.update(edges).set(input).where(eq(edges.id, id)).returning();
    if (detachId) await detach(tx, locked, new Set([detachId]));
    await noteEdge(c, tx, "node.link-edit", row);
    return c.json(row);
  });
}

edgesRoutes.post("/", c => saveEdge(c));
edgesRoutes.patch("/:id", c => saveEdge(c, c.req.param("id")));

edgesRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  if (!isEdgeId(id)) return c.json({ error: "invalid edge id" }, 400);
  return db.transaction(async tx => {
    const [row] = await tx.delete(edges).where(eq(edges.id, id)).returning();
    if (!row) return c.json({ error: "not found" }, 404);
    await detach(tx, await lockNodes(tx, [], id), new Set([id]));
    await noteEdge(c, tx, "node.link-remove", row);
    return c.json({ ok: true });
  });
});
