import type { TFunction } from "i18next";
import { servicePrograms, serviceProtocols, serviceType } from "../../../../api/src/lib/service-software";
import { customAllowed, customId, customOf } from "../../../../api/src/lib/custom-software";
import { isAgentProbe } from "../../../../api/src/agents/policy";
import { programApi, versionKey } from "../../../../api/src/lib/program-apis";

// Per-type detail body schema.
//
// The single renderer (TypeBody in LabDetail.tsx) walks TYPE_DETAIL[type] and
// renders each entry in order:
//   - a FieldDef reads one scalar from a meta bag and shows it as a labeled
//     row. Manual fields read meta.manual.<key>; everything else reads
//     meta.observed.<key> (collector/adapter-owned).
//   - a WidgetDef invokes a reusable widget component (gauges, childList, …).
//
// `source` is the contract each collector adapter implements (k8s / proxmox /
// prom). Today only `manual` fields and derived widgets have live data;
// adapter-sourced fields and widgets stay hidden until their adapter writes
// the matching key into meta.observed. So the schema can declare the full
// intended shape now and light up field-by-field as the data layer lands —
// this is the "design the output first" backlog made concrete.
//
// Field labels are technical identifiers shown verbatim in every language
// (house convention: don't translate technical terms). Hints, the few labels
// that are plain words and widget section headers are i18n keys.

// "system" = host-axis adapter (ssh / snmp / agent). Not yet built — fields
// declared with this source render as `(auto)` until a host-axis adapter lands.
// Kept separate from "proxmox" on purpose: proxmox is a SOFTWARE that happens
// to know the host, but host identity (os/kernel/uptime/metrics) belongs on
// the infra axis so it doesn't disappear when you swap software around.
export type FieldSource = "manual" | "system" | "k8s" | "proxmox" | "prom" | "router" | "postgresql";

export interface FieldDef {
  key: string; // bag key: meta.manual.<key> (manual) | meta.observed.<key> (else)
  label: string; // shown verbatim
  unit?: string;
  source: FieldSource;
  selectable?: boolean;
  // Typed by hand, unless an agent reports meta.observed.<key>. "maybe": not
  // every host has it, so an empty field does not promise to fill itself.
  agent?: boolean | "maybe";
  hint?: string; // i18n key under field.hint: what the field holds
  named?: boolean; // the label is a plain word, under field.name.<key>
  values?: Record<string, string>; // what a reading can say → i18n key under field.value
  time?: boolean; // a reading that is a point in time
}

export type WidgetName = "gauges" | "childList" | "countGrid" | "workloadList";

export interface WidgetDef {
  widget: WidgetName;
  header: string; // i18n key under nd.widget.*
  source: FieldSource;
  metrics?: string[]; // gauges: which meta.observed.metrics.* keys to render
  childTypes?: string[]; // childList: which child node types to include
}

export type DetailEntry = FieldDef | WidgetDef;

export function isWidget(e: DetailEntry): e is WidgetDef {
  return (e as WidgetDef).widget !== undefined;
}

/** What a field holds, in the language of the screen. Falls back to its label. */
export const fieldHint = (t: TFunction, def: FieldDef) => def.hint ? t("field.hint." + def.hint) : def.label;

// A selectable field can hide a manual value without erasing it. Older
// profiles have no modes, so preserve existing manual entries by default.
export const fieldModes = ["auto", "manual", "unset"] as const;
export type FieldMode = typeof fieldModes[number];

export function resolveFieldMode(mode: FieldMode | undefined, manual: unknown, configured: boolean): FieldMode {
  if (mode && fieldModes.includes(mode)) return mode;
  return String(manual ?? "").trim() ? "manual" : configured ? "auto" : "unset";
}

// An agent finds the version of a program in its package or in the image of its
// container. It belongs to the one field that holds the version. What a program
// says about itself when it is checked goes first.
export function foundVersion(node: any, id: string, key: string): string | undefined {
  const def = SOFTWARE[id]?.entries.find(e => !isWidget(e) && e.label === "version" && e.key === key);
  const observed = node?.meta?.observed;
  return def && ((programApi(id) && observed?.software?.[id]?.[key]) ?? observed?.versions?.[id]);
}

export function softwareField(node: any, id: string, key: string) {
  const meta = node?.meta ?? {};
  const profile = meta.softwareSettings?.[id];
  const probe = meta.softwareProbes?.[id] ?? profile?.endpoint;
  const manual = meta.manual?.[key];
  const found = foundVersion(node, id, key);
  const mode = resolveFieldMode(profile?.fieldModes?.[key], manual, probe?.type === id || !!found);
  const reading = meta.observed?.software?.[id];
  // The database is pinned to the successful check's target. A version the
  // program told itself goes before one that was found.
  const observed = key === "pgDatabase" && reading?.pgCheckedAt ? probe?.database : reading?.[key] ?? found;
  const value = mode === "manual" ? manual : mode === "auto" ? observed : undefined;
  return { mode, value, observed };
}

// Fields without a mode still prefer manual overrides, then look up the
// relevant host or software reading without crossing between those scopes.
export function fieldValue(node: any, def: FieldDef, swId?: string): unknown {
  if (def.selectable && swId) return softwareField(node, swId, def.key).value;
  const meta = node?.meta ?? {};
  const manualVal = meta.manual?.[def.key];
  if (manualVal !== undefined && manualVal !== null && manualVal !== '') return manualVal;
  if (def.source !== "manual" && swId) return meta.observed?.software?.[swId]?.[def.key];
  return collectedValue(node, def, swId);
}

// What was read, whether or not somebody typed something else.
export function collectedValue(node: any, def: FieldDef, swId?: string): unknown {
  if (swId) return foundVersion(node, swId, def.key);
  return def.source === "manual" && !def.agent ? undefined : node?.meta?.observed?.[def.key];
}

// Whether an empty field can still fill itself, or waits for somebody to type.
export function fillsItself(node: any, def: FieldDef, swId?: string): boolean {
  if (swId && programApi(swId)?.version && def.key === versionKey(swId)) return node?.meta?.softwareProbes?.[swId]?.type === swId;
  return def.source !== "manual" || (!swId && def.agent === true && isAgentProbe(node?.meta?.probe));
}

// ── Axis 1: infra type → ordered detail entries ─────────────────────
// (host/vm/pod/namespace/router/…). Drives icon, topology, base monitoring.
// Real manual keys come first; adapter-pending fields/widgets follow and stay
// hidden until populated.
export const TYPE_DETAIL: Record<string, DetailEntry[]> = {
  host: [
    { key: "role", label: "role", source: "manual", hint: "host.role" },
    { key: "hostname", label: "hostname", source: "manual", agent: true, hint: "host.hostname" },
    { key: "ip", label: "IP", source: "manual", agent: true, hint: "any.ip" },
    { key: "vendor", label: "vendor", source: "manual", hint: "host.vendor" },
    { key: "gpu", label: "GPU", source: "manual", agent: "maybe", hint: "any.gpu" },
    { key: "vram", label: "VRAM", source: "manual", agent: "maybe", hint: "any.vram" },
    // host-axis identity + metrics, from the agent or node_exporter.
    // Deliberately NOT sourced from "proxmox" — proxmox is a software, and
    // host info must survive swapping software in and out.
    { key: "os", label: "OS", source: "system", hint: "host.os" },
    { key: "kernel", label: "kernel", source: "system", hint: "host.kernel" },
    { key: "uptime", label: "uptime", source: "system", hint: "any.uptime" },
    { widget: "gauges", header: "nd.widget.resources", source: "system", metrics: ["cpu", "mem", "disk"] },
  ],
  vm: [
    { key: "role", label: "role", source: "manual", hint: "vm.role" },
    { key: "vmId", label: "VMID", source: "manual", hint: "vm.vmId" },
    { key: "ip", label: "IP", source: "manual", agent: true, hint: "any.ip" },
    { key: "k8s_version", label: "k8s version", source: "manual", hint: "vm.k8s_version" },
    { key: "pool", label: "pool", source: "manual", hint: "vm.pool" },
    // The agent, or a node_exporter running INSIDE the guest, fills these. Only
    // the agent knows vcpu and mac. Nothing asks the host for guest_os.
    { key: "os", label: "OS", source: "system", hint: "vm.os" },
    { key: "kernel", label: "kernel", source: "system", hint: "vm.kernel" },
    { key: "guest_os", label: "guest OS", source: "manual", hint: "vm.guest_os" },
    { key: "vcpu", label: "vCPU", source: "system", hint: "any.vcpu" },
    { key: "gpu", label: "GPU", source: "manual", agent: "maybe", hint: "any.gpu" },
    { key: "vram", label: "VRAM", source: "manual", agent: "maybe", hint: "any.vram" },
    { key: "uptime", label: "uptime", source: "system", hint: "any.uptime" },
    { key: "mac", label: "MAC", source: "system", hint: "vm.mac" },
    { widget: "gauges", header: "nd.widget.resources", source: "system", metrics: ["cpu", "mem", "disk"] },
  ],
  container: [
    { key: "role", label: "role", source: "manual", hint: "container.role" },
    { key: "ctId", label: "CTID", source: "manual", hint: "container.ctId" },
    { key: "ip", label: "IP", source: "manual", agent: true, hint: "any.ip" },
    { key: "port", label: "port", source: "manual", hint: "container.port" },
    { key: "image", label: "image", source: "system", hint: "container.image" },
    { key: "os", label: "OS", source: "system", hint: "container.os" },
    { key: "kernel", label: "kernel", source: "system", hint: "container.kernel" },
    { key: "vcpu", label: "vCPU", source: "system", hint: "any.vcpu" },
    { key: "gpu", label: "GPU", source: "manual", agent: "maybe", hint: "any.gpu" },
    { key: "vram", label: "VRAM", source: "manual", agent: "maybe", hint: "any.vram" },
    { key: "uptime", label: "uptime", source: "system", hint: "any.uptime" },
    { widget: "gauges", header: "nd.widget.resources", source: "system", metrics: ["cpu", "mem", "disk"] },
  ],
  k8s_namespace: [
    { key: "apps", label: "apps", source: "k8s", hint: "k8s_namespace.apps" },
    { key: "certs", label: "certs", source: "k8s", hint: "k8s_namespace.certs" },
    { key: "lb_ip", label: "LB IP", source: "k8s", hint: "k8s_namespace.lb_ip" },
    { widget: "countGrid", header: "nd.widget.workloads", source: "k8s" },
    { widget: "gauges", header: "nd.widget.requests", source: "prom", metrics: ["cpu_req", "mem_req"] },
    { widget: "workloadList", header: "nd.widget.pods", source: "k8s" },
  ],
  router: [
    { key: "vendor", label: "vendor", source: "manual", hint: "router.vendor" },
    { key: "model", label: "model", source: "manual", hint: "router.model" },
    { key: "ip", label: "IP", source: "manual", hint: "router.ip" },
    { key: "lanCidr", label: "LAN CIDR", source: "manual", hint: "router.lanCidr" },
    { key: "features", label: "features", source: "manual", hint: "router.features" },
    { key: "version", label: "firmware", source: "manual", hint: "router.version" },
    { key: "wan_ip", label: "WAN IP", source: "manual", hint: "router.wan_ip" },
    { key: "uptime", label: "uptime", source: "router", hint: "any.uptime" },
  ],
  k8s_cluster: [
    { key: "distribution", label: "distribution", source: "manual", hint: "k8s_cluster.distribution" },
    { key: "cni", label: "CNI", source: "manual", hint: "k8s_cluster.cni" },
    { key: "podCidr", label: "pod CIDR", source: "manual", hint: "k8s_cluster.podCidr" },
    { key: "serviceCidr", label: "service CIDR", source: "manual", hint: "k8s_cluster.serviceCidr" },
    { key: "version", label: "version", source: "k8s", hint: "k8s_cluster.version" },
    { key: "nodes", label: "nodes", source: "k8s", hint: "k8s_cluster.nodes" },
    { widget: "countGrid", header: "nd.widget.workloads", source: "k8s" },
  ],
  k8s_service: [
    { key: "svc_type", label: "type", source: "k8s", hint: "k8s_service.svc_type" },
    { key: "clusterIP", label: "cluster IP", source: "k8s", hint: "k8s_service.clusterIP" },
    { key: "ports", label: "ports", source: "k8s", hint: "k8s_service.ports" },
    { key: "selector", label: "selector", source: "k8s", hint: "k8s_service.selector" },
    { key: "endpoints", label: "endpoints", source: "k8s", hint: "k8s_service.endpoints" },
  ],
  k8s_pvc: [
    { key: "storageClass", label: "storage class", source: "k8s", hint: "k8s_pvc.storageClass" },
    { key: "capacity", label: "capacity", source: "k8s", hint: "k8s_pvc.capacity" },
    { key: "accessMode", label: "access mode", source: "k8s", hint: "k8s_pvc.accessMode" },
    { key: "volumeName", label: "volume", source: "k8s", hint: "k8s_pvc.volumeName" },
    { key: "phase", label: "phase", source: "k8s", hint: "k8s_pvc.phase" },
    { widget: "gauges", header: "nd.widget.requests", source: "prom", metrics: ["disk"] },
  ],
  // A CronJob is not a Service. The k8s_service bundle — clusterIP, ports,
  // selector, endpoints — describes nothing about one, which is how the
  // infra team's backups ended up with no usable type at all.
  //
  // ‼ The health collector already reads batch/v1 and has schedule,
  // lastScheduleTime and lastSuccessfulTime in hand (v0.1.7); it just had
  // nowhere to put them. It deliberately does NOT score them: a threshold
  // guessed without knowing the period invents alerts on a weekly job and
  // misses an hourly one. This is the first type that is shown and not
  // judged, and `lastStatus` is reported, not graded.
  k8s_cronjob: [
    { key: "schedule", label: "schedule", source: "k8s", hint: "k8s_cronjob.schedule" },
    { key: "lastScheduleTime", label: "last run", source: "k8s", hint: "k8s_cronjob.lastScheduleTime" },
    { key: "lastSuccessfulTime", label: "last success", source: "k8s", hint: "k8s_cronjob.lastSuccessfulTime" },
    { key: "lastStatus", label: "last status", source: "k8s", hint: "k8s_cronjob.lastStatus" },
    { key: "suspend", label: "suspended", source: "k8s", hint: "k8s_cronjob.suspend" },
    { key: "target", label: "target", source: "manual", hint: "k8s_cronjob.target" },
  ],
  // A database an operator runs as one unit: several instances, their disks and
  // their Services. Named for what it is, not for the operator, so that another
  // one needs a reader in the api and nothing here. A database in a container
  // or on a server stays software of that node.
  //
  // The backup rows are only there when the operator does the backups. See
  // api/src/health/adapters/cnpg.ts for why that matters.
  k8s_database: [
    { key: "engine", label: "engine", named: true, source: "k8s", hint: "k8s_database.engine" },
    { key: "operator", label: "operator", named: true, source: "k8s", hint: "k8s_database.operator" },
    { key: "instances", label: "instances", named: true, source: "k8s", hint: "k8s_database.instances" },
    { key: "primary", label: "primary", named: true, source: "k8s", hint: "k8s_database.primary" },
    { key: "storage", label: "storage", named: true, source: "k8s", hint: "k8s_database.storage" },
    { key: "backup", label: "backup", named: true, source: "k8s", hint: "k8s_database.backup",
      values: { "Barman Cloud plugin": "barmanPlugin", "Built-in Barman Cloud": "barmanBuiltin", "Volume snapshot": "snapshot" } },
    { key: "lastBackup", label: "last backup", named: true, source: "k8s", time: true, hint: "k8s_database.lastBackup", values: { "none yet": "noneYet" } },
    { key: "failedBackup", label: "failed backup", named: true, source: "k8s", time: true, hint: "k8s_database.failedBackup" },
    { key: "archiving", label: "WAL archiving", named: true, source: "k8s", hint: "k8s_database.archiving",
      values: { working: "working", failing: "failing", "not started": "notStarted" } },
  ],
  // Something we depend on and do not run. A registrar, a CDN, an identity
  // provider. Typing one as `host` puts it among our own machines and leaves
  // ip / os / kernel / uptime permanently blank — and empty fields are how a
  // wrong type shows itself.
  //
  // ‼ Not for something of ours that merely runs elsewhere. A Worker we
  // deploy and fix is ours; the platform under it is not. The line is whether
  // we can change it, not where it runs.
  external_service: [
    { key: "provider", label: "provider", source: "manual", hint: "external_service.provider" },
    { key: "scope", label: "scope", source: "manual", hint: "external_service.scope" },
    { key: "endpoint", label: "endpoint", source: "manual", hint: "external_service.endpoint" },
    { key: "account", label: "account", source: "manual", hint: "external_service.account" },
    { key: "support", label: "support", source: "manual", hint: "external_service.support" },
  ],
  // Ours, deployed by us, running on somebody else's platform — a Cloudflare
  // Worker, a managed function. Kept apart from external_service because the
  // distinction that matters in an incident is whether we can fix it, and
  // these have a version and a deploy that answer to us.
  hosted_app: [
    { key: "platform", label: "platform", source: "manual", hint: "hosted_app.platform" },
    { key: "url", label: "URL", source: "manual", hint: "hosted_app.url" },
    { key: "repo", label: "repo", source: "manual", hint: "hosted_app.repo" },
    { key: "deployedVersion", label: "version", source: "manual", hint: "hosted_app.deployedVersion" },
  ],
  share: [
    { key: "protocol", label: "protocol", source: "manual", hint: "share.protocol" },
    { key: "size", label: "size", source: "manual", hint: "share.size" },
    { key: "export", label: "export", source: "manual", hint: "share.export" },
    { key: "path", label: "path", source: "manual", hint: "share.path" },
    { widget: "gauges", header: "nd.widget.requests", source: "proxmox", metrics: ["disk"] },
  ],
};

// ── Axis 2: software/solution running on a node (optional) ──────────
// node.meta.software holds the id; its fields merge AFTER the infra fields.
// Two orthogonal axes (infra × software) avoid the combinatorial explosion of
// one flat type list — e.g. a "PostgreSQL Pod" = infra:pod + software:postgresql,
// getting both pods' and Postgres' fields. Software monitoring is deferred (P2);
// for now software contributes fields/identity only.
export interface SoftwareTemplate {
  name: string;
  category: string;
  // One-line description shown on the gallery card + its drill-down detail.
  description?: string;
  // Infra types this software can run on (e.g. PostgreSQL on host/vm/container,
  // not on a router). Omitted = applies to any infra.
  appliesTo?: string[];
  entries: DetailEntry[];
  // B-3: default probe type for this software's monitoring. Like INFRA_META.probe
  // but for the software axis — proxmox-ve → 'proxmox' (talk to the PVE API),
  // postgresql → 'tcp' (5432), jellyfin → 'http' (/health), adguard → 'tcp'.
  // Stored at meta.softwareProbes[swId], observed at meta.observed.software[swId].health.
  probe?: string;
  // Probe types the operator may pick for this software in the monitoring
  // dropdown. Restricts ProbeControl's options to transports that make sense
  // for the card — e.g. proxmox-ve allows proxmox/tcp/http but not k8s or
  // system. Omitted = all PROBE_TYPES allowed (no restriction).
  allowedProbeTypes?: string[];
}
// Software runs on a "compute-ish" substrate. (pod will join when added.)
const COMPUTE = ["host", "vm", "container"];
export const SOFTWARE: Record<string, SoftwareTemplate> = {
  "proxmox-ve": {
    name: "Proxmox VE",
    category: "Hypervisor",
    description: "Virtualization platform running VMs and containers.",
    appliesTo: ["host"],
    probe: "proxmox",
    allowedProbeTypes: ["proxmox", "tcp", "http"],
    entries: [
      { key: "pveVersion", label: "Proxmox version", source: "proxmox", hint: "proxmox-ve.pveVersion" },
      { key: "vmCount", label: "VMs", source: "proxmox", hint: "proxmox-ve.vmCount" },
      { key: "ctCount", label: "CTs", source: "proxmox", hint: "proxmox-ve.ctCount" },
    ],
  },
  postgresql: {
    name: "PostgreSQL",
    category: "Database",
    description: "Relational database server.",
    appliesTo: COMPUTE,
    probe: "tcp",
    allowedProbeTypes: ["tcp", "postgresql"],
    entries: [
      { key: "pgVersion", label: "version", source: "postgresql", selectable: true, hint: "postgresql.pgVersion" },
      { key: "pgDatabase", label: "database", source: "postgresql", selectable: true, hint: "postgresql.pgDatabase" },
      { key: "dbSize", label: "DB size", source: "postgresql", selectable: true, hint: "postgresql.dbSize" },
      { key: "connections", label: "connections", source: "postgresql", selectable: true, hint: "postgresql.connections" },
    ],
  },
  jellyfin: {
    name: "Jellyfin",
    category: "Media",
    description: "Self-hosted media server for movies, TV, and music.",
    appliesTo: COMPUTE,
    probe: "http",
    allowedProbeTypes: ["http", "tcp"],
    entries: [
      { key: "jellyfinVersion", label: "version", source: "manual" },
      { key: "activeStreams", label: "active streams", source: "prom", hint: "jellyfin.activeStreams" },
    ],
  },
  adguard: {
    name: "AdGuard Home",
    category: "Network",
    description: "Network-wide DNS ad and tracker blocker.",
    appliesTo: COMPUTE,
    probe: "tcp",
    allowedProbeTypes: ["tcp", "http"],
    entries: [
      { key: "adguardVersion", label: "version", source: "manual" },
      { key: "dnsQueries", label: "DNS queries (24h)", source: "prom", hint: "adguard.dnsQueries" },
      { key: "blockedPct", label: "blocked %", source: "prom", hint: "adguard.blockedPct" },
    ],
  },
  traefik: {
    name: "Traefik",
    category: "Network",
    description: "Cloud-native reverse proxy and ingress controller.",
    appliesTo: COMPUTE,
    probe: "http",
    allowedProbeTypes: ["http", "tcp"],
    entries: [
      { key: "traefikVersion", label: "version", source: "manual" },
      { key: "routers", label: "routers", source: "manual", hint: "traefik.routers" },
      { key: "services", label: "services", source: "manual", hint: "traefik.services" },
    ],
  },
  nginx: {
    name: "nginx",
    category: "Network",
    description: "HTTP server and reverse proxy.",
    appliesTo: COMPUTE,
    probe: "http",
    allowedProbeTypes: ["http", "tcp"],
    entries: [
      { key: "nginxVersion", label: "version", source: "manual" },
      { key: "workers", label: "workers", source: "manual", hint: "nginx.workers" },
    ],
  },
  grafana: {
    name: "Grafana",
    category: "Monitoring",
    description: "Observability and analytics dashboards.",
    appliesTo: COMPUTE,
    probe: "http",
    allowedProbeTypes: ["http", "tcp"],
    entries: [
      { key: "grafanaVersion", label: "version", source: "manual" },
      { key: "dashboards", label: "dashboards", source: "manual", hint: "grafana.dashboards" },
      { key: "datasources", label: "datasources", source: "manual", hint: "grafana.datasources" },
    ],
  },
  prometheus: {
    name: "Prometheus",
    category: "Monitoring",
    description: "Metrics collection and time-series database.",
    appliesTo: COMPUTE,
    probe: "http",
    allowedProbeTypes: ["http", "tcp"],
    entries: [
      { key: "promVersion", label: "version", source: "manual" },
      { key: "retention", label: "retention", source: "manual", hint: "prometheus.retention" },
      { key: "targets", label: "targets", source: "manual", hint: "prometheus.targets" },
    ],
  },
  containerd: {
    name: "containerd",
    category: "Runtime",
    description: "Container runtime that actually starts the containers a kubelet asks for.",
    appliesTo: COMPUTE,
    probe: "tcp",
    allowedProbeTypes: ["tcp"],
    entries: [
      { key: "containerdVersion", label: "version", source: "manual" },
      { key: "socket", label: "socket", source: "manual", hint: "containerd.socket" },
      { key: "cgroupDriver", label: "cgroup driver", source: "manual", hint: "containerd.cgroupDriver" },
    ],
  },
  kubelet: {
    name: "kubelet",
    category: "Kubernetes",
    description: "Node agent. If it stops, the node stops being a node long before the pods notice.",
    appliesTo: COMPUTE,
    probe: "http",
    allowedProbeTypes: ["http", "tcp"],
    entries: [
      { key: "kubeletVersion", label: "version", source: "manual" },
      { key: "healthzPort", label: "healthz port", source: "manual", hint: "kubelet.healthzPort" },
      { key: "nodeName", label: "registers as", source: "manual", hint: "kubelet.nodeName" },
    ],
  },
  cnpg: {
    name: "CloudNativePG",
    category: "Kubernetes",
    description: "Postgres operator. Not a service — it is the thing that creates them.",
    appliesTo: COMPUTE,
    probe: "http",
    allowedProbeTypes: ["http", "tcp"],
    entries: [
      { key: "cnpgVersion", label: "version", source: "manual" },
      { key: "clusters", label: "clusters", source: "manual", hint: "cnpg.clusters" },
      { key: "backupTarget", label: "backup target", source: "manual", hint: "cnpg.backupTarget" },
    ],
  },
  "claude-rc": {
    name: "Claude runtime",
    category: "Tooling",
    description: "Agent runtime on the host. Shares the host PID namespace, which is worth remembering before matching processes by name.",
    appliesTo: COMPUTE,
    probe: "tcp",
    allowedProbeTypes: ["tcp"],
    entries: [
      { key: "rcVersion", label: "version", source: "manual" },
      { key: "workdir", label: "workdir", source: "manual", hint: "claude-rc.workdir" },
    ],
  },
  argocd: {
    name: "Argo CD",
    category: "DevOps",
    description: "Declarative GitOps continuous delivery for Kubernetes.",
    appliesTo: COMPUTE,
    probe: "http",
    allowedProbeTypes: ["http", "tcp"],
    entries: [
      { key: "argoVersion", label: "version", source: "manual" },
      { key: "apps", label: "applications", source: "manual", hint: "argocd.apps" },
    ],
  },
  docker: {
    name: "Docker",
    category: "DevOps",
    description: "Container runtime and daemon.",
    appliesTo: ["host", "vm"],
    probe: "tcp",
    allowedProbeTypes: ["tcp", "http"],
    entries: [
      { key: "dockerVersion", label: "version", source: "manual" },
      { key: "containers", label: "containers", source: "manual", hint: "docker.containers" },
      { key: "images", label: "images", source: "manual", hint: "docker.images" },
    ],
  },
  redis: {
    name: "Redis",
    category: "Database",
    description: "In-memory key-value data store.",
    appliesTo: COMPUTE,
    probe: "tcp",
    allowedProbeTypes: ["tcp"],
    entries: [
      { key: "redisVersion", label: "version", source: "manual" },
      { key: "memoryUsed", label: "memory used", source: "manual", hint: "redis.memoryUsed" },
      { key: "clients", label: "clients", source: "manual", hint: "redis.clients" },
    ],
  },
  nextcloud: {
    name: "Nextcloud",
    category: "App",
    description: "Self-hosted file sync and collaboration.",
    appliesTo: COMPUTE,
    probe: "http",
    allowedProbeTypes: ["http", "tcp"],
    entries: [
      { key: "nextcloudVersion", label: "version", source: "manual" },
      { key: "users", label: "users", source: "manual", hint: "nextcloud.users" },
      { key: "storageUsed", label: "storage used", source: "manual", hint: "nextcloud.storageUsed" },
    ],
  },
  homeassistant: {
    name: "Home Assistant",
    category: "App",
    description: "Open-source home automation platform.",
    appliesTo: COMPUTE,
    probe: "http",
    allowedProbeTypes: ["http", "tcp"],
    entries: [
      { key: "haVersion", label: "version", source: "manual" },
      { key: "integrations", label: "integrations", source: "manual", hint: "homeassistant.integrations" },
      { key: "devices", label: "devices", source: "manual", hint: "homeassistant.devices" },
    ],
  },
  ollama: {
    name: "Ollama",
    category: "AI",
    description: "Runs open models and serves them over an API.",
    appliesTo: COMPUTE,
    probe: "ollama",
    allowedProbeTypes: ["ollama", "http", "tcp"],
    entries: [
      { key: "ollamaVersion", label: "version", source: "manual" },
    ],
  },
  magnitude: {
    name: "Magnitude",
    category: "AI",
    description: "AI inference engine that spreads a model over GPU, RAM and SSD.",
    appliesTo: COMPUTE,
    probe: "magnitude",
    allowedProbeTypes: ["magnitude", "http", "tcp"],
    entries: [
      { key: "magnitudeVersion", label: "version", source: "manual" },
      { key: "magnitudeModel", label: "model", source: "manual", hint: "any.model" },
    ],
  },
  strata: {
    name: "Strata",
    category: "AI",
    description: "AI inference engine for large models on consumer hardware.",
    appliesTo: COMPUTE,
    probe: "strata",
    allowedProbeTypes: ["strata", "http", "tcp"],
    entries: [
      { key: "strataVersion", label: "version", source: "manual" },
      { key: "strataModel", label: "model", source: "manual", hint: "any.model" },
    ],
  },
  vllm: {
    name: "vLLM",
    category: "AI",
    description: "High-throughput AI inference server.",
    appliesTo: COMPUTE,
    probe: "vllm",
    allowedProbeTypes: ["vllm", "http", "tcp"],
    entries: [
      { key: "vllmVersion", label: "version", source: "manual" },
      { key: "vllmModel", label: "model", source: "manual", hint: "any.model" },
    ],
  },
  llamacpp: {
    name: "llama.cpp",
    category: "AI",
    description: "Lightweight AI inference server for GGUF models.",
    appliesTo: COMPUTE,
    probe: "llamacpp",
    allowedProbeTypes: ["llamacpp", "http", "tcp"],
    entries: [
      { key: "llamacppVersion", label: "version", source: "manual" },
      { key: "llamacppModel", label: "model", source: "manual", hint: "any.model" },
    ],
  },
  litellm: {
    name: "LiteLLM",
    category: "AI",
    description: "Gateway that offers many AI providers through one API.",
    appliesTo: COMPUTE,
    probe: "litellm",
    allowedProbeTypes: ["litellm", "http", "tcp"],
    entries: [
      { key: "litellmVersion", label: "version", source: "manual" },
    ],
  },
  openwebui: {
    name: "Open WebUI",
    category: "AI",
    description: "Web chat interface for local and remote AI models.",
    appliesTo: COMPUTE,
    probe: "openwebui",
    allowedProbeTypes: ["openwebui", "http", "tcp"],
    entries: [
      { key: "openwebuiVersion", label: "version", source: "manual" },
    ],
  },
  comfyui: {
    name: "ComfyUI",
    category: "AI",
    description: "Node-based image and video generation.",
    appliesTo: COMPUTE,
    probe: "comfyui",
    allowedProbeTypes: ["comfyui", "http", "tcp"],
    entries: [
      { key: "comfyuiVersion", label: "version", source: "manual" },
    ],
  },
  qdrant: {
    name: "Qdrant",
    category: "AI",
    description: "Vector database for search and RAG.",
    appliesTo: COMPUTE,
    probe: "qdrant",
    allowedProbeTypes: ["qdrant", "http", "tcp"],
    entries: [
      { key: "qdrantVersion", label: "version", source: "manual" },
    ],
  },
  langfuse: {
    name: "Langfuse",
    category: "AI",
    description: "Tracing and evaluation for LLM applications.",
    appliesTo: COMPUTE,
    probe: "langfuse",
    allowedProbeTypes: ["langfuse", "http", "tcp"],
    entries: [
      { key: "langfuseVersion", label: "version", source: "manual" },
    ],
  },
  n8n: {
    name: "n8n",
    category: "AI",
    description: "Workflow automation with AI steps.",
    appliesTo: COMPUTE,
    probe: "n8n",
    allowedProbeTypes: ["n8n", "http", "tcp"],
    entries: [
      { key: "n8nVersion", label: "version", source: "manual" },
    ],
  },
};

// Default probe type for a software id (the probe form's preset on a software
// card, mirror of defaultProbeType() for infra). Returns 'tcp' as a safe fallback
// for unknown / unprobed software so the form still renders.
export function softwareProbeType(swId: string): string {
  if (customId(swId)) return "http";
  return SOFTWARE[swId]?.probe || 'tcp';
}

// How a check is called wherever people choose or read it.
export function checkName(type: string): string {
  return programApi(type) ? SOFTWARE[type].name + " API" : type === "postgresql" ? "PostgreSQL" : type.toUpperCase();
}

export function program(node: { meta?: Record<string, unknown> } | undefined, id: string): SoftwareTemplate | undefined {
  const custom = customOf(node?.meta, id);
  return custom ? { name: custom.name, category: "Custom", entries: [], probe: custom.mcp ? "mcp" : "http", allowedProbeTypes: serviceProtocols(id, custom) }
    : SOFTWARE[id];
}

export function newProgramId() {
  // getRandomValues also works when a local installation uses plain HTTP.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return "custom-" + Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
}

// Software offered for a given infra type (empty for router/storage/etc.).
export function softwareForInfra(infraType: string): Array<{ id: string; tpl: SoftwareTemplate }> {
  return Object.entries(SOFTWARE)
    .filter(([id]) => softwareFitsInfra(id, infraType))
    .map(([id, tpl]) => ({ id, tpl }));
}
// Is a given software id valid on an infra type? (used to drop incompatible
// software when the infra changes — e.g. host→router shouldn't keep postgres)
export function softwareFitsInfra(softwareId: string | undefined | null, infraType: string): boolean {
  if (!softwareId) return true;
  const type = canonicalType(infraType) ?? infraType;
  if (customId(softwareId)) return customAllowed(type);
  if (serviceType(type)) return servicePrograms.has(softwareId);
  const s = SOFTWARE[softwareId];
  return !s || !s.appliesTo || s.appliesTo.includes(type);
}

// Infra metadata (display name + category for the picker, default probe type,
// allowed probe types for the monitoring dropdown). The one-line descriptions are
// i18n texts. Entries live in TYPE_DETAIL above; kept here so that literal
// isn't churned.
//
// allowedProbeTypes restricts ProbeControl's dropdown to transports that make
// sense for the card. Examples:
//   - host/vm/container: system (host-axis adapter) + tcp/http as alternatives
//     for an alive check. proxmox is NOT here — proxmox API talks per-PVE-node,
//     belongs to the proxmox-ve software card, not the bare host.
//   - router: tcp/http only — no host-axis adapter expected, no k8s/proxmox.
//   - k8s_database: k8s, or tcp where Dorack runs outside that cluster.
//   - k8s_namespace / k8s_pvc: k8s only — these only have meaning via the k8s
//     adapter's namespace/pvc queries; tcp/http on a namespace abstraction
//     doesn't reach anything.
//   - k8s_cluster / k8s_service: k8s + tcp/http (the latter for control-plane
//     or service-IP alive checks).
// Omitted = all PROBE_TYPES allowed (no restriction).
export const INFRA_META: Record<string, { name: string; category: string; probe: string; allowedProbeTypes?: string[] }> = {
  router:        { name: "Router",        category: "Network",    probe: "tcp",    allowedProbeTypes: ["tcp", "http"] },
  host:          { name: "Host",          category: "Compute",    probe: "system", allowedProbeTypes: ["system", "tcp", "http"] },
  vm:            { name: "VM",            category: "Compute",    probe: "system", allowedProbeTypes: ["system", "tcp", "http"] },
  container:     { name: "Container",     category: "Compute",    probe: "system", allowedProbeTypes: ["system", "tcp", "http"] },
  k8s_cluster:   { name: "K8s Cluster",   category: "Kubernetes", probe: "k8s",    allowedProbeTypes: ["k8s", "tcp", "http"] },
  k8s_namespace: { name: "K8s Namespace", category: "Kubernetes", probe: "k8s",    allowedProbeTypes: ["k8s"] },
  k8s_service:   { name: "K8s Service",   category: "Kubernetes", probe: "k8s",    allowedProbeTypes: ["k8s", "tcp", "http"] },
  k8s_pvc:       { name: "K8s PVC",       category: "Kubernetes", probe: "k8s",    allowedProbeTypes: ["k8s"] },
  k8s_cronjob:   { name: "K8s CronJob",   category: "Kubernetes", probe: "k8s",    allowedProbeTypes: ["k8s"] },
  k8s_database:  { name: "Database Cluster", category: "Kubernetes", probe: "k8s", allowedProbeTypes: ["k8s", "tcp"] },
  // Reachable over the network, and that is all the probe can say. For an
  // external service an alive check is often a check of the provider's edge
  // rather than of the thing (an identity proxy in front answers 200 either
  // way) — which is what meta.probeSkipped is for.
  external_service: { name: "External Service", category: "External", probe: "http", allowedProbeTypes: ["http", "tcp", "mcp"] },
  hosted_app:    { name: "Hosted App",    category: "External",   probe: "http",   allowedProbeTypes: ["http", "tcp"] },
  share:         { name: "Share",         category: "Storage",    probe: "tcp",    allowedProbeTypes: ["tcp"] },
};

// Every probe type that the backend collector + buildProbe support. Used as
// the fallback when a card hasn't declared an allowedProbeTypes restriction,
// and as the universe of options the dropdown can possibly offer.
export const PROBE_TYPES = ["tcp", "http", "k8s", "proxmox", "system"];

// Probe types ProbeControl should offer for a given aspect (infra card or
// software id). Falls back to PROBE_TYPES when a card hasn't declared a
// restriction. The caller (ProbeControl) is responsible for keeping a
// saved-but-out-of-list type visible so legacy probes can still be edited.
// The server's own Proxmox token goes with that check, so only an administrator
// says where to. api/src/lib/token-checks.ts holds to the same.
export const checksFor = (isAdmin: boolean, types: string[]) => isAdmin ? types : types.filter(type => type !== "proxmox");

export function allowedProbeTypesFor(node: any, aspect: string): string[] {
  if (aspect === "infra") {
    return INFRA_META[canonicalType(node?.type) ?? ""]?.allowedProbeTypes ?? PROBE_TYPES;
  }
  if (customId(aspect) || serviceType(node?.type)) return serviceProtocols(aspect, customOf(node?.meta, aspect));
  return SOFTWARE[aspect]?.allowedProbeTypes ?? PROBE_TYPES;
}

// meta.software is an array of software ids. A bare string (single-select era)
// is tolerated and wrapped, so no migration is strictly required.
export function softwareIds(node: any): string[] {
  const s = node?.meta?.software;
  if (Array.isArray(s)) return s.filter(Boolean);
  return s ? [s] : [];
}
// Short forms that have always been accepted by the icon map. They used to
// stop there: a node typed `svc` got a service icon and an EMPTY detail
// panel, because TYPE_DETAIL had no such key. Same outcome as a type nobody
// recognises, dressed as a type we do.
export const TYPE_ALIAS: Record<string, string> = {
  ct: "container",
  ns: "k8s_namespace",
  pvc: "k8s_pvc",
  svc: "k8s_service",
};

// The whole vocabulary — what /api/nodes accepts for `type`. Canonical names
// plus the aliases above, and every member resolves to a detail schema.
export const NODE_TYPES: readonly string[] = [
  ...Object.keys(TYPE_DETAIL),
  ...Object.keys(TYPE_ALIAS),
];

export function canonicalType(type?: string): string | undefined {
  if (!type) return undefined;
  return TYPE_ALIAS[type] ?? type;
}

// Infra-only detail entries — software lives in its own sections, not merged
// into the spec.
export function infraEntries(node: any): DetailEntry[] {
  const t = canonicalType(node?.type) ?? canonicalType(node?.kind);
  return (t ? TYPE_DETAIL[t] : undefined) || [];
}
// Software still addable to this node (compatible with its infra + not already
// present).
export function availableSoftware(node: any): Array<{ id: string; tpl: SoftwareTemplate }> {
  const have = new Set(softwareIds(node));
  return softwareForInfra(node?.type).filter(({ id }) => !have.has(id));
}
// On an infra change, keep only software that still fits the new infra.
export function keepCompatibleSoftware(node: any, newType: string): string[] {
  return softwareIds(node).filter((id) => softwareFitsInfra(id, newType));
}
// Default probe type for a node's infra (the probe form's preset).
export function defaultProbeType(node: any): string {
  return INFRA_META[canonicalType(node?.type) ?? ""]?.probe ?? "tcp";
}

// Humanize a leftover manual key the schema didn't declare, so user data is
// never silently dropped (e.g. someone adds meta.manual.foo by hand).
export function humanizeKey(k: string): string {
  return k
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
}
