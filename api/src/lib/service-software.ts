import { customAllowed, customId, customOf, nameKey, softwareLabel, type CustomSoftware } from "./custom-software.js";
import { mcpUrl } from "./mcp-servers.js";
import { programApi, programApis, programUrl } from "./program-apis.js";

// Shared by the node writer and web editors. A Service exposes these
// programs, but does not imply anything about the host running them.
export const servicePrograms = new Set([
  "postgresql", "redis", "nginx", "traefik", "grafana", "prometheus",
  "argocd", "jellyfin", "adguard", "nextcloud", "homeassistant",
  ...Object.keys(programApis),
]);

export function serviceType(type?: string) {
  return type === "k8s_service" || type === "svc" || type === "hosted_app";
}

export function serviceProtocols(id: string, custom?: CustomSoftware) {
  // With stdio there is no address to ask.
  if (custom?.mcp) return custom.mcp.transport === "stdio" ? [] : ["mcp"];
  if (customId(id)) return ["http", "tcp"];
  if (!servicePrograms.has(id)) return [];
  if (programApi(id)) return [id, "http", "tcp"];
  return id === "postgresql" || id === "redis" ? ["tcp"] : ["http", "tcp"];
}

type Bag = Record<string, unknown>;
function bag(value: unknown): Bag {
  return value && typeof value === "object" ? value as Bag : {};
}

function httpTarget(p: Bag) {
  if (typeof p.url !== "string") return;
  try {
    const url = new URL(p.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
    url.hash = "";
    return url;
  } catch { return undefined; }
}

// Match the adapters' effective targets, including the TCP node-IP fallback.
// Cadence and expiry are not separate targets. Do not expose the key in errors.
function signature(value: unknown, ip: unknown) {
  const p = bag(value);
  if (p.type === "tcp" && typeof p.port === "number" && Number.isInteger(p.port) && p.port > 0 && p.port <= 65535) {
    const host = (typeof p.host === "string" && p.host.trim()) || (typeof ip === "string" && ip.trim());
    if (host) return JSON.stringify(["tcp", host.toLowerCase(), p.port]);
  }
  if (p.type === "mcp" || programApi(p.type)) {
    const url = p.type === "mcp" ? mcpUrl(p.url) : programUrl(p.url);
    return url && JSON.stringify([p.type, url]);
  }
  if (p.type === "http") {
    const url = httpTarget(p);
    if (!url || (p.method != null && typeof p.method !== "string")) return;
    const codes = p.expect == null ? null : [...new Set([p.expect].flat())];
    if (codes && (!codes.length || codes.some(c => typeof c !== "number" || !Number.isInteger(c) || c < 100 || c > 599))) return;
    return JSON.stringify(["http", url.href, String(p.method ?? "GET").toUpperCase(), codes?.sort()]);
  }
  return undefined;
}

function active(meta: Bag) {
  const ip = bag(meta.manual).ip;
  const keys = new Map<string, string>();
  for (const [id, value] of Object.entries({ ...bag(meta.softwareProbes), infra: meta.probe })) {
    const key = signature(value, ip);
    if (key) keys.set(id, key);
  }
  return keys;
}

// Validate the merged state so editing the base probe or the node IP also
// catches conflicts. Existing pairs must not prevent unrelated edits.
export function newDuplicate(before: Bag, after: Bag) {
  const old = active(before);
  const seen = new Map<string, string>();
  for (const [id, key] of active(after)) {
    const other = seen.get(key);
    if (other && (old.get(id) !== key || old.get(other) !== key)) return [other, id];
    seen.set(key, id);
  }
  return undefined;
}

function programs(meta: Bag) {
  return Array.isArray(meta.software) ? meta.software : meta.software == null ? [] : [meta.software];
}

export function serviceSoftwareError(type: string, after: Bag, before: Bag = {}) {
  const service = serviceType(type);
  const restricted = service || ["ns", "k8s_namespace", "external_service"].includes(type);
  const ids = programs(after);
  const previous = programs(before);
  const custom = ids.filter(id => typeof id === "string" && id.startsWith("custom-"));
  const hasCustom = custom.length > 0;
  if (hasCustom) {
    if (!customAllowed(type) || custom.some(id => !customOf(after, id))) return "invalid custom software";
    const names = new Set<string>();
    for (const id of ids) {
      if (typeof id !== "string" || !id) return "invalid software id";
      const name = nameKey(softwareLabel(after, id));
      if (names.has(name)) return "duplicate software name";
      names.add(name);
    }
  }
  if (restricted && after.software !== before.software && new Set(ids).size !== ids.length) return "duplicate software registration";
  const allowed = (id: string) => customId(id) ? customAllowed(type) : !restricted || (service && servicePrograms.has(id));
  if (ids.some(id => !previous.includes(id) && !allowed(id))) return "unsupported software for this node type";
  for (const group of ["softwareProbes", "softwareSettings"]) {
    const old = bag(before[group]);
    for (const [id, value] of Object.entries(bag(after[group]))) {
      if (value == null) continue;
      if (!customId(id) && (id.startsWith("custom-") || group === "softwareSettings" && "custom" in bag(value))) {
        return "invalid custom software id";
      }
      if (!customId(id) && (!restricted || value === old[id])) continue;
      if (!allowed(id) || !ids.includes(id)) return "software must be registered on this node";
      const probe = group === "softwareProbes" ? value : bag(value).endpoint;
      if (probe == null) continue;
      const protocol = bag(probe).type;
      if (typeof protocol !== "string" || !serviceProtocols(id, customOf(after, id)).includes(protocol)) {
        return "unsupported software probe for this node type";
      }
      if (customId(id)) {
        const allowedKeys = ["type", "intervalMs", "failureThreshold", "freshnessMultiplier", "timeoutMs",
          ...(protocol === "mcp" ? ["url"] : protocol === "http" ? ["url", "expect"] : ["host", "port"])];
        if (Object.keys(bag(probe)).some(k => !allowedKeys.includes(k))) return "invalid custom check options";
        for (const k of ["intervalMs", "failureThreshold", "timeoutMs"]) {
          if (k in bag(probe) && (!Number.isSafeInteger(bag(probe)[k]) || Number(bag(probe)[k]) < 1)) return "invalid check policy";
        }
      }
      if ((group === "softwareProbes" || customId(id)) && !signature(probe, bag(after.manual).ip)) {
        return "invalid software check target";
      }
    }
  }
  if ((service || hasCustom) && newDuplicate(before, after)) return "duplicate software or base check";
}
