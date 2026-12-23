import type { HealthRecord, HealthStatus, ProbeConfig } from "./types.js";
import { isProbeConfig } from "../lib/monitored.js";
import { isAgentProbe, SAVE_EVERY_MS } from "../agents/policy.js";
import { effectivePeriod } from "./software-policy.js";

type Meta = Record<string, unknown>;
type Reading = HealthRecord & { awaitingCheck?: boolean; startedAt?: number; consecutiveFailures?: number };
type Observed = { health?: Reading; software?: Record<string, { health?: Reading }> };
export type HealthPolicy = { enabled: boolean; intervalMs: number; freshnessMultiplier: number };
type State = HealthStatus | "maintenance" | "unmonitored";
type Reason = "maintenance" | "unmonitored" | "disabled" | "pending" | "invalidTime" | "stale" | "result";
type Check = { status: State; reason: Reason; periodMs: number; validForMs: number };

export function validMultiplier(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= 10;
}

// Keep display order independent of JSONB key order and of which checks have run.
export function checkKeys(meta: Meta): string[] {
  const sw = (meta.softwareProbes ?? {}) as Meta;
  const installed = Array.isArray(meta.software) ? meta.software : [meta.software];
  const keys = new Set<string>();
  if (isProbeConfig(meta.probe)) keys.add("infra");
  for (const id of [...installed, ...Object.keys(sw).sort()]) {
    if (typeof id === "string" && id !== "infra" && isProbeConfig(sw[id])) keys.add(id);
  }
  return [...keys];
}

export function primaryCheck(meta: Meta, keys = checkKeys(meta)): string | null {
  const requested = meta.statusPrimary;
  return typeof requested === "string" && keys.includes(requested) ? requested : keys[0] ?? null;
}

function judge(reading: Reading | undefined, validFor: number, now: number,
  paused: boolean, enabled: boolean): Pick<Check, "status" | "reason"> {
  if (paused) return { status: "maintenance", reason: "maintenance" };
  if (!enabled) return { status: "unknown", reason: "disabled" };
  if (!reading || reading.awaitingCheck) return { status: "unknown", reason: "pending" };
  const checked = Date.parse(reading.lastCheckedAt);
  if (!Number.isFinite(checked) || checked > now) return { status: "unknown", reason: "invalidTime" };
  if (now - checked > validFor) return { status: "unknown", reason: "stale" };
  return { status: reading.status, reason: "result" };
}

// Derived on read, including when the collector is stopped. Never alters
// stored measurements, inventory edit versions, or alert history.
export function currentHealth(meta: Meta, policy: HealthPolicy, now: number) {
  const observed = (meta.observed ?? {}) as Observed;
  const sw = (meta.softwareProbes ?? {}) as Record<string, ProbeConfig>;
  const keys = checkKeys(meta);
  const primary = primaryCheck(meta, keys);
  const checks: Record<string, Check> = Object.create(null);
  const extraFailures: string[] = [];
  for (const key of keys) {
    const infra = key === "infra";
    const probe = infra ? meta.probe as ProbeConfig : sw[key];
    const reading = infra ? observed.health : observed.software?.[key]?.health;
    const periodMs = isAgentProbe(probe) ? SAVE_EVERY_MS
      : infra ? policy.intervalMs : effectivePeriod(probe, policy.intervalMs);
    const multiplier = validMultiplier(probe.freshnessMultiplier) ? probe.freshnessMultiplier : policy.freshnessMultiplier;
    const validForMs = periodMs * multiplier;
    const result = judge(reading, validForMs, now, !!meta.maintenance, policy.enabled);
    checks[key] = { ...result, periodMs, validForMs };
    if (key !== primary && result.status === "err") extraFailures.push(key);
  }
  const fallback = meta.maintenance ? "maintenance" : "unmonitored";
  return {
    status: primary ? checks[primary].status : fallback,
    reason: primary ? checks[primary].reason : fallback,
    primary, checks, extraFailures,
  };
}

// Preserve the previous result for the detail view but force a new attempt
// and a new failure streak on the first sweep after resuming.
export function awaitRecheck(meta: Meta): Meta {
  const observed = structuredClone((meta.observed ?? {}) as Observed);
  for (const reading of [observed.health, ...Object.values(observed.software ?? {}).map(s => s?.health)]) {
    if (!reading) continue;
    reading.awaitingCheck = true;
    delete reading.startedAt;
    delete reading.consecutiveFailures;
  }
  // Also invalidate an in-flight first check when there was no sample to mark.
  if (primaryCheck(meta)) Object.assign(observed, { recheckRequestedAt: new Date().toISOString() });
  return { ...meta, observed };
}
