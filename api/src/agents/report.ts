// What an agent may say. A host that has been broken into can send anything
// signed with its own key, so keep only known fields, in known sizes.

import { gibFromBytes, humanizeUptime } from "../health/adapters/system.js";

export interface HostFacts {
  name?: string;
  os?: string;
  kernel?: string;
  arch?: string;
  virtualization?: string;
  cpus?: number;
  addresses?: { name: string; mac?: string; ips: string[] }[];
}

export interface HostMetrics {
  cpuPercent?: number;
  memoryUsed?: number;
  memoryTotal?: number;
  diskUsed?: number;
  diskTotal?: number;
  uptimeSeconds?: number;
}

export interface AgentReport {
  instance: string;
  version: string;
  // Sent at the start and every ten minutes, or when the app asks for it.
  host?: HostFacts;
  metrics: HostMetrics;
}

type Bag = Record<string, unknown>;
const bag = (value: unknown): Bag => value && typeof value === "object" && !Array.isArray(value) ? value as Bag : {};

// Control and direction characters could disguise a name. A half surrogate
// pair would make PostgreSQL refuse the whole report.
function text(value: unknown, max: number) {
  if (typeof value !== "string") return undefined;
  const clean = value.slice(0, max * 2).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return Buffer.from(clean.slice(0, max)).toString() || undefined;
}

function amount(value: unknown, max = Number.MAX_SAFE_INTEGER) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max ? value : undefined;
}

// Drop absent fields, so a stored report has no keys without a value.
const present = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

function facts(value: unknown): HostFacts | undefined {
  if (value === undefined) return undefined;
  const h = bag(value);
  const addresses = (Array.isArray(h.addresses) ? h.addresses.slice(0, 16) : []).map(bag).flatMap(a => {
    const name = text(a.name, 32);
    const mac = text(a.mac, 17);
    const ips = (Array.isArray(a.ips) ? a.ips.slice(0, 8) : []).flatMap(ip => text(ip, 45) ?? [])
      .filter(ip => /^[0-9a-f.:]+$/i.test(ip));
    return name ? [present({ name, mac: mac && /^[0-9a-f:]{17}$/i.test(mac) ? mac.toLowerCase() : undefined, ips })] : [];
  });
  return present({
    name: text(h.name, 253), os: text(h.os, 128), kernel: text(h.kernel, 128), arch: text(h.arch, 32),
    virtualization: text(h.virtualization, 32), cpus: amount(h.cpus, 65_536),
    addresses: addresses.length ? addresses : undefined,
  });
}

export function readReport(value: unknown): AgentReport | null {
  const r = bag(value), m = bag(r.metrics);
  const instance = typeof r.instance === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(r.instance) ? r.instance : undefined;
  const version = text(r.version, 32);
  if (!instance || !version) return null;
  return present({
    instance, version, host: facts(r.host),
    metrics: present({
      cpuPercent: amount(m.cpuPercent, 100),
      memoryUsed: amount(m.memoryUsed), memoryTotal: amount(m.memoryTotal),
      diskUsed: amount(m.diskUsed), diskTotal: amount(m.diskTotal),
      uptimeSeconds: amount(m.uptimeSeconds),
    }),
  });
}

// The same observed.* shape the node_exporter check writes, so the detail view,
// the map and the assistant connection read both alike.
export function observedFrom(host: HostFacts | undefined, m: HostMetrics): Bag {
  const size = (used?: number, total?: number) => used === undefined || !total ? undefined
    : { used: gibFromBytes(Math.min(used, total)), total: gibFromBytes(total), unit: "GB" };
  const metrics = present({
    cpu: m.cpuPercent === undefined ? undefined : { pct: Math.round(m.cpuPercent * 10) / 10 },
    mem: size(m.memoryUsed, m.memoryTotal), disk: size(m.diskUsed, m.diskTotal),
  });
  return present({
    os: host?.os, kernel: host?.kernel,
    uptime: m.uptimeSeconds === undefined ? undefined : humanizeUptime(m.uptimeSeconds),
    metrics: Object.keys(metrics).length ? metrics : undefined,
  });
}
