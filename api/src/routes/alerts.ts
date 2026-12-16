import { Hono } from "hono";
import { and, desc, eq, isNull, ne, or, isNotNull } from "drizzle-orm";
import { db } from "../db/index.js";
import { alerts } from "../db/schema.js";

export const alertsRoutes = new Hono();

alertsRoutes.get("/", async (c) => {
  const sorted = [desc(alerts.createdAt), desc(alerts.id)];
  // The bell needs every open incident, even during a large recovery burst.
  // Keep the unfiltered API compatible with existing history consumers.
  if (c.req.query("view") !== "bell") {
    return c.json(await db.select().from(alerts).orderBy(...sorted));
  }
  return c.json(await db.transaction(async tx => {
    const open = await tx.select().from(alerts).where(or(isNull(alerts.eventKind),
      and(eq(alerts.eventKind, "opened"), isNull(alerts.closedAt)))).orderBy(...sorted);
    const recent = await tx.select().from(alerts).where(or(ne(alerts.eventKind, "opened"),
      isNotNull(alerts.closedAt))).orderBy(...sorted).limit(100);
    return [...open, ...recent];
  }, { isolationLevel: "repeatable read", accessMode: "read only" }));
});
