import type { HealthRecord, HealthStatus, ProbeConfig } from "./types.js";

interface SoftwareReading extends HealthRecord {
  startedAt?: number;
  consecutiveFailures?: number;
  samples?: { at: string; status: HealthStatus }[];
}

// Round up to the next sweep using the same early-start tolerance as due().
function earliest(probe: ProbeConfig, sweep: number) {
  const period = Number(probe.intervalMs);
  return Number.isFinite(period) && period > sweep ? period - Math.min(500, sweep / 10) : 0;
}

export function effectivePeriod(probe: ProbeConfig, sweep: number) {
  return Math.max(1, Math.ceil(earliest(probe, sweep) / sweep)) * sweep;
}

// Evaluate at sweep start so a slow response doesn't cost an extra interval.
export function due(probe: ProbeConfig, previous: SoftwareReading | undefined, now: number, sweep: number) {
  const last = previous?.startedAt;
  return !last || now < last || now - last >= earliest(probe, sweep);
}

export function softwareReading(probe: ProbeConfig, previous: SoftwareReading | undefined,
  result: HealthRecord, startedAt: number): SoftwareReading {
  const n = Number(probe.failureThreshold);
  const threshold = Number.isInteger(n) && n >= 1 && n <= 30 ? n : 1;
  const consecutiveFailures = result.status === "err" ? (previous?.consecutiveFailures ?? 0) + 1 : 0;
  // Surface a failed attempt immediately as a warning until the threshold is reached.
  const status = consecutiveFailures > 0 && consecutiveFailures < threshold ? "warn" : result.status;
  const samples = (previous?.samples ?? []).slice(-29);
  samples.push({ at: result.lastCheckedAt, status: result.status });
  return { ...result, status, startedAt, consecutiveFailures, samples };
}
