// Composite endpoint: returns everything the web shell needs to render the
// initial topology + sidebar. Web side ends up calling this once on load
// and then uses smaller endpoints for mutations.
import { Hono } from "hono";
import { db } from "../db/index.js";
import { nodes, edges } from "../db/schema.js";
import { collectorPolicy, nodeView } from "../lib/node-write.js";
import { env } from "../lib/env.js";
import { publicPostgresTargets } from "../health/adapters/postgresql.js";

export const inventoryRoutes = new Hono();

inventoryRoutes.get("/", async (c) => {
  // Do not mix pre-archive nodes and post-archive edges across two reads.
  const [all, edgesRows] = await db.transaction(async tx => [
    await tx.select().from(nodes), await tx.select().from(edges),
  ] as const, { isolationLevel: "repeatable read", accessMode: "read only" });
  const nodesRows = all.filter(n => !n.archivedAt);
  // Same shape as /api/nodes — the web loads the map from here, and a node
  // that looked monitored on one endpoint and not the other would be a
  // difference nobody would think to check.
  const now = Date.now();
  return c.json({
    nodes: nodesRows.map(row => nodeView(row, now)), edges: edgesRows,
    archivedNodes: all.filter(n => n.archivedAt).map(({ id, uid, type, name, archivedAt }) =>
      ({ id, uid, type, name, archivedAt })),
    collector: {
      ...collectorPolicy,
      timeoutMs: env.HEALTH_TIMEOUT_MS,
      postgresTargets: publicPostgresTargets(nodesRows),
    },
  });
});
