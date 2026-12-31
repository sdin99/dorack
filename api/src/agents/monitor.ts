// Turns agent silence into health readings. Runs more often than the collector
// sweep: nothing is called here, unless a host has gone quiet and its owner
// named a port to try.

import { isDeepStrictEqual } from "node:util";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { nodes } from "../db/schema.js";
import { emitEvent } from "../events.js";
import { tcpAdapter } from "../health/adapters/tcp.js";
import { primaryCheck } from "../health/current.js";
import { recordChecks } from "../health/incidents.js";
import type { HealthRecord, HealthStatus } from "../health/types.js";
import { env } from "../lib/env.js";
import { loopDone, loopStarted, loopStopped } from "../lib/loops.js";
import { containerFacts } from "./containers.js";
import {
  agentStatus, CONTAINER_DOWN_AFTER_MS, containerState, isAgentProbe, isContainerProbe, isSilent, SAVE_EVERY_MS,
  type AgentProbe, type ContainerProbe,
} from "./policy.js";
import { observedFrom } from "./report.js";
import { heardAgain, record, recordProcesses, silent } from "../usage/runtime.js";
import { freshDisks } from "../usage/disks.js";
import { sampleOf } from "../usage/samples.js";
import { agentOf, clock, loadAgents, restartWait, saveAgents, stateOf, type Live } from "./store.js";
import { advanceDorackUpdate, loadDorackUpdate } from "./dorack.js";
import { advanceUpdates, loadUpdates } from "./updates.js";

type NodeRow = typeof nodes.$inferSelect;
type Observed = Record<string, unknown> & { health?: HealthRecord & { awaitingCheck?: boolean } };

const EVERY_MS = 5_000;
const PORT_EVERY_MS = 30_000;
let timer: NodeJS.Timeout | null = null;
let running = false;
let beat = 0;
// When a container was first seen down, by its node.
const downSince = new Map<string, number>();

export function startAgentMonitor() {
  if (timer) return;
  restartWait();
  beat = clock();
  void loadAgents().then(loadUpdates).then(loadDorackUpdate).catch(e => console.error("[agents] load failed:", e));
  loopStarted("agents", EVERY_MS);
  timer = setInterval(() => void tick(), EVERY_MS);
}

export function stopAgentMonitor() {
  loopStopped("agents");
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
    await advanceUpdates();
    await advanceDorackUpdate();
    if (!env.HEALTH_ENABLED) return loopDone("agents");
    const rows = await db.select().from(nodes).where(and(isNull(nodes.archivedAt),
      sql`${nodes.meta}->'probe'->>'transport' in ('agent', 'container')`));
    await Promise.all(rows.map(judge));
    const judged = new Set(rows.map(node => node.uid));
    for (const uid of downSince.keys()) if (!judged.has(uid)) downSince.delete(uid);
    loopDone("agents");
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
  if (isSilent(stateOf(agent, probe))) agent.port = { at: clock(), target, open: result.status === "ok" };
}

// Readings are added to those before. A GPU that is gone must not stay.
const withoutGpus = { gpu: undefined, vram: undefined, gpus: undefined };

async function judge(node: NodeRow) {
  const probe = node.meta.probe, agent = agentOf(node.uid);
  const readings = agent?.unread.splice(0) ?? [];
  if (node.meta.maintenance) {
    downSince.delete(node.uid);
    return;
  }
  if (isContainerProbe(probe)) return judgeContainer(node, probe);
  if (!isAgentProbe(probe)) return;
  if (agent && isSilent(stateOf(agent, probe))) {
    if (probe.checkPort) await tryPort(node, agent, probe);
    else delete agent.port;
  }
  const state = stateOf(agent, probe);
  if (state === "waiting") return;
  const heard = state === "ok" || state === "duplicate";
  // Two machines that take turns would leave one history that is true of neither.
  if (state === "ok" || state === "late") {
    for (const { at, metrics, oom, processes } of readings) {
      const sample = sampleOf(metrics);
      record(node.uid, { ...sample, oom, disks: freshDisks(agent!.report.disks, sample) }, at);
      if (processes?.top?.length) recordProcesses(node.uid, processes.top, at);
    }
  } else if (isSilent(state)) silent(node.uid, state === "shutdown" ? "host" : state === "quit" ? "agent" : undefined);
  else heardAgain(node.uid);
  await save(node, agentStatus[state], agent && heard ? { ...withoutGpus, ...observedFrom(agent.report) } : {});
}

async function judgeContainer(node: NodeRow, probe: ContainerProbe) {
  const host = agentOf(probe.hostUid), docker = host?.report.docker;
  const reading = containerState(probe.container, docker, stateOf(host, undefined));
  if (reading?.status !== "err") downSince.delete(node.uid);
  if (!reading) return;
  if (reading.status === "err") {
    const since = downSince.get(node.uid) ?? clock();
    downSince.set(node.uid, since);
    if (clock() - since < CONTAINER_DOWN_AFTER_MS) return;
  }
  const found = docker?.containers?.find(c => c.name === probe.container);
  const { program, version, image } = found ? containerFacts(found) : {};
  await save(node, reading, found ? { image, versions: program && version ? { [program]: version } : {} } : {});
}

// The collector writes the same bag for software checks. Read it again under
// the row lock and touch only what belongs to this check.
async function save(judged: NodeRow, { status, message }: { status: HealthStatus; message: string }, readings: Record<string, unknown>) {
  const saved = judged.meta.observed as Observed | undefined, before = saved?.health;
  const age = Math.abs(Date.now() - Date.parse(before?.lastCheckedAt ?? ""));
  // The map marks a host with a GPU, and an agent's first report comes before
  // its GPU has answered. A minute without the mark would look like a mistake.
  const newGpu = readings.gpu !== undefined && readings.gpu !== saved?.gpu;
  if (!newGpu && before && !before.awaitingCheck && before.status === status && before.message === message && age < SAVE_EVERY_MS) return;
  const changed = await db.transaction(async tx => {
    const [node] = await tx.select().from(nodes).where(and(eq(nodes.uid, judged.uid), isNull(nodes.archivedAt))).for("update");
    if (!node || node.meta.maintenance || !isDeepStrictEqual(node.meta.probe, judged.meta.probe)) return false;
    const observed = (node.meta.observed ?? {}) as Observed;
    const record: HealthRecord = { status, message, lastCheckedAt: new Date().toISOString(), source: "agent" };
    const meta = { ...node.meta, observed: { ...observed, ...readings, health: record } };
    await tx.update(nodes).set({ meta, updatedAt: new Date(), ...(primaryCheck(meta) === "infra" ? { status } : {}) })
      .where(eq(nodes.uid, node.uid));
    const incident = await recordChecks(tx, node, new Map([["infra", status]]));
    const last = observed.health;
    return newGpu || incident || last?.awaitingCheck || last?.status !== status || last?.message !== message;
  });
  if (changed) emitEvent({ type: "health.changed" });
}
