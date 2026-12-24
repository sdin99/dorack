// What an agent may say. A host that has been broken into can send anything
// signed with its own key, so keep only known fields, in known sizes.

import { gibFromBytes, humanizeUptime } from "../health/adapters/system.js";
import { DOCKER_STATES, versionsOf, type DockerFacts } from "./containers.js";

export interface HostFacts {
  name?: string;
  os?: string;
  kernel?: string;
  arch?: string;
  virtualization?: string;
  cpus?: number;
  addresses?: { name: string; mac?: string; ips: string[] }[];
  // Versions of installed packages, by the id of the program here.
  programs?: Record<string, string>;
}

export interface GpuFacts {
  name?: string;
  // Part of the processor. It has no memory of its own to report.
  integrated?: boolean;
  percent?: number;
  memoryUsed?: number;
  memoryTotal?: number;
  celsius?: number;
  watts?: number;
}

export interface HostMetrics {
  cpuPercent?: number;
  memoryUsed?: number;
  memoryTotal?: number;
  diskUsed?: number;
  diskTotal?: number;
  uptimeSeconds?: number;
  gpus?: GpuFacts[];
}

export interface AgentReport {
  instance: string;
  version: string;
  // Sent at the start and every ten minutes, or when the app asks for it.
  host?: HostFacts;
  // Sent along with it, and whenever it changed.
  docker?: DockerFacts;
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
  const programs = Object.fromEntries(Object.entries(bag(h.programs)).slice(0, 64).flatMap(([id, value]) => {
    const version = text(value, 32);
    return /^[a-z][a-z0-9-]{0,31}$/.test(id) && version ? [[id, version]] : [];
  }));
  return present({
    name: text(h.name, 253), os: text(h.os, 128), kernel: text(h.kernel, 128), arch: text(h.arch, 32),
    virtualization: text(h.virtualization, 32), cpus: amount(h.cpus, 65_536),
    addresses: addresses.length ? addresses : undefined,
    programs: Object.keys(programs).length ? programs : undefined,
  });
}

function dockerFacts(value: unknown): DockerFacts | undefined {
  const d = bag(value), state = DOCKER_STATES.find(state => state === d.state);
  if (!state) return undefined;
  if (state !== "on") return { state };
  const containers = (Array.isArray(d.containers) ? d.containers.slice(0, 200) : []).map(bag).flatMap(c => {
    const name = text(c.name, 128), state = text(c.state, 16);
    return name && state ? [present({
      name, project: text(c.project, 64), image: text(c.image, 200), label: text(c.label, 64),
      state, health: text(c.health, 16), exitCode: amount(c.exitCode, 255),
    })] : [];
  });
  return present({ state, engine: text(d.engine, 32), total: amount(d.total, 100_000), containers });
}

function gpuFacts(value: unknown): GpuFacts[] | undefined {
  const gpus = (Array.isArray(value) ? value.slice(0, 16) : []).map(bag).map(g => present({
    name: text(g.name, 64), integrated: g.integrated === true || undefined, percent: amount(g.percent, 100),
    memoryUsed: amount(g.memoryUsed), memoryTotal: amount(g.memoryTotal),
    celsius: amount(g.celsius, 200), watts: amount(g.watts, 10_000),
  }));
  return gpus.length ? gpus : undefined;
}

export function readReport(value: unknown): AgentReport | null {
  const r = bag(value), m = bag(r.metrics);
  const instance = typeof r.instance === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(r.instance) ? r.instance : undefined;
  const version = text(r.version, 32);
  if (!instance || !version) return null;
  return present({
    instance, version, host: facts(r.host), docker: dockerFacts(r.docker),
    metrics: present({
      cpuPercent: amount(m.cpuPercent, 100),
      memoryUsed: amount(m.memoryUsed), memoryTotal: amount(m.memoryTotal),
      diskUsed: amount(m.diskUsed), diskTotal: amount(m.diskTotal),
      uptimeSeconds: amount(m.uptimeSeconds), gpus: gpuFacts(m.gpus),
    }),
  });
}

// The first network card with an IPv4 address, in the order of the kernel. VPN
// interfaces such as tailscale0 have no MAC, so they only stand in for a card.
function mainAddress(addresses: HostFacts["addresses"] = []) {
  const v4 = (a: { ips: string[] }) => a.ips.find(ip => ip.includes("."));
  const a = addresses.find(a => a.mac && v4(a)) ?? addresses.find(v4) ?? addresses.find(a => a.ips.length);
  return { ip: a && (v4(a) ?? a.ips[0]), mac: a?.mac };
}

const size = (used?: number, total?: number) => used === undefined || !total ? undefined
  : { used: gibFromBytes(Math.min(used, total)), total: gibFromBytes(total), unit: "GB" };

// Several of one kind are named once, as people write it: RTX 4090 × 2.
function gpusFrom(gpus: GpuFacts[]) {
  const names = gpus.map(g => g.name ?? "GPU");
  const memory = gpus.reduce((sum, g) => sum + (g.memoryTotal ?? 0), 0);
  return present({
    gpu: [...new Set(names)].map(name => {
      const count = names.filter(n => n === name).length;
      return count > 1 ? `${name} × ${count}` : name;
    }).join(", "),
    vram: memory ? `${Math.round(gibFromBytes(memory))} GB` : undefined,
    gpus: gpus.map(g => present({
      name: g.name, integrated: g.integrated, pct: g.percent === undefined ? undefined : Math.round(g.percent),
      vram: size(g.memoryUsed, g.memoryTotal),
      celsius: g.celsius === undefined ? undefined : Math.round(g.celsius), watts: g.watts === undefined ? undefined : Math.round(g.watts),
    })),
  });
}

// The same observed.* shape the node_exporter check writes, so the detail view,
// the map and the assistant connection read both alike.
export function observedFrom({ host, docker, metrics: m = {} }: Partial<AgentReport>): Bag {
  const metrics = present({
    cpu: m.cpuPercent === undefined ? undefined : { pct: Math.round(m.cpuPercent * 10) / 10 },
    mem: size(m.memoryUsed, m.memoryTotal), disk: size(m.diskUsed, m.diskTotal),
  });
  return present({
    hostname: host?.name, ...mainAddress(host?.addresses), vcpu: host?.cpus,
    os: host?.os, kernel: host?.kernel,
    uptime: m.uptimeSeconds === undefined ? undefined : humanizeUptime(m.uptimeSeconds),
    metrics: Object.keys(metrics).length ? metrics : undefined, ...(m.gpus && gpusFrom(m.gpus)),
    versions: host || docker ? versionsOf(host?.programs, docker) : undefined,
  });
}
