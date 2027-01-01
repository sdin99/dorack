import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { alerts } from "../db/schema.js";
import type { Tx } from "../lib/software-links.js";
import type { HealthStatus } from "./types.js";
import { customOf } from "../lib/custom-software.js";

type Target = { uid: string; id: string; meta?: Record<string, unknown> };

// All transitions run under the same node row lock as the measurement or
// configuration edit. Only the open record is mutable, and only to close it.
async function close(tx: Tx, node: Target, keys: string[] | undefined,
  eventKind: "recovered" | "ended", at: Date) {
  if (keys?.length === 0) return false;
  const rows = await tx.update(alerts).set({ closedAt: at }).where(and(
    eq(alerts.nodeUid, node.uid), eq(alerts.eventKind, "opened"), isNull(alerts.closedAt),
    keys && inArray(alerts.checkKey, keys),
  )).returning({ incidentId: alerts.incidentId, outageId: alerts.outageId, checkKey: alerts.checkKey, detail: alerts.detail });
  if (!rows.length) return false;
  await tx.insert(alerts).values(rows.map(row => ({
    ...row, nodeUid: node.uid, nodeId: node.id, eventKind, createdAt: at,
    severity: eventKind === "recovered" ? "ok" as const : "warn" as const,
    title: eventKind === "recovered" ? "Check recovered" : "Monitoring ended",
  })));
  return true;
}

export function endMonitoring(tx: Tx, node: Target, keys?: string[]) {
  return close(tx, node, keys, "ended", new Date());
}

// No adapter messages, addresses or credentials are copied into the event log.
export async function recordChecks(tx: Tx, node: Target, results: Map<string, HealthStatus>) {
  const failures = [];
  const healthy: string[] = [];
  const at = new Date();
  for (const [checkKey, status] of results) {
    if (status === "ok") healthy.push(checkKey);
    if (status !== "err") continue;
    const id = randomUUID();
    failures.push({
      id, incidentId: id, nodeUid: node.uid, nodeId: node.id, checkKey,
      // Keep the name at opening across rename, recovery and unregistration.
      detail: customOf(node.meta, checkKey)?.name,
      severity: "err" as const, title: "Check failed", eventKind: "opened" as const, createdAt: at,
    });
  }
  const opened = failures.length ? await tx.insert(alerts).values(failures)
    .onConflictDoNothing().returning({ id: alerts.id }) : [];
  const recovered = await close(tx, node, healthy, "recovered", at);
  return !!opened.length || recovered;
}
