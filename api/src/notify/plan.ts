// When a failure becomes an outage that people are told about, and when it is
// over. Pure: the caller loads the rows and saves the steps, so the timing can
// be tested without waiting for it.

import { affectedBy, findOutages, type LabEdge, type LabNode } from "../health/causes.js";

export type Alert = {
  id: string; nodeUid: string; checkKey: string;
  since: number; closedAt: number | null;
  /** Closed because the check was removed, not because it passed. */
  ended: boolean;
  outageId: string | null;
};
export type Outage = { id: string; nodeUid: string; checkKey: string; recoveredAt: number | null };
export type Cause = { nodeUid: string; checkKey: string; since: number };

export type Step =
  /** New failures of an outage that is known. `merged` are outages that turned out to be part of it. */
  | { do: "join"; outage: string; alerts: string[]; merged: string[] }
  /** `told` is the outage whose last message already names it. */
  | { do: "open"; cause: Cause; alerts: string[]; merged: string[]; told?: string }
  | { do: "recovering"; outage: string; at: number | null }
  | { do: "close"; outage: string; at: number; quiet: boolean; recovered: string[]; remaining: string[] };

// Most failures that belong together are noticed within one round of checks.
export const SETTLE_MS = 60_000;
// Machines and their programs start one after another when a host is back.
export const RECOVER_MS = 3 * 60_000;
// How long a failure waits for a check above it that has not decided yet.
export const UNSURE_MS = 4 * 60_000;
// A failure that comes back this soon is the same one.
const AGAIN_MS = 10 * 60_000;

const keyOf = (nodeUid: string, checkKey: string) => nodeUid + "\n" + checkKey;
type Row = { nodeId: string; checkKey: string; since: number; alert: Alert };

/** `unsure` are the nodes whose own check is late or still counting failures. */
export function plan({ nodes, edges, alerts, outages, unsure, now }: {
  nodes: Record<string, LabNode>; edges: LabEdge[]; alerts: Alert[]; outages: Outage[]; unsure: string[]; now: number;
}): Step[] {
  const steps: Step[] = [];
  const byUid = new Map(Object.values(nodes).map(node => [node.uid!, node]));
  const outageOf = new Map(alerts.map(alert => [alert.id, alert.outageId]));
  const live = new Map(outages.map(outage => [outage.id, outage]));
  const byKey = new Map(outages.map(outage => [keyOf(outage.nodeUid, outage.checkKey), outage.id]));
  const open = alerts.filter(alert => alert.closedAt === null && byUid.has(alert.nodeUid));
  // In maintenance, or with no recent result, nobody can say that it still fails.
  const failing = (alert: Alert) => byUid.get(alert.nodeUid)!.currentHealth?.checks[alert.checkKey]?.status === "err";
  const rows = (list: Alert[]): Row[] => list.map(alert =>
    ({ nodeId: byUid.get(alert.nodeUid)!.id, checkKey: alert.checkKey, since: alert.since, alert }));
  const outagesIn = (list: Alert[]) => findOutages(nodes, edges, rows(list)).map(({ cause, others }) => ({
    cause: { nodeUid: nodes[cause.nodeId].uid!, checkKey: cause.checkKey, since: cause.since },
    alerts: [...(cause.row ? [cause.row.alert] : []), ...others.map(row => row.alert)],
  }));
  const move = (list: Alert[], outage: string) => { for (const alert of list) outageOf.set(alert.id, outage); };

  // Back before the outage was over, or right after it recovered in it.
  for (const alert of open) {
    if (outageOf.get(alert.id)) continue;
    const key = keyOf(alert.nodeUid, alert.checkKey);
    const last = alerts.find(old => old.closedAt !== null && live.has(old.outageId ?? "") && keyOf(old.nodeUid, old.checkKey) === key
      && alert.since - old.closedAt < AGAIN_MS);
    const outage = byKey.get(key) ?? last?.outageId;
    if (!outage) continue;
    move([alert], outage);
    steps.push({ do: "join", outage, alerts: [alert.id], merged: [] });
  }

  const groups = outagesIn(open.filter(failing));
  for (const { cause, alerts: found } of groups) {
    const key = keyOf(cause.nodeUid, cause.checkKey), known = byKey.get(key);
    const fresh = found.filter(alert => !outageOf.get(alert.id));
    if (!fresh.length) continue;
    // An outage that others explain now: its own cause is among them.
    const merged = [...live.values()].filter(outage => outage.id !== known
      && found.some(alert => keyOf(alert.nodeUid, alert.checkKey) === keyOf(outage.nodeUid, outage.checkKey))).map(outage => outage.id);
    if (!known) {
      const oldest = Math.min(...fresh.map(alert => alert.since));
      if (now - oldest < SETTLE_MS) continue;
      // The cause may be a host that is about to be called down.
      const waits = now - oldest < UNSURE_MS && unsure.some(id => {
        const below = new Set(affectedBy(nodes, edges, id).map(row => row.id));
        return fresh.some(alert => below.has(byUid.get(alert.nodeUid)!.id));
      });
      if (waits) continue;
    }
    for (const id of merged) {
      live.delete(id);
      move(alerts.filter(alert => outageOf.get(alert.id) === id), known ?? "new");
    }
    const ids = found.filter(alert => !known || outageOf.get(alert.id) !== known).map(alert => alert.id);
    move(found, known ?? "new");
    steps.push(known ? { do: "join", outage: known, alerts: ids, merged } : { do: "open", cause, alerts: ids, merged });
  }

  for (const outage of live.values()) {
    const own = alerts.filter(alert => outageOf.get(alert.id) === outage.id);
    const rest = own.filter(alert => alert.closedAt === null && byUid.has(alert.nodeUid));
    const key = keyOf(outage.nodeUid, outage.checkKey);
    const causes = own.filter(alert => keyOf(alert.nodeUid, alert.checkKey) === key);
    // No check watches Docker itself. It is back when no container says otherwise.
    const down = causes.length ? causes.some(alert => rest.includes(alert))
      : groups.some(({ cause }) => keyOf(cause.nodeUid, cause.checkKey) === key) || rest.some(alert => !failing(alert));
    if (down) {
      if (outage.recoveredAt !== null) steps.push({ do: "recovering", outage: outage.id, at: null });
      continue;
    }
    const last = (causes.length ? causes : own).filter(alert => alert.closedAt !== null).sort((a, b) => b.closedAt! - a.closedAt!)[0];
    const quiet = !last || last.ended;
    const at = outage.recoveredAt ?? last?.closedAt ?? now;
    if (!quiet && now - at < (rest.length ? RECOVER_MS : SETTLE_MS)) {
      if (outage.recoveredAt === null) steps.push({ do: "recovering", outage: outage.id, at });
      continue;
    }
    steps.push({ do: "close", outage: outage.id, at, quiet, remaining: rest.map(alert => alert.id),
      recovered: own.filter(alert => alert.closedAt !== null && !alert.ended).map(alert => alert.id) });
    // What still fails goes on by itself. Its recovery is worth a message too.
    for (const { cause, alerts: left } of outagesIn(rest)) {
      steps.push({ do: "open", cause, alerts: left.map(alert => alert.id), merged: [], told: outage.id });
    }
  }
  return steps;
}
