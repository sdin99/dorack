// When an agent's silence means what. Pure, so the thresholds can be tested
// without waiting for them.

import type { HealthStatus, ProbeConfig } from "../health/types.js";
import type { DockerFacts } from "./containers.js";

// The agent reports on its own, so this check has no address to call. The
// optional port only tells a dead host apart from a dead agent.
export interface AgentProbe extends ProbeConfig {
  type: "system";
  transport: "agent";
  lostAfterMs?: number;
  checkPort?: number;
  host?: string;
}

export const LATE_AFTER_MS = 15_000;
export const LOST_AFTER_MS = [30_000, 60_000, 180_000];
export const DEFAULT_LOST_AFTER_MS = 60_000;
// Unchanged readings reach the database this often, not with every report.
export const SAVE_EVERY_MS = 60_000;
export const DUPLICATE_FOR_MS = 10 * 60_000;

export function isAgentProbe(value: unknown): value is AgentProbe {
  const probe = value as ProbeConfig | null | undefined;
  return probe?.type === "system" && probe.transport === "agent";
}

// A container on a host with an agent. Judged by the list that agent sends.
export interface ContainerProbe extends ProbeConfig {
  type: "system";
  transport: "container";
  hostUid: string;
  container: string;
}

export function isContainerProbe(value: unknown): value is ContainerProbe {
  const probe = value as ProbeConfig | null | undefined;
  return probe?.type === "system" && probe.transport === "container";
}

// Nothing to call: agents/monitor.ts judges these instead of the collector.
export const isReported = (value: unknown) => isAgentProbe(value) || isContainerProbe(value);

/** A machine whose readings are kept: it has an agent or node_exporter. */
export const hasUsage = (probe: unknown) => isAgentProbe(probe) || (!isReported(probe) && (probe as { type?: string } | null)?.type === "system");

export function containerProbeError(probe: ContainerProbe): string | undefined {
  const allowed = ["type", "transport", "hostUid", "container", "freshnessMultiplier"];
  const unknown = Object.keys(probe).find(key => !allowed.includes(key));
  if (unknown) return `a container check has no "${unknown}"`;
  if (typeof probe.hostUid !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(probe.hostUid)) {
    return "hostUid must be the uid of the node whose agent lists the container";
  }
  if (typeof probe.container !== "string" || !/^[^\s/]{1,128}$/.test(probe.container)) {
    return "container must be the name of a container";
  }
}

export function agentProbeError(probe: AgentProbe): string | undefined {
  const allowed = ["type", "transport", "lostAfterMs", "checkPort", "host", "freshnessMultiplier"];
  const unknown = Object.keys(probe).find(key => !allowed.includes(key));
  if (unknown) return `an agent check has no "${unknown}"`;
  if (probe.lostAfterMs !== undefined && !LOST_AFTER_MS.includes(probe.lostAfterMs)) {
    return `lostAfterMs must be one of: ${LOST_AFTER_MS.join(", ")}`;
  }
  const port = probe.checkPort;
  if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) {
    return "checkPort must be an integer from 1 to 65535";
  }
  if (probe.host !== undefined && (typeof probe.host !== "string" || !/^[^\s/@]{1,253}$/.test(probe.host))) {
    return "host must be a host name or an IP address";
  }
}

export type AgentState = "ok" | "late" | "duplicate" | "stopped" | "lost" | "shutdown" | "quit" | "waiting" | "disconnected";
/** The states of an agent that should report and does not. */
export const isSilent = (state: AgentState) => ["stopped", "lost", "shutdown", "quit"].includes(state);

export const agentStatus: Record<AgentState, { status: HealthStatus; message: string }> = {
  ok: { status: "ok", message: "agent reporting" },
  late: { status: "warn", message: "agent signal is late" },
  duplicate: { status: "warn", message: "two hosts report as the same agent" },
  stopped: { status: "warn", message: "agent stopped, the host still answers" },
  lost: { status: "err", message: "agent signal lost" },
  // Whoever broke into a host could say this too, so it raises the same alert.
  shutdown: { status: "err", message: "the host said it was shutting down" },
  quit: { status: "err", message: "the agent said it was being stopped" },
  waiting: { status: "unknown", message: "waiting for the agent" },
  disconnected: { status: "unknown", message: "no agent connected" },
};

// `reported` is false until the first report after a restart. The app was not
// listening before that, so the wait starts over instead of raising an alert.
export function agentState(now: {
  quietMs: number; reported: boolean; lostAfterMs: number; duplicate: boolean; hostAnswers?: boolean; stopping?: "host" | "agent";
}): AgentState {
  if (now.quietMs >= now.lostAfterMs) {
    if (now.hostAnswers) return "stopped";
    return now.stopping === "host" ? "shutdown" : now.stopping ? "quit" : "lost";
  }
  if (!now.reported) return "waiting";
  if (now.quietMs >= LATE_AFTER_MS) return "late";
  return now.duplicate ? "duplicate" : "ok";
}

// Recreating a container for an update takes a moment. That is no failure.
export const CONTAINER_DOWN_AFTER_MS = 30_000;

type Reading = { status: HealthStatus; message: string };
export const dockerDown: Reading = { status: "err", message: "Docker does not answer" };

// Null means nothing is known yet, so the last reading stays.
export function containerState(name: string, docker: DockerFacts | undefined, host: AgentState): Reading | null {
  if (host === "waiting") return null;
  if (host === "disconnected") return agentStatus.disconnected;
  // The host itself raises the alert. One for each of its containers would not help.
  if (isSilent(host)) return { status: "unknown", message: "the agent on its host is silent" };
  if (docker?.state === "down") return dockerDown;
  if (docker?.state !== "on") return { status: "unknown", message: "containers are not listed" };
  const found = docker.containers?.find(c => c.name === name);
  if (!found) return (docker.total ?? 0) > (docker.containers?.length ?? 0)
    ? { status: "unknown", message: "containers are not listed" } : { status: "err", message: "container not found" };
  if (found.state === "restarting") return { status: "warn", message: "container restarting" };
  if (found.state === "paused") return { status: "warn", message: "container paused" };
  if (found.state !== "running") {
    return { status: "err", message: "container stopped" + (found.exitCode ? ` (exit ${found.exitCode})` : "") };
  }
  return found.health === "unhealthy" ? { status: "warn", message: "container unhealthy" }
    : { status: "ok", message: "container running" };
}

// Every process start has its own instance ID. A restart moves on to a new one
// for good; only two running copies of one key take turns.
export function takesTurns(seen: Map<string, number>, current: string | undefined, instance: string, now: number) {
  for (const [id, at] of seen) if (now - at > DUPLICATE_FOR_MS) seen.delete(id);
  const returned = instance !== current && seen.has(instance);
  seen.set(instance, now);
  if (seen.size > 8) seen.delete(seen.keys().next().value!);
  return returned;
}
