import type { ApiNode, PostgresInfo, ProbeTestResult } from "@/lib/data-source/api";
import { customId, customOf, type CustomSoftware } from "../../../../api/src/lib/custom-software";
import { mcpUrl, type McpReading } from "../../../../api/src/lib/mcp-servers";
import { programApi, programUrl } from "../../../../api/src/lib/program-apis";
import { DEFAULT_LOST_AFTER_MS, isAgentProbe, isContainerProbe } from "../../../../api/src/agents/policy";
import { SOFTWARE, canonicalType, defaultProbeType, isWidget, softwareIds, softwareProbeType, type FieldDef, type FieldMode } from "./node-detail-schema";

export type Probe = Record<string, unknown> & {
  type: string;
  host?: string;
  database?: string;
  port?: number;
  url?: string;
  expect?: number | number[];
  node?: string;
  namespace?: string;
  service?: string;
  cronjob?: string;
  cnpg?: string;
  intervalMs?: number;
  timeoutMs?: number;
  freshnessMultiplier?: number;
  failureThreshold?: number;
  transport?: string;
  lostAfterMs?: number;
  checkPort?: number;
  hostUid?: string;
  container?: string;
};
// A database cluster the check of its namespace found.
export interface DatabaseView { name: string; operator: "cnpg"; engine: string; ready: number; instances: number }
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
    observed?: { ip?: string; os?: string; versions?: Record<string, string>; health?: Health; mcp?: McpReading;
      k8s?: { databases?: { observed: boolean; items?: DatabaseView[] } };
      software?: Record<string, Partial<PostgresInfo> & { health?: Health; mcp?: McpReading }> };
  };
};

export function fieldsFor(id: string) {
  return (SOFTWARE[id]?.entries ?? []).filter((e): e is FieldDef => !isWidget(e) && (e.source === "manual" || !!e.selectable));
}

// Stored as system checks, but people choose between them.
const methodOf = (p?: Probe) => isAgentProbe(p) ? "agent" : isContainerProbe(p) ? "container" : p?.type;
// Whatever can run node_exporter can run the agent, which needs no open port
// and tells more. A saved check keeps its method.
const firstMethod = (node: SoftwareNode, dockerHost?: string) => {
  const type = defaultProbeType(node);
  return type !== "system" ? type : dockerHost ? "container" : "agent";
};

// The host whose agent can say how a container in its Docker is doing.
export function dockerHostOf(node: SoftwareNode, nodes: Record<string, ApiNode>) {
  const parent = node.type === "container" && node.parentId ? nodes[node.parentId] as SoftwareNode | undefined : undefined;
  return parent && isAgentProbe(parent.meta.probe) && parent.meta.observed?.versions?.docker ? parent.uid : undefined;
}

// The one object a K8S check asks about, by the type of its node. Without a
// name the check covers the whole namespace, as it does for every other type.
const K8S_OBJECT = { k8s_service: "service", k8s_cronjob: "cronjob", k8s_database: "cnpg" } as const;
export const k8sObject = (type: string) => K8S_OBJECT[canonicalType(type) as keyof typeof K8S_OBJECT] as (typeof K8S_OBJECT)[keyof typeof K8S_OBJECT] | undefined;

// The name of the namespace a node sits in, as the check of that one has it.
export function namespaceOf(node: SoftwareNode, nodes: Record<string, ApiNode>) {
  const seen = new Set<string>();
  let up: SoftwareNode | undefined = node;
  while (up && !seen.has(up.id) && canonicalType(up.type) !== "k8s_namespace") {
    seen.add(up.id);
    up = up.parentId ? nodes[up.parentId] as SoftwareNode | undefined : undefined;
  }
  return up && canonicalType(up.type) === "k8s_namespace" ? up.meta.probe?.namespace || up.name : undefined;
}

// What is around a node fills in a new check of it. A new program starts with
// the name and icon in `start`, if any.
export function makeDraft(node: SoftwareNode, id: string, { dockerHost, namespace }: { dockerHost?: string; namespace?: string } = {}, start?: CustomSoftware) {
  const infra = id === "infra";
  const custom = customId(id) ? customOf(node.meta, id) ?? start ?? { name: "", version: "", icon: "code" as const } : undefined;
  const profile = infra ? undefined : node.meta.softwareSettings?.[id];
  const active = infra ? node.meta.probe : node.meta.softwareProbes?.[id];
  const p = active ?? profile?.endpoint;
  const type = methodOf(p) ?? (infra ? firstMethod(node, dockerHost) : custom?.mcp ? "mcp" : softwareProbeType(id));
  const ports: Record<string, number> = { postgresql: 5432, redis: 6379 };
  const manual = node.meta.manual ?? {};
  const objectKey = infra ? k8sObject(node.type) : undefined;
  const fields: Record<string, string> = {};
  for (const def of fieldsFor(id)) fields[def.key] = String(manual[def.key] ?? "");
  return {
    custom: custom as CustomSoftware | undefined,
    id, fields, type, memo: profile?.memo ?? "", edgeIds: profile?.edgeIds ?? [],
    fieldModes: profile?.fieldModes ?? {},
    database: p?.database ?? "",
    host: String(p?.host ?? ""), port: String(p?.port ?? (p ? "" : ports[id] ?? "")),
    url: p?.url ?? "", expect: String(p?.expect ?? ""), namespace: p?.namespace ?? (!p && namespace || node.name),
    objectKey, object: objectKey ? p?.type === "k8s" ? p[objectKey] ?? "" : node.name : "",
    pve: String(p?.node ?? manual.hostname ?? ""), monitor: !!active,
    timeout: p?.timeoutMs ?? 0, freshness: p?.freshnessMultiplier ?? 0,
    // A busy AI server is often late with one answer.
    interval: p?.intervalMs ?? 0, threshold: p?.failureThreshold ?? (!p && programApi(type) ? 3 : 1),
    lostAfter: p?.lostAfterMs ?? DEFAULT_LOST_AFTER_MS, checkPort: String(p?.checkPort ?? ""),
    hostUid: p?.hostUid ?? dockerHost ?? "", container: p?.container ?? "",
  };
}
export type Draft = ReturnType<typeof makeDraft>;

/** Also as Japanese and Chinese keyboards write it. */
const COMMA = /[,，、]/;

// As it is saved: without spaces around it, and without what was left empty.
export function cleanCustom({ name, version, icon, mcp }: CustomSoftware): CustomSoftware {
  const text = (value?: string) => value?.trim() || undefined;
  return { name: name.trim(), version: version.trim(), icon, ...(mcp && { mcp: {
    ...mcp, made: text(mcp.made), repo: text(mcp.repo), client: text(mcp.client) } }) };
}

// Checks use the address somebody typed on the node, never one a host reports
// about itself. A new check starts with the reported one, to be saved with it.
export function editDraft(node: SoftwareNode, draft: Draft, partial: Partial<Draft>): Draft {
  const next = { ...draft, ...partial };
  const asks = "type" in partial || partial.monitor || (partial.checkPort && !draft.checkPort);
  const needs = next.type === "agent" ? next.checkPort : ["tcp", "system"].includes(next.type);
  const ip = node.meta.manual?.ip ? undefined : node.meta.observed?.ip;
  if (asks && programApi(next.type)) {
    // An HTTP check asks for one page of the program, this one for its address.
    const url = partial.type && draft.type === "http" && URL.canParse(next.url) ? new URL(next.url).origin : next.url;
    return { ...next, url: url || usualUrl(node, next.type) };
  }
  return asks && needs && ip && !next.host ? { ...next, host: ip } : next;
}

// Where the program is likely to answer, or nothing without an address.
export function usualUrl(node: SoftwareNode, type: string) {
  const ip = String(node.meta.manual?.ip || node.meta.observed?.ip || "").trim().split("/")[0];
  const url = ip && programUrl(`http://${ip.includes(":") ? "[" + ip + "]" : ip}:${programApi(type)?.port}`);
  return url || "";
}

export function endpoint(d: Draft): Probe {
  const host = d.host.trim();
  if (d.type === "postgresql") return { type: d.type, host, port: Number(d.port), database: d.database };
  if (d.type === "agent") return {
    type: "system", transport: "agent", ...(d.checkPort && { checkPort: Number(d.checkPort), ...(host && { host }) }),
    ...(d.lostAfter !== DEFAULT_LOST_AFTER_MS && { lostAfterMs: d.lostAfter }),
  };
  if (d.type === "container") return { type: "system", transport: "container", hostUid: d.hostUid, container: d.container };
  const target: Probe = { type: d.type };
  if (d.type === "mcp" || programApi(d.type)) return { ...target, url: d.url.trim() };
  if (["tcp", "system", "proxmox"].includes(d.type) && host) target.host = host;
  if (["tcp", "system"].includes(d.type) && d.port) target.port = Number(d.port);
  if (d.type === "http") {
    target.url = d.url.trim();
    if (d.expect.trim()) {
      const codes = d.expect.split(COMMA).map(Number);
      target.expect = codes.length === 1 ? codes[0] : codes;
    }
  }
  if (d.type === "proxmox") target.node = d.pve.trim();
  if (d.type === "k8s") {
    target.namespace = d.namespace.trim();
    if (d.objectKey && d.object.trim()) target[d.objectKey] = d.object.trim();
  }
  return target;
}

export function validTarget(d: Draft, ip: string) {
  if (d.type === "mcp") return !!mcpUrl(d.url);
  if (programApi(d.type)) return !!programUrl(d.url);
  if (d.type === "http") {
    try {
      const u = new URL(d.url);
      return ["https:", "http:"].includes(u.protocol) && !u.username && !u.password &&
        (!d.expect.trim() || d.expect.split(COMMA).every(c => /^[1-5]\d\d$/.test(c.trim())));
    } catch { return false; }
  }
  // A database cluster is nothing but itself. The others may cover their namespace.
  if (d.type === "k8s") return !!d.namespace.trim() && (d.object.trim() ? K8S_NAME.test(d.object.trim()) : d.objectKey !== "cnpg");
  if (d.type === "proxmox") return !!d.pve.trim();
  // The port is optional, but trying one needs an address.
  if (d.type === "agent") return !d.checkPort ||
    (validPort(d.checkPort) && !!(d.host.trim() || ip) && !/[\s/@]/.test(d.host.trim()));
  if (d.type === "container") return !!d.hostUid && !!d.container;
  if (d.type !== "tcp" && d.type !== "system") return false;
  return !!(d.host.trim() || ip) && ((d.type === "system" && !d.port) ||
    validPort(d.port));
}
const K8S_NAME = /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/;
const validPort = (value: string) => /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 65535;

// Both settings surfaces must preserve unedited protocol options and policy.
export function checkProbe(d: Draft, initial: Draft, previous?: Probe) {
  if (d.type === "agent" || d.type === "container") return { ...endpoint(d), ...(d.freshness && { freshnessMultiplier: d.freshness }) };
  const changed = JSON.stringify(endpoint(d)) !== JSON.stringify(endpoint(initial));
  const probe: Probe = previous && methodOf(previous) === d.type ? { ...previous } : { type: d.type };
  if (changed || !previous) {
    for (const k of ["host", "port", "node", "namespace", ...Object.values(K8S_OBJECT), "url", "expect", "database"]) delete probe[k];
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
  if (d.custom) profile.custom = cleanCustom(d.custom);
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
    if (d.custom?.mcp?.transport === "stdio") delete profile.endpoint;
    else if ((d.custom || programApi(d.type)) && !validTarget(d, String(node.meta.manual?.ip ?? ""))) delete profile.endpoint;
    else profile.endpoint = probe;
    if (saved) meta.softwareProbes = { [d.id]: null };
  }
  return { meta };
}
