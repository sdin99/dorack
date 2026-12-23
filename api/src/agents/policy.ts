// When an agent's silence means what. Pure, so the thresholds can be tested
// without waiting for them.

import type { HealthStatus, ProbeConfig } from "../health/types.js";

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

export type AgentState = "ok" | "late" | "duplicate" | "stopped" | "lost" | "waiting" | "disconnected";

export const agentStatus: Record<AgentState, { status: HealthStatus; message: string }> = {
  ok: { status: "ok", message: "agent reporting" },
  late: { status: "warn", message: "agent signal is late" },
  duplicate: { status: "warn", message: "two hosts report as the same agent" },
  stopped: { status: "warn", message: "agent stopped, the host still answers" },
  lost: { status: "err", message: "agent signal lost" },
  waiting: { status: "unknown", message: "waiting for the agent" },
  disconnected: { status: "unknown", message: "no agent connected" },
};

// `reported` is false until the first report after a restart. The app was not
// listening before that, so the wait starts over instead of raising an alert.
export function agentState(now: {
  quietMs: number; reported: boolean; lostAfterMs: number; duplicate: boolean; hostAnswers?: boolean;
}): AgentState {
  if (now.quietMs >= now.lostAfterMs) return now.hostAnswers ? "stopped" : "lost";
  if (!now.reported) return "waiting";
  if (now.quietMs >= LATE_AFTER_MS) return "late";
  return now.duplicate ? "duplicate" : "ok";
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
