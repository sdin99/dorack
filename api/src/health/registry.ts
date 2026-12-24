// Probe adapter registry — maps a probe `type` to its adapter.
//
// Adding a source is one import + one register() call here (plus the
// adapter file). The collector never changes.

import type { ProbeAdapter } from "./types.js";
import { httpAdapter } from "./adapters/http.js";
import { tcpAdapter } from "./adapters/tcp.js";
import { postgresqlAdapter } from "./adapters/postgresql.js";
import { programAdapters } from "./adapters/program.js";
import { mcpAdapter } from "./adapters/mcp.js";
import { k8sAdapter } from "./adapters/k8s.js";
import { proxmoxAdapter } from "./adapters/proxmox.js";
import { systemAdapter } from "./adapters/system.js";

const adapters = new Map<string, ProbeAdapter>();

function register(a: ProbeAdapter): void {
  adapters.set(a.type, a);
}

register(httpAdapter);
register(tcpAdapter);
register(postgresqlAdapter);
register(k8sAdapter);
register(proxmoxAdapter);
programAdapters.forEach(register);
register(mcpAdapter);
register(systemAdapter); // node_exporter scrape; agents report on their own
// Phase 2+: register(prometheusAdapter); …

export function getAdapter(type: string): ProbeAdapter | undefined {
  return adapters.get(type);
}

export function knownTypes(): string[] {
  return [...adapters.keys()];
}
