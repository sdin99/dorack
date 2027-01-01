// What is over, as the recent history lists it: failures with one cause are one
// row, and so is their recovery.
import { findOutages, type LabEdge, type LabNode } from "../../../../api/src/health/causes.ts";
import { siblingSort } from "../../lib/sort.ts";
import type { ApiAlert } from "@/lib/data-source/api";

/** `target` is the node as long as there is one. `since` is when the row was written, in milliseconds. */
export type Past = ApiAlert & { target: string | null; since: number };
type Cause = { nodeUid?: string | null; checkKey?: string | null };
export type PastGroup<P extends Past> = { id: string; kind: P["eventKind"]; /** The row that stands for all of them. */ own: P; others: P[]; /** The uid of the host whose Docker had stopped. */ docker?: string };

// Shorter than this, nobody is told of a failure and no outage is recorded (SETTLE_MS in notify/plan.ts).
const SHORT_MS = 60_000;
const same = (a: Cause, b: Cause) => a.nodeUid === b.nodeUid && a.checkKey === b.checkKey;

export function groupPast<P extends Past>(rows: P[], nodes: Record<string, LabNode>, edges: LabEdge[]): PastGroup<P>[] {
  const of = new Map<string, { key: string; cause: Cause }>();
  const note = (row: P, key: string, cause: Cause) => { if (row.incidentId) of.set(row.incidentId, { key, cause }); };
  // Short failures that began together. The topology says which one explains the others.
  const short = rows.filter(row => row.eventKind === "opened" && !row.outageId && row.target && row.checkKey).sort((a, b) => a.since - b.since);
  for (let from = 0, to = 0; from < short.length; from = to) {
    while (to < short.length && short[to].since - short[from].since <= SHORT_MS && !short.slice(from, to).some(row => same(row, short[to]))) to++;
    for (const { cause, others } of findOutages(nodes, edges, short.slice(from, to).map(row => ({ nodeId: row.target!, checkKey: row.checkKey!, since: row.since, row })), siblingSort))
      for (const { row } of [cause.row, ...others].filter(one => !!one)) note(row, cause.row?.row.id ?? row.id, cause.row?.row ?? row);
  }
  for (const row of rows) if (row.outageId && row.cause) note(row, row.outageId, row.cause);

  const groups = new Map<string, { kind: P["eventKind"]; cause?: Cause; rows: P[] }>();
  for (const row of rows) {
    const found = row.eventKind === "opened" || row.eventKind === "recovered" ? row.outageId && row.cause ? { key: row.outageId, cause: row.cause } : of.get(row.incidentId ?? "") : undefined;
    const key = found ? found.key + "/" + row.eventKind : row.id, group = groups.get(key);
    if (group) group.rows.push(row); else groups.set(key, { kind: row.eventKind, cause: found?.cause, rows: [row] });
  }
  return [...groups].map(([id, { kind, cause, rows }]) => {
    // It began with the first failure and was over with the last recovery.
    rows.sort((a, b) => kind === "recovered" ? b.since - a.since : a.since - b.since);
    // Nothing watches Docker itself, so it has no row. Any other cause without one is still failing while some of the rest are back.
    const docker = cause?.checkKey === "docker" ? cause.nodeUid ?? undefined : undefined, own = rows.find(row => cause && same(row, cause)) ?? rows[0];
    return { id, kind, own, docker, others: rows.filter((row, i) => (docker || !same(row, own)) && rows.findIndex(one => same(one, row)) === i) };
  });
}
