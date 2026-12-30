// Health collector — periodic in-process poller.
//
// Every interval it probes the nodes that opted in (via meta.probe and/or
// meta.softwareProbes), writes the results to meta.observed.health (infra)
// and meta.observed.software[swId].health (per-software, B-3), and flips
// node.status only when the primary aspect's status changes. Nodes without
// ANY probe are never touched.
//
// Ownership boundary: the collector owns meta.observed.* (machine-produced
// data). The UI owns meta.manual.* (user-declared display fields) and root
// config keys (probe/softwareProbes/iconKind/idAuto/statusPrimary). The
// PATCH route strips incoming meta.observed so a stale UI write can never
// clobber what we persist here.

import { isDeepStrictEqual } from "node:util";
import { and, eq, isNull } from "drizzle-orm";
import { recordChecks } from "./incidents.js";
import { emitEvent } from "../events.js";
import { collectorPolicy } from "../lib/node-write.js";
import { currentHealth, primaryCheck } from "./current.js";
import { isProbeConfig } from "../lib/monitored.js";
import { hasUsage, isReported } from "../agents/policy.js";
import { programApi, versionKey } from "../lib/program-apis.js";
import { countFailures, due, softwareReading } from "./software-policy.js";
import { db } from "../db/index.js";
import { nodes } from "../db/schema.js";
import { env } from "../lib/env.js";
import { loopDone, loopStarted, loopStopped } from "../lib/loops.js";
import { getAdapter } from "./registry.js";
import type { DiscoveredNode, HealthRecord, HealthStatus, ProbeConfig } from "./types.js";
import { reconcileDiscovered } from "./discovery.js";
import { record, silent } from "../usage/runtime.js";
import type { Sample } from "../usage/samples.js";

type NodeRow = typeof nodes.$inferSelect;

let timer: NodeJS.Timeout | null = null;
let running = false; // re-entrancy guard: skip a tick if the previous sweep is still in flight

export function startCollector(): void {
  if (!env.HEALTH_ENABLED) {
    console.log("[health] collector disabled (DORACK_HEALTH_ENABLED=false)");
    return;
  }
  if (timer) return; // idempotent — never double-start
  console.log(`[health] collector on, interval=${env.HEALTH_INTERVAL_MS}ms`);
  loopStarted("checks", env.HEALTH_INTERVAL_MS);
  timer = setInterval(() => void tick(), env.HEALTH_INTERVAL_MS);
  void tick(); // run once shortly after boot
}

export function stopCollector(): void {
  loopStopped("checks");
  if (timer) clearInterval(timer);
  timer = null;
}

async function tick(): Promise<void> {
  if (running) return; // previous sweep still going → skip this beat
  running = true;
  let read = false;
  try {
    const rows = await db.select().from(nodes).where(isNull(nodes.archivedAt));
    read = true;
    // A node is a target if it has EITHER an infra probe or any software
    // probe set. Both are polled in the same sweep.
    const targets = rows.filter((n) => {
      const meta = (n.meta ?? {}) as Record<string, unknown>;
      if (isProbeConfig(meta.probe) && !isReported(meta.probe)) return true;
      const sw = (meta.softwareProbes ?? {}) as Record<string, unknown>;
      return Object.values(sw).some(isProbeConfig);
    });
    await Promise.all(targets.map(probeNode));
  } catch (e) {
    console.error("[health] tick failed:", e);
  } finally {
    running = false;
    // One node that cannot be saved does not mean that nothing is checked.
    if (read) loopDone("checks");
  }
}


// Run one probe (infra or one software's). Returns the health record plus any
// adapter-provided observed extras (e.g. observed.k8s for the k8s adapter,
// observed.metrics for proxmox).
async function runProbe(node: NodeRow, cfg: ProbeConfig): Promise<{
  record: HealthRecord;
  extra?: Record<string, unknown>;
  usage?: Sample;
  discovered?: { nodes?: DiscoveredNode[]; kindsRead?: string[] };
}> {
  const adapter = getAdapter(cfg.type);
  const timeoutMs = typeof cfg.timeoutMs === "number" ? cfg.timeoutMs : env.HEALTH_TIMEOUT_MS;
  const now = (): string => new Date().toISOString();
  if (!adapter) {
    return { record: { status: "unknown", message: `no adapter for probe type "${cfg.type}"`, lastCheckedAt: now(), source: cfg.type } };
  }
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await adapter.probe(cfg, { node, signal: ac.signal, timeoutMs });
    return {
      record: { status: r.status, latencyMs: r.latencyMs, message: r.message, lastCheckedAt: now(), source: cfg.type },
      extra: r.observed,
      usage: r.usage,
      discovered: r.discovered,
    };
  } catch (e) {
    return { record: { status: "err", message: e instanceof Error ? e.message : String(e), lastCheckedAt: now(), source: cfg.type } };
  } finally {
    clearTimeout(t);
  }
}

// One sweep of one node: run its infra probe + each of its software probes
// in parallel, then persist all results in a single DB write to keep
// observed.* atomic per node.
async function probeNode(node: NodeRow): Promise<void> {
  const meta = (node.meta as Record<string, unknown>) ?? {};
  // Maintenance flag — operator-set pause. Skip probing entirely so
  // observed.health and node.status reflect the last known state and don't
  // accumulate misleading "err" readings while a host is intentionally
  // down. Resuming maintenance lets the next collector tick refresh.
  if (meta.maintenance) return;
  const swProbes = (meta.softwareProbes ?? {}) as Record<string, unknown>;

  const swEntries = Object.entries(swProbes).filter(([, cfg]) => isProbeConfig(cfg));
  const observed = meta.observed as { health?: HealthRecord; software?: Record<string, { health?: HealthRecord }> } | undefined;
  // An agent reports by itself; agents/monitor.ts judges it.
  const base = isProbeConfig(meta.probe) && !isReported(meta.probe) ? meta.probe : undefined;
  const infraTask = base && runProbe(node, base)
    .then(r => ({ ...r, record: countFailures(base, observed?.health, r.record) }));
  const startedAt = Date.now();
  let checked = false;
  const swTasks = swEntries.map(async ([swId, cfg]) => {
    const probe = cfg as ProbeConfig;
    const previous = observed?.software?.[swId];
    if (previous?.health && !due(probe, previous.health, startedAt, env.HEALTH_INTERVAL_MS)) {
      return [swId, { record: previous.health, extra: previous, skipped: true }] as const;
    }
    checked = true;
    const result = await runProbe(node, probe);
    const record = softwareReading(probe, previous?.health, result.record, startedAt);
    // Keep the last successful snapshot (and its original timestamp) during an outage.
    // A program that is down has no models in memory, but still its version.
    // An MCP server still has its tools.
    const version = programApi(probe.type) && (previous as Record<string, unknown> | undefined)?.[versionKey(swId)];
    const extra = result.extra ?? (["postgresql", "mcp"].includes(probe.type) ? previous : version ? { [versionKey(swId)]: version } : undefined);
    return [swId, { extra, record }] as const;
  });

  const [infra, ...swResults] = await Promise.all([infraTask, ...swTasks]);
  if (!infra && !checked) return;
  if (!await persist(node, infra, swResults)) {
    // An agent's reading may have been saved during this sweep. That changes
    // the row but not what these checks measured, so save them beside it.
    const fresh = isReported(meta.probe) && await sameTargets(node);
    if (!fresh || !await persist(fresh, infra, swResults)) return;
  }

  if (infra?.usage) record(node.uid, infra.usage);
  else if (infra?.record.status === "err" && hasUsage(base)) silent(node.uid);

  // Reconcile after persisting, and never instead of it: a discovery that
  // throws must not cost this node its health reading. Failures are logged
  // and the next tick tries again — the reconciler is idempotent by
  // construction, since ids come from coordinates.
  if (infra?.discovered?.nodes) {
    try {
      const r = await reconcileDiscovered(node.id, infra.discovered.nodes, infra.discovered.kindsRead ?? [], node.uid);
      const changed = r.created.length + r.equipped.length + r.returned.length + r.gone.length;
      if (changed > 0) {
        // eslint-disable-next-line no-console
        console.log(
          `[discovery] ${node.id}: +${r.created.length} created, ${r.equipped.length} given a probe, ` +
          `${r.returned.length} returned, ${r.gone.length} marked gone, ${r.claimed.length} already owned`,
        );
      }
    } catch (e) {
      console.warn(`[discovery] ${node.id} failed:`, e instanceof Error ? e.message : e);
    }
  }
}

async function sameTargets(node: NodeRow): Promise<NodeRow | false> {
  const [row] = await db.select().from(nodes).where(and(eq(nodes.uid, node.uid), isNull(nodes.archivedAt)));
  const measured = ({ id, name, meta: { observed, ...settings } }: NodeRow) =>
    ({ id, name, settings, software: (observed as { software?: unknown } | undefined)?.software });
  return !!row && isDeepStrictEqual(measured(row), measured(node)) && row;
}

// Persist all aspects' results in one write. observed.* is owned entirely
// by the collector so we can replace its keys without merging — anything the
// UI tried to send was already stripped by the PATCH route.
//   - meta.observed.health        → infra probe record  (omitted if no infra probe)
//   - meta.observed.{adapter keys} → infra extras       (e.g. observed.k8s, observed.metrics)
//   - meta.observed.software[swId] → { health, ...extras } per software probe
//   - node.status                  → PRIMARY aspect's status (statusPrimary,
//                                    fallback infra → first software)
export async function persist(
  node: NodeRow,
  infra: { record: HealthRecord; extra?: Record<string, unknown> } | undefined,
  swResults: Array<readonly [string, { record: HealthRecord; extra?: Record<string, unknown>; skipped?: boolean }]>,
): Promise<boolean> {
  const meta = (node.meta ?? {}) as Record<string, unknown>;
  const observed = (meta.observed ?? {}) as Record<string, unknown>;

  // Build observed.software: each swId → { health, ...extras }. Software
  // bag is REPLACED (not merged with current) so removing a software probe
  // is reflected here; the PATCH route already nulled it on its own path,
  // but a tick mid-removal still converges.
  if (meta.maintenance) return false;
  const results = new Map<string, HealthStatus>();
  if (infra) results.set("infra", infra.record.status);
  const obsSoftware: Record<string, unknown> = {};
  for (const [swId, r] of swResults) {
    if (!r.skipped) results.set(swId, r.record.status);
    obsSoftware[swId] = { ...(r.extra ?? {}), health: r.record };
  }

  // Build observed root: keep current adapter-extras for infra (unless a new
  // probe overrides them), set health if infra ran, set software bag.
  const newObserved: Record<string, unknown> = { ...observed };
  if (infra) {
    Object.assign(newObserved, infra.extra ?? {});
    newObserved.health = infra.record;
  }
  newObserved.software = obsSoftware;
  delete newObserved.recheckRequestedAt;

  const primaryKey = primaryCheck(meta);
  const primaryRecord = primaryKey === "infra" ? infra?.record
    : swResults.find(([id]) => id === primaryKey)?.[1].record;

  const statusChanged = primaryRecord && node.status !== primaryRecord.status;

  const committed = await db.transaction(async tx => {
    // Reject a delayed sweep before it can create a phantom alert.
    const [saved] = await tx.update(nodes).set({
      ...(statusChanged ? { status: primaryRecord.status } : {}),
      meta: { ...meta, observed: newObserved }, updatedAt: new Date(),
    }).where(and(isNull(nodes.archivedAt), eq(nodes.uid, node.uid), eq(nodes.id, node.id),
      eq(nodes.name, node.name), eq(nodes.meta, node.meta))).returning({ uid: nodes.uid });
    if (!saved) return null;
    // A slow sibling probe can outlive the validity of an earlier sample.
    // Use the same freshness and target checks as the inventory, under lock.
    const { checks } = currentHealth({ ...meta, observed: newObserved }, collectorPolicy, Date.now());
    const fresh = new Map([...results].filter(([key]) => checks[key]?.reason === "result"));
    return { incident: await recordChecks(tx, node, fresh) };
  });
  if (!committed) return false;
  const previous = observed.software as Record<string, { health?: HealthRecord }> | undefined;
  const changed = Array.from(results).some(([key, status]) =>
    (key === "infra" ? (observed.health as HealthRecord | undefined) : previous?.[key]?.health)?.status !== status);
  if (changed || committed.incident || observed.recheckRequestedAt) emitEvent({ type: "health.changed" });
  return true;
}
