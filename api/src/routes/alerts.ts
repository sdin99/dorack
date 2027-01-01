import { Hono } from "hono";
import { and, desc, eq, getTableColumns, inArray, isNotNull, isNull, ne, notInArray, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { alerts, outages } from "../db/schema.js";

export const alertsRoutes = new Hono();

alertsRoutes.get("/", async (c) => {
  const sorted = [desc(alerts.createdAt), desc(alerts.id)];
  // The bell needs every open incident, even during a large recovery burst.
  // Keep the unfiltered API compatible with existing history consumers.
  if (c.req.query("view") !== "bell") {
    return c.json(await db.select().from(alerts).orderBy(...sorted));
  }
  return c.json(await db.transaction(async tx => {
    // With the cause of the outage it belongs to, if people were told of one.
    const rows = () => tx.select({ ...getTableColumns(alerts), cause: { nodeUid: outages.nodeUid, checkKey: outages.checkKey } })
      .from(alerts).leftJoin(outages, eq(outages.id, alerts.outageId));
    const open = await rows().where(or(isNull(alerts.eventKind),
      and(eq(alerts.eventKind, "opened"), isNull(alerts.closedAt)))).orderBy(...sorted);
    const past = or(ne(alerts.eventKind, "opened"), isNotNull(alerts.closedAt));
    const recent = await rows().where(past).orderBy(...sorted).limit(100);
    // The bell shows an outage as one row, so the limit must not cut one in two.
    const cut = [...new Set(recent.flatMap(row => row.outageId ?? []))];
    const rest = cut.length ? await rows().where(and(past, inArray(alerts.outageId, cut), notInArray(alerts.id, recent.map(row => row.id)))).orderBy(...sorted).limit(1000) : [];
    return [...open, ...recent, ...rest];
  }, { isolationLevel: "repeatable read", accessMode: "read only" }));
});
