// Turns agent silence into health readings. Runs more often than the collector
// sweep: nothing is called here, unless a host has gone quiet and its owner
// named a port to try.

import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { nodes } from "../db/schema.js";
import { emitEvent } from "../events.js";
import { tcpAdapter } from "../health/adapters/tcp.js";
import { primaryCheck } from "../health/current.js";
import { recordChecks } from "../health/incidents.js";
import type { HealthRecord } from "../health/types.js";
import { env } from "../lib/env.js";
import { agentStatus, isAgentProbe, SAVE_EVERY_MS, type AgentProbe, type AgentState } from "./policy.js";
import { observedFrom } from "./report.js";
import { agentOf, clock, loadAgents, restartWait, saveAgents, stateOf, type Live } from "./store.js";

type NodeRow = typeof nodes.$inferSelect;
type Observed = Record<string, unknown> & { health?: HealthRecord & { awaitingCheck?: boolean } };

const EVERY_MS = 5_000;
const PORT_EVERY_MS = 30_000;
let timer: NodeJS.Timeout | null = null;
let running = false;
let beat = 0;

export function startAgentMonitor() {
  if (timer) return;
  restartWait();
  beat = clock();
  void loadAgents().catch(e => console.error("[agents] load failed:", e));
  timer = setInterval(() => void tick(), EVERY_MS);
}

export function stopAgentMonitor() {
  if (timer) clearInterval(timer);
  timer = null;
}

async function tick() {
  // A suspended machine or a blocked process heard nobody. Do not blame them.
  const now = clock();
  if (now - beat > 4 * EVERY_MS) restartWait();
  beat = now;
  if (running) return;
  running = true;
  try {
    await saveAgents();
    if (!env.HEALTH_ENABLED) return;
    const rows = await db.select().from(nodes).where(and(isNull(nodes.archivedAt),
      sql`${nodes.meta}->'probe'->>'transport' = 'agent'`));
    await Promise.all(rows.map(judge));
  } catch (e) {
    console.error("[agents] tick failed:", e);
  } finally {
    running = false;
  }
}

async function tryPort(node: NodeRow, agent: Live, probe: AgentProbe) {
  const target = `${probe.host ?? (node.meta.manual as { ip?: string } | undefined)?.ip}:${probe.checkPort}`;
  if (agent.port?.target === target && clock() - agent.port.at < PORT_EVERY_MS) return;
  const timeoutMs = Math.min(env.HEALTH_TIMEOUT_MS, EVERY_MS - 1000);
  const result = await tcpAdapter.probe({ type: "tcp", host: probe.host, port: probe.checkPort },
    { node, signal: AbortSignal.timeout(timeoutMs), timeoutMs });
  // A report that arrived meanwhile has settled the question.
  if (["lost", "stopped"].includes(stateOf(agent, probe))) agent.port = { at: clock(), target, open: result.status === "ok" };
}

async function judge(node: NodeRow) {
  const probe = node.meta.probe;
  if (node.meta.maintenance || !isAgentProbe(probe)) return;
  const agent = agentOf(node.uid);
  if (agent && ["lost", "stopped"].includes(stateOf(agent, probe))) {
    if (probe.checkPort) await tryPort(node, agent, probe);
    else delete agent.port;
  }
  const state = stateOf(agent, probe);
  if (state === "waiting") return;
  const { status, message } = agentStatus[state];
  const last = (node.meta.observed as Observed | undefined)?.health;
  const age = Math.abs(Date.now() - Date.parse(last?.lastCheckedAt ?? ""));
  if (last && !last.awaitingCheck && last.status === status && last.message === message && age < SAVE_EVERY_MS) return;
  await save(node.uid, state, agent);
}

// The collector writes the same bag for software checks. Read it again under
// the row lock and touch only what belongs to this check.
async function save(uid: string, state: AgentState, agent: Live | undefined) {
  const { status, message } = agentStatus[state];
  const changed = await db.transaction(async tx => {
    const [node] = await tx.select().from(nodes).where(and(eq(nodes.uid, uid), isNull(nodes.archivedAt))).for("update");
    if (!node || node.meta.maintenance || !isAgentProbe(node.meta.probe)) return false;
    const observed = (node.meta.observed ?? {}) as Observed;
    const record: HealthRecord = { status, message, lastCheckedAt: new Date().toISOString(), source: "agent" };
    const heard = state === "ok" || state === "duplicate";
    const meta = { ...node.meta, observed: {
      ...observed, ...(agent && heard ? observedFrom(agent.report.host, agent.report.metrics ?? {}) : {}), health: record,
    } };
    await tx.update(nodes).set({ meta, updatedAt: new Date(), ...(primaryCheck(meta) === "infra" ? { status } : {}) })
      .where(eq(nodes.uid, uid));
    const incident = await recordChecks(tx, node, new Map([["infra", status]]));
    const last = observed.health;
    return incident || last?.awaitingCheck || last?.status !== status || last?.message !== message;
  });
  if (changed) emitEvent({ type: "health.changed" });
}
