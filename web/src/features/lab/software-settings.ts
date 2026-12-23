import type { ApiNode, PostgresInfo, ProbeTestResult } from "@/lib/data-source/api";
import { customId, customOf, type CustomSoftware } from "../../../../api/src/lib/custom-software";
import { SOFTWARE, defaultProbeType, isWidget, softwareIds, softwareProbeType, type FieldDef, type FieldMode } from "./node-detail-schema";

export type Probe = Record<string, unknown> & {
  type: string;
  host?: string;
  database?: string;
  port?: number;
  url?: string;
  expect?: number | number[];
  node?: string;
  namespace?: string;
  intervalMs?: number;
  timeoutMs?: number;
  freshnessMultiplier?: number;
  failureThreshold?: number;
};
interface Profile {
  custom?: CustomSoftware;
  fieldModes?: Record<string, FieldMode>;
  memo?: string;
  edgeIds?: string[];
  endpoint?: Probe;
}
interface Health extends ProbeTestResult {
  lastCheckedAt: string;
  samples?: { at: string; status: ProbeTestResult["status"] }[];
  consecutiveFailures?: number;
}
export type SoftwareNode = ApiNode & {
  meta: {
    probe?: Probe;
    maintenance?: { since?: string };
    statusPrimary?: string;
    iconKind?: string | null;
    manual?: Record<string, string | number>;
    softwareProbes?: Record<string, Probe>;
    softwareSettings?: Record<string, Profile>;
    observed?: { health?: Health; software?: Record<string, Partial<PostgresInfo> & { health?: Health }> };
  };
};

export function fieldsFor(id: string) {
  return (SOFTWARE[id]?.entries ?? []).filter((e): e is FieldDef => !isWidget(e) && (e.source === "manual" || !!e.selectable));
}

export function makeDraft(node: SoftwareNode, id: string) {
  const infra = id === "infra";
  const profile = infra ? undefined : node.meta.softwareSettings?.[id];
  const active = infra ? node.meta.probe : node.meta.softwareProbes?.[id];
  const p = active ?? profile?.endpoint;
  const type = p?.type ?? (infra ? defaultProbeType(node) : softwareProbeType(id));
  const ports: Record<string, number> = { postgresql: 5432, redis: 6379 };
  const manual = node.meta.manual ?? {};
  const fields: Record<string, string> = {};
  for (const def of fieldsFor(id)) fields[def.key] = String(manual[def.key] ?? "");
  return {
    custom: customId(id) ? customOf(node.meta, id) ?? { name: "", version: "", icon: "code" as const } : undefined,
    id, fields, type, memo: profile?.memo ?? "", edgeIds: profile?.edgeIds ?? [],
    fieldModes: profile?.fieldModes ?? {},
    database: p?.database ?? "",
    host: String(p?.host ?? ""), port: String(p?.port ?? (p ? "" : ports[id] ?? "")),
    url: p?.url ?? "", expect: String(p?.expect ?? ""), namespace: p?.namespace ?? node.name,
    pve: String(p?.node ?? manual.hostname ?? ""), monitor: !!active,
    timeout: p?.timeoutMs ?? 0, freshness: p?.freshnessMultiplier ?? 0,
    interval: p?.intervalMs ?? 0, threshold: p?.failureThreshold ?? 1,
  };
}
export type Draft = ReturnType<typeof makeDraft>;

export function endpoint(d: Draft): Probe {
  const host = d.host.trim();
  if (d.type === "postgresql") return { type: d.type, host, port: Number(d.port), database: d.database };
  const target: Probe = { type: d.type };
  if (["tcp", "system", "proxmox"].includes(d.type) && host) target.host = host;
  if (["tcp", "system"].includes(d.type) && d.port) target.port = Number(d.port);
  if (d.type === "http") {
    target.url = d.url.trim();
    if (d.expect.trim()) {
      const codes = d.expect.split(",").map(Number);
      target.expect = codes.length === 1 ? codes[0] : codes;
    }
  }
  if (d.type === "proxmox") target.node = d.pve.trim();
  if (d.type === "k8s") target.namespace = d.namespace.trim();
  return target;
}

export function validTarget(d: Draft, ip: string) {
  if (d.type === "http") {
    try {
      const u = new URL(d.url);
      return ["https:", "http:"].includes(u.protocol) && !u.username && !u.password &&
        (!d.expect.trim() || d.expect.split(",").every(c => /^[1-5]\d\d$/.test(c.trim())));
    } catch { return false; }
  }
  if (d.type === "k8s") return !!d.namespace.trim();
  if (d.type === "proxmox") return !!d.pve.trim();
  if (d.type !== "tcp" && d.type !== "system") return false;
  return !!(d.host.trim() || ip) && ((d.type === "system" && !d.port) ||
    (/^\d+$/.test(d.port) && Number(d.port) > 0 && Number(d.port) <= 65535));
}

// Both settings surfaces must preserve unedited protocol options and policy.
export function checkProbe(d: Draft, initial: Draft, previous?: Probe) {
  const changed = JSON.stringify(endpoint(d)) !== JSON.stringify(endpoint(initial));
  const probe: Probe = previous?.type === d.type ? { ...previous } : { type: d.type };
  if (changed || !previous) {
    for (const k of ["host", "port", "node", "namespace", "url", "expect", "database"]) delete probe[k];
    Object.assign(probe, endpoint(d));
  }
  if (d.timeout) probe.timeoutMs = d.timeout;
  else delete probe.timeoutMs;
  if (d.freshness) probe.freshnessMultiplier = d.freshness;
  else delete probe.freshnessMultiplier;
  if (d.id !== "infra") {
    if (d.interval) probe.intervalMs = d.interval;
    else delete probe.intervalMs;
  }
  if (d.id !== "infra" || d.threshold > 1) probe.failureThreshold = d.threshold;
  else delete probe.failureThreshold;
  return probe;
}

export function softwarePatch(node: SoftwareNode, d: Draft, initial: Draft) {
  const installed = softwareIds(node);
  const settings = node.meta.softwareSettings?.[d.id];
  const saved = node.meta.softwareProbes?.[d.id];
  const manual: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(d.fields)) {
    // Returning to automatic collection should not persist a transient edit.
    if (d.fieldModes[key] === "auto") continue;
    if (value !== initial.fields[key]) manual[key] = value.trim() || null;
  }
  const changed = JSON.stringify(endpoint(d)) !== JSON.stringify(endpoint(initial));
  const profile: Profile = { ...settings, memo: d.memo.trim(), edgeIds: d.edgeIds };
  if (d.custom) profile.custom = { ...d.custom, name: d.custom.name.trim(), version: d.custom.version.trim() };
  if (Object.keys(d.fieldModes).length) profile.fieldModes = d.fieldModes;
  const meta: Record<string, unknown> = { softwareSettings: { [d.id]: profile } };
  if (!installed.includes(d.id)) meta.software = [...installed, d.id];
  if (Object.keys(manual).length) meta.manual = manual;
  const probe = checkProbe(d, initial, saved ?? settings?.endpoint);
  if (d.monitor) {
    delete profile.endpoint;
    if (!saved || changed || d.timeout !== initial.timeout || d.freshness !== initial.freshness ||
        d.interval !== initial.interval || d.threshold !== initial.threshold) {
      meta.softwareProbes = { [d.id]: probe };
    }
  } else {
    // Keep the address available independently of the collector.
    if (d.custom && !validTarget(d, String(node.meta.manual?.ip ?? ""))) delete profile.endpoint;
    else profile.endpoint = probe;
    if (saved) meta.softwareProbes = { [d.id]: null };
  }
  return { meta };
}
