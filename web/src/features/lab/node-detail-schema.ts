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
// Field labels are technical identifiers shown verbatim in both languages
// (house convention: don't translate technical terms). Widget section headers
// are i18n keys.

// "system" = host-axis adapter (ssh / snmp / agent). Not yet built — fields
// declared with this source render as `(auto)` until a host-axis adapter lands.
// Kept separate from "proxmox" on purpose: proxmox is a SOFTWARE that happens
// to know the host, but host identity (os/kernel/uptime/metrics) belongs on
// the infra axis so it doesn't disappear when you swap software around.
export type FieldSource = "manual" | "system" | "k8s" | "proxmox" | "prom" | "router" | "postgresql";

// Localized text — either a bare string (same for all langs, e.g. tech terms)
// or an inline { en, ko } object. Kept inline in this schema (rather than i18n
// keys) so adding/editing a field shows both languages next to each other.
export type Localized = string | { en: string; ko: string };

// Resolve a Localized value for a given language code (i18n.language).
// Bare strings pass through; objects pick by language prefix, falling back to en.
export function loc(v: Localized | undefined, lang?: string): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  return (lang || "").toLowerCase().startsWith("ko") ? v.ko : v.en;
}

export interface FieldDef {
  key: string; // bag key: meta.manual.<key> (manual) | meta.observed.<key> (else)
  label: string; // shown verbatim
  unit?: string;
  source: FieldSource;
  selectable?: boolean;
  // Typed by hand, unless an agent reports meta.observed.<key>. "maybe": not
  // every host has it, so an empty field does not promise to fill itself.
  agent?: boolean | "maybe";
  hint?: Localized; // one-line description shown in the gallery picker
  ko?: string; // a label that is a plain word rather than an identifier
  koValues?: Record<string, string>; // Korean for what a reading can say
  time?: boolean; // a reading that is a point in time
}

export type WidgetName = "gauges" | "childList" | "countGrid" | "workloadList";

export interface WidgetDef {
  widget: WidgetName;
  header: string; // i18n key under nd.widget.*
  source: FieldSource;
  metrics?: string[]; // gauges: which meta.observed.metrics.* keys to render
  childTypes?: string[]; // childList: which child node types to include
  hint?: Localized; // one-line description shown in the gallery picker
}

export type DetailEntry = FieldDef | WidgetDef;

export function isWidget(e: DetailEntry): e is WidgetDef {
  return (e as WidgetDef).widget !== undefined;
}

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
    { key: "role", label: "role", source: "manual", hint: { en: "What this host does (e.g. hypervisor, storage)", ko: "이 호스트의 역할 (예: 하이퍼바이저, 스토리지)" } },
    { key: "hostname", label: "hostname", source: "manual", agent: true, hint: { en: "Local network hostname", ko: "로컬 네트워크 호스트명" } },
    { key: "ip", label: "IP", source: "manual", agent: true, hint: { en: "Primary IP on the LAN", ko: "LAN 상의 주 IP" } },
    { key: "vendor", label: "vendor", source: "manual", hint: { en: "Hardware vendor or platform", ko: "하드웨어 벤더 / 플랫폼" } },
    { key: "gpu", label: "GPU", source: "manual", agent: "maybe", hint: { en: "GPU model and count", ko: "GPU 모델과 개수" } },
    { key: "vram", label: "VRAM", source: "manual", agent: "maybe", hint: { en: "GPU memory (e.g. 24 GB)", ko: "GPU 메모리 (예: 24 GB)" } },
    // host-axis identity + metrics, from the agent or node_exporter.
    // Deliberately NOT sourced from "proxmox" — proxmox is a software, and
    // host info must survive swapping software in and out.
    { key: "os", label: "OS", source: "system", hint: { en: "Operating system distribution", ko: "운영체제 배포판" } },
    { key: "kernel", label: "kernel", source: "system", hint: { en: "Running kernel version", ko: "실행 중인 커널 버전" } },
    { key: "uptime", label: "uptime", source: "system", hint: { en: "Time since last boot", ko: "마지막 부팅 이후 경과 시간" } },
    { widget: "gauges", header: "nd.widget.resources", source: "system", metrics: ["cpu", "mem", "disk"] },
  ],
  vm: [
    { key: "role", label: "role", source: "manual", hint: { en: "What this VM does (e.g. k8s node, db)", ko: "이 VM의 역할 (예: k8s 노드, DB)" } },
    { key: "vmId", label: "VMID", source: "manual", hint: { en: "Proxmox VM ID", ko: "Proxmox VM ID" } },
    { key: "ip", label: "IP", source: "manual", agent: true, hint: { en: "Primary IP on the LAN", ko: "LAN 상의 주 IP" } },
    { key: "k8s_version", label: "k8s version", source: "manual", hint: { en: "Kubernetes version on this VM", ko: "이 VM의 쿠버네티스 버전" } },
    { key: "pool", label: "pool", source: "manual", hint: { en: "Proxmox resource pool", ko: "Proxmox 리소스 풀" } },
    // The agent, or a node_exporter running INSIDE the guest, fills these. Only
    // the agent knows vcpu and mac. Nothing asks the host for guest_os.
    { key: "os", label: "OS", source: "system", hint: { en: "Guest operating system", ko: "게스트 운영체제" } },
    { key: "kernel", label: "kernel", source: "system", hint: { en: "Guest kernel version", ko: "게스트 커널 버전" } },
    { key: "guest_os", label: "guest OS", source: "manual", hint: { en: "Guest OS reported by the host", ko: "호스트가 보고한 게스트 OS" } },
    { key: "vcpu", label: "vCPU", source: "system", hint: { en: "Allocated vCPU count", ko: "할당된 vCPU 수" } },
    { key: "gpu", label: "GPU", source: "manual", agent: "maybe", hint: { en: "GPU model and count", ko: "GPU 모델과 개수" } },
    { key: "vram", label: "VRAM", source: "manual", agent: "maybe", hint: { en: "GPU memory (e.g. 24 GB)", ko: "GPU 메모리 (예: 24 GB)" } },
    { key: "uptime", label: "uptime", source: "system", hint: { en: "Time since last boot", ko: "마지막 부팅 이후 경과 시간" } },
    { key: "mac", label: "MAC", source: "system", hint: { en: "Primary NIC MAC address", ko: "주 NIC의 MAC 주소" } },
    { widget: "gauges", header: "nd.widget.resources", source: "system", metrics: ["cpu", "mem", "disk"] },
  ],
  container: [
    { key: "role", label: "role", source: "manual", hint: { en: "What this container does", ko: "이 컨테이너의 역할" } },
    { key: "ctId", label: "CTID", source: "manual", hint: { en: "Proxmox container ID", ko: "Proxmox 컨테이너 ID" } },
    { key: "ip", label: "IP", source: "manual", agent: true, hint: { en: "Primary IP on the LAN", ko: "LAN 상의 주 IP" } },
    { key: "port", label: "port", source: "manual", hint: { en: "Primary service port", ko: "주 서비스 포트" } },
    { key: "image", label: "image", source: "system", hint: { en: "Docker image it was started from", ko: "컨테이너를 만든 Docker 이미지" } },
    { key: "os", label: "OS", source: "system", hint: { en: "Container OS template", ko: "컨테이너 OS 템플릿" } },
    { key: "kernel", label: "kernel", source: "system", hint: { en: "Shared host kernel", ko: "공유 호스트 커널" } },
    { key: "vcpu", label: "vCPU", source: "system", hint: { en: "Allocated vCPU count", ko: "할당된 vCPU 수" } },
    { key: "gpu", label: "GPU", source: "manual", agent: "maybe", hint: { en: "GPU model and count", ko: "GPU 모델과 개수" } },
    { key: "vram", label: "VRAM", source: "manual", agent: "maybe", hint: { en: "GPU memory (e.g. 24 GB)", ko: "GPU 메모리 (예: 24 GB)" } },
    { key: "uptime", label: "uptime", source: "system", hint: { en: "Time since last boot", ko: "마지막 부팅 이후 경과 시간" } },
    { widget: "gauges", header: "nd.widget.resources", source: "system", metrics: ["cpu", "mem", "disk"] },
  ],
  k8s_namespace: [
    { key: "apps", label: "apps", source: "k8s", hint: { en: "Applications deployed here", ko: "이곳에 배포된 애플리케이션" } },
    { key: "certs", label: "certs", source: "k8s", hint: { en: "TLS certificates in this namespace", ko: "이 네임스페이스의 TLS 인증서" } },
    { key: "lb_ip", label: "LB IP", source: "k8s", hint: { en: "Ingress LoadBalancer external IP", ko: "Ingress LoadBalancer 외부 IP" } },
    { widget: "countGrid", header: "nd.widget.workloads", source: "k8s" },
    { widget: "gauges", header: "nd.widget.requests", source: "prom", metrics: ["cpu_req", "mem_req"] },
    { widget: "workloadList", header: "nd.widget.pods", source: "k8s" },
  ],
  router: [
    { key: "vendor", label: "vendor", source: "manual", hint: { en: "Router vendor (e.g. Ubiquiti)", ko: "라우터 벤더 (예: Ubiquiti)" } },
    { key: "model", label: "model", source: "manual", hint: { en: "Router model", ko: "라우터 모델" } },
    { key: "ip", label: "IP", source: "manual", hint: { en: "Router LAN IP", ko: "라우터 LAN IP" } },
    { key: "lanCidr", label: "LAN CIDR", source: "manual", hint: { en: "LAN subnet in CIDR notation", ko: "LAN 서브넷 (CIDR 표기)" } },
    { key: "features", label: "features", source: "manual", hint: { en: "Notable features (VLAN, VPN, etc.)", ko: "주요 기능 (VLAN, VPN 등)" } },
    { key: "version", label: "firmware", source: "manual", hint: { en: "Firmware version", ko: "펌웨어 버전" } },
    { key: "wan_ip", label: "WAN IP", source: "manual", hint: { en: "WAN-side public IP", ko: "WAN 측 공인 IP" } },
    { key: "uptime", label: "uptime", source: "router", hint: { en: "Time since last boot", ko: "마지막 부팅 이후 경과 시간" } },
  ],
  k8s_cluster: [
    { key: "distribution", label: "distribution", source: "manual", hint: { en: "Kubernetes distribution (e.g. kubeadm)", ko: "쿠버네티스 배포판 (예: kubeadm)" } },
    { key: "cni", label: "CNI", source: "manual", hint: { en: "CNI plugin (e.g. Calico, Cilium)", ko: "CNI 플러그인 (예: Calico, Cilium)" } },
    { key: "podCidr", label: "pod CIDR", source: "manual", hint: { en: "Pod network CIDR", ko: "Pod 네트워크 CIDR" } },
    { key: "serviceCidr", label: "service CIDR", source: "manual", hint: { en: "Service network CIDR", ko: "Service 네트워크 CIDR" } },
    { key: "version", label: "version", source: "k8s", hint: { en: "Cluster Kubernetes version", ko: "클러스터 쿠버네티스 버전" } },
    { key: "nodes", label: "nodes", source: "k8s", hint: { en: "Number of nodes in the cluster", ko: "클러스터 노드 수" } },
    { widget: "countGrid", header: "nd.widget.workloads", source: "k8s" },
  ],
  k8s_service: [
    { key: "svc_type", label: "type", source: "k8s", hint: { en: "Service type (ClusterIP, LoadBalancer)", ko: "서비스 타입 (ClusterIP, LoadBalancer)" } },
    { key: "clusterIP", label: "cluster IP", source: "k8s", hint: { en: "In-cluster virtual IP", ko: "클러스터 내부 가상 IP" } },
    { key: "ports", label: "ports", source: "k8s", hint: { en: "Exposed ports and protocols", ko: "노출 포트 및 프로토콜" } },
    { key: "selector", label: "selector", source: "k8s", hint: { en: "Pod selector labels", ko: "Pod selector 레이블" } },
    { key: "endpoints", label: "endpoints", source: "k8s", hint: { en: "Backing pod endpoints", ko: "백엔드 Pod 엔드포인트" } },
  ],
  k8s_pvc: [
    { key: "storageClass", label: "storage class", source: "k8s", hint: { en: "StorageClass providing the volume", ko: "볼륨을 제공하는 StorageClass" } },
    { key: "capacity", label: "capacity", source: "k8s", hint: { en: "Requested storage size", ko: "요청한 스토리지 크기" } },
    { key: "accessMode", label: "access mode", source: "k8s", hint: { en: "Access mode (RWO, RWX)", ko: "접근 모드 (RWO, RWX)" } },
    { key: "volumeName", label: "volume", source: "k8s", hint: { en: "Bound PersistentVolume name", ko: "바인딩된 PersistentVolume 이름" } },
    { key: "phase", label: "phase", source: "k8s", hint: { en: "PVC lifecycle phase", ko: "PVC 라이프사이클 단계" } },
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
    { key: "schedule", label: "schedule", source: "k8s", hint: { en: "Cron expression", ko: "cron 표현식" } },
    { key: "lastScheduleTime", label: "last run", source: "k8s", hint: { en: "When it last started", ko: "마지막으로 시작한 시각" } },
    { key: "lastSuccessfulTime", label: "last success", source: "k8s", hint: { en: "When it last completed successfully", ko: "마지막으로 성공한 시각" } },
    { key: "lastStatus", label: "last status", source: "k8s", hint: { en: "Outcome of the most recent run", ko: "가장 최근 실행의 결과" } },
    { key: "suspend", label: "suspended", source: "k8s", hint: { en: "Whether the schedule is paused", ko: "스케줄이 일시 중지됐는지" } },
    { key: "target", label: "target", source: "manual", hint: { en: "What this job acts on (e.g. which database)", ko: "이 작업의 대상 (예: 어느 데이터베이스)" } },
  ],
  // A database an operator runs as one unit: several instances, their disks and
  // their Services. Named for what it is, not for the operator, so that another
  // one needs a reader in the api and nothing here. A database in a container
  // or on a server stays software of that node.
  //
  // The backup rows are only there when the operator does the backups. See
  // api/src/health/adapters/cnpg.ts for why that matters.
  k8s_database: [
    { key: "engine", label: "engine", ko: "엔진", source: "k8s", hint: { en: "Database and its version", ko: "데이터베이스와 버전" } },
    { key: "operator", label: "operator", ko: "오퍼레이터", source: "k8s", hint: { en: "What runs the cluster", ko: "클러스터를 관리하는 오퍼레이터" } },
    { key: "instances", label: "instances", ko: "인스턴스", source: "k8s", hint: { en: "Ready and wanted instances", ko: "준비된 인스턴스 수와 설정한 수" } },
    { key: "primary", label: "primary", ko: "프라이머리", source: "k8s", hint: { en: "The instance that takes writes", ko: "쓰기를 처리하는 인스턴스" } },
    { key: "storage", label: "storage", ko: "스토리지", source: "k8s", hint: { en: "Requested size of each instance", ko: "인스턴스마다 요청한 용량" } },
    { key: "backup", label: "backup", ko: "백업 방식", source: "k8s", hint: { en: "How the operator backs it up", ko: "오퍼레이터가 백업하는 방식" },
      koValues: { "Barman Cloud plugin": "Barman Cloud 플러그인", "Built-in Barman Cloud": "내장 Barman Cloud", "Volume snapshot": "볼륨 스냅샷" } },
    { key: "lastBackup", label: "last backup", ko: "최근 백업 성공", source: "k8s", time: true, hint: { en: "Last successful backup", ko: "마지막으로 성공한 백업" }, koValues: { "none yet": "아직 기록 없음" } },
    { key: "failedBackup", label: "failed backup", ko: "최근 백업 실패", source: "k8s", time: true, hint: { en: "Last failed backup", ko: "마지막으로 실패한 백업" } },
    { key: "archiving", label: "WAL archiving", ko: "WAL 아카이빙", source: "k8s", hint: { en: "Whether changes are archived continuously", ko: "변경 기록을 계속 보관하는지" },
      koValues: { working: "정상", failing: "실패", "not started": "아직 기록 없음" } },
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
    { key: "provider", label: "provider", source: "manual", hint: { en: "Who operates it", ko: "누가 운영하는가" } },
    { key: "scope", label: "scope", source: "manual", hint: { en: "What we depend on it for", ko: "무엇을 의존하고 있는가" } },
    { key: "endpoint", label: "endpoint", source: "manual", hint: { en: "Public endpoint or console URL", ko: "공개 엔드포인트 또는 콘솔 주소" } },
    { key: "account", label: "account", source: "manual", hint: { en: "Account or tenant identifier", ko: "계정 또는 테넌트 식별자" } },
    { key: "support", label: "support", source: "manual", hint: { en: "Where to go when it breaks", ko: "장애 시 연락 경로" } },
  ],
  // Ours, deployed by us, running on somebody else's platform — a Cloudflare
  // Worker, a managed function. Kept apart from external_service because the
  // distinction that matters in an incident is whether we can fix it, and
  // these have a version and a deploy that answer to us.
  hosted_app: [
    { key: "platform", label: "platform", source: "manual", hint: { en: "Where it runs (e.g. Cloudflare Workers)", ko: "어디서 도는가 (예: Cloudflare Workers)" } },
    { key: "url", label: "URL", source: "manual", hint: { en: "Public address", ko: "공개 주소" } },
    { key: "repo", label: "repo", source: "manual", hint: { en: "Source repository", ko: "소스 저장소" } },
    { key: "deployedVersion", label: "version", source: "manual", hint: { en: "Version currently deployed", ko: "현재 배포된 버전" } },
  ],
  share: [
    { key: "protocol", label: "protocol", source: "manual", hint: { en: "Share protocol (NFS, SMB)", ko: "공유 프로토콜 (NFS, SMB)" } },
    { key: "size", label: "size", source: "manual", hint: { en: "Total share capacity", ko: "전체 공유 용량" } },
    { key: "export", label: "export", source: "manual", hint: { en: "Export path on the server", ko: "서버상의 export 경로" } },
    { key: "path", label: "path", source: "manual", hint: { en: "Mount path on clients", ko: "클라이언트 마운트 경로" } },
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
      { key: "pveVersion", label: "Proxmox version", source: "proxmox", hint: { en: "Proxmox VE version", ko: "Proxmox VE 버전" } },
      { key: "vmCount", label: "VMs", source: "proxmox", hint: { en: "Number of VMs managed", ko: "관리 중인 VM 수" } },
      { key: "ctCount", label: "CTs", source: "proxmox", hint: { en: "Number of LXC containers", ko: "LXC 컨테이너 수" } },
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
      { key: "pgVersion", label: "version", source: "postgresql", selectable: true, hint: { en: "Version", ko: "버전" } },
      { key: "pgDatabase", label: "database", source: "postgresql", selectable: true, hint: { en: "Database name", ko: "데이터베이스 이름" } },
      { key: "dbSize", label: "DB size", source: "postgresql", selectable: true, hint: { en: "Database size", ko: "DB 용량" } },
      { key: "connections", label: "connections", source: "postgresql", selectable: true, hint: { en: "Current connections", ko: "현재 연결 수" } },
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
      { key: "jellyfinVersion", label: "version", source: "manual", hint: { en: "Jellyfin server version", ko: "Jellyfin 서버 버전" } },
      { key: "activeStreams", label: "active streams", source: "prom", hint: { en: "Currently streaming sessions", ko: "현재 스트리밍 세션 수" } },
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
      { key: "adguardVersion", label: "version", source: "manual", hint: { en: "AdGuard Home version", ko: "AdGuard Home 버전" } },
      { key: "dnsQueries", label: "DNS queries (24h)", source: "prom", hint: { en: "DNS queries served in last 24h", ko: "최근 24시간 DNS 쿼리 수" } },
      { key: "blockedPct", label: "blocked %", source: "prom", hint: { en: "Percent of queries blocked", ko: "차단된 쿼리 비율" } },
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
      { key: "traefikVersion", label: "version", source: "manual", hint: { en: "Traefik version", ko: "Traefik 버전" } },
      { key: "routers", label: "routers", source: "manual", hint: { en: "Number of configured routers", ko: "구성된 라우터 수" } },
      { key: "services", label: "services", source: "manual", hint: { en: "Number of backend services", ko: "백엔드 서비스 수" } },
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
      { key: "nginxVersion", label: "version", source: "manual", hint: { en: "nginx version", ko: "nginx 버전" } },
      { key: "workers", label: "workers", source: "manual", hint: { en: "Worker processes", ko: "워커 프로세스 수" } },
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
      { key: "grafanaVersion", label: "version", source: "manual", hint: { en: "Grafana version", ko: "Grafana 버전" } },
      { key: "dashboards", label: "dashboards", source: "manual", hint: { en: "Number of dashboards", ko: "대시보드 수" } },
      { key: "datasources", label: "datasources", source: "manual", hint: { en: "Number of data sources", ko: "데이터 소스 수" } },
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
      { key: "promVersion", label: "version", source: "manual", hint: { en: "Prometheus version", ko: "Prometheus 버전" } },
      { key: "retention", label: "retention", source: "manual", hint: { en: "Metric retention period", ko: "메트릭 보존 기간" } },
      { key: "targets", label: "targets", source: "manual", hint: { en: "Scrape targets count", ko: "스크레이프 타겟 수" } },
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
      { key: "containerdVersion", label: "version", source: "manual", hint: { en: "containerd version", ko: "containerd 버전" } },
      { key: "socket", label: "socket", source: "manual", hint: { en: "CRI socket path", ko: "CRI 소켓 경로" } },
      { key: "cgroupDriver", label: "cgroup driver", source: "manual", hint: { en: "systemd or cgroupfs", ko: "systemd 또는 cgroupfs" } },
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
      { key: "kubeletVersion", label: "version", source: "manual", hint: { en: "kubelet version", ko: "kubelet 버전" } },
      { key: "healthzPort", label: "healthz port", source: "manual", hint: { en: "Port serving /healthz (usually 10248)", ko: "/healthz 포트 (보통 10248)" } },
      { key: "nodeName", label: "registers as", source: "manual", hint: { en: "Node name it registers under", ko: "등록되는 노드 이름" } },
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
      { key: "cnpgVersion", label: "version", source: "manual", hint: { en: "Operator version", ko: "오퍼레이터 버전" } },
      { key: "clusters", label: "clusters", source: "manual", hint: { en: "Postgres clusters it manages", ko: "관리 중인 Postgres 클러스터" } },
      { key: "backupTarget", label: "backup target", source: "manual", hint: { en: "Where backups are written", ko: "백업이 쓰이는 곳" } },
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
      { key: "rcVersion", label: "version", source: "manual", hint: { en: "Runtime version", ko: "런타임 버전" } },
      { key: "workdir", label: "workdir", source: "manual", hint: { en: "Working directory it operates in", ko: "작업 디렉토리" } },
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
      { key: "argoVersion", label: "version", source: "manual", hint: { en: "Argo CD version", ko: "Argo CD 버전" } },
      { key: "apps", label: "applications", source: "manual", hint: { en: "Managed applications", ko: "관리 중인 애플리케이션 수" } },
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
      { key: "dockerVersion", label: "version", source: "manual", hint: { en: "Docker engine version", ko: "Docker 엔진 버전" } },
      { key: "containers", label: "containers", source: "manual", hint: { en: "Running containers", ko: "실행 중인 컨테이너 수" } },
      { key: "images", label: "images", source: "manual", hint: { en: "Local images count", ko: "로컬 이미지 수" } },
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
      { key: "redisVersion", label: "version", source: "manual", hint: { en: "Redis version", ko: "Redis 버전" } },
      { key: "memoryUsed", label: "memory used", source: "manual", hint: { en: "Memory in use", ko: "사용 중인 메모리" } },
      { key: "clients", label: "clients", source: "manual", hint: { en: "Connected clients", ko: "연결된 클라이언트 수" } },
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
      { key: "nextcloudVersion", label: "version", source: "manual", hint: { en: "Nextcloud version", ko: "Nextcloud 버전" } },
      { key: "users", label: "users", source: "manual", hint: { en: "Registered users", ko: "등록된 사용자 수" } },
      { key: "storageUsed", label: "storage used", source: "manual", hint: { en: "Storage in use", ko: "사용 중인 스토리지" } },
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
      { key: "haVersion", label: "version", source: "manual", hint: { en: "Home Assistant version", ko: "Home Assistant 버전" } },
      { key: "integrations", label: "integrations", source: "manual", hint: { en: "Active integrations", ko: "활성 통합 수" } },
      { key: "devices", label: "devices", source: "manual", hint: { en: "Connected devices", ko: "연결된 기기 수" } },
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
      { key: "ollamaVersion", label: "version", source: "manual", hint: { en: "Ollama version", ko: "Ollama 버전" } },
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
      { key: "magnitudeVersion", label: "version", source: "manual", hint: { en: "Magnitude version", ko: "Magnitude 버전" } },
      { key: "magnitudeModel", label: "model", source: "manual", hint: { en: "Model it serves", ko: "서비스 중인 모델" } },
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
      { key: "strataVersion", label: "version", source: "manual", hint: { en: "Strata version", ko: "Strata 버전" } },
      { key: "strataModel", label: "model", source: "manual", hint: { en: "Model it serves", ko: "서비스 중인 모델" } },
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
      { key: "vllmVersion", label: "version", source: "manual", hint: { en: "vLLM version", ko: "vLLM 버전" } },
      { key: "vllmModel", label: "model", source: "manual", hint: { en: "Model it serves", ko: "서비스 중인 모델" } },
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
      { key: "llamacppVersion", label: "version", source: "manual", hint: { en: "llama.cpp version", ko: "llama.cpp 버전" } },
      { key: "llamacppModel", label: "model", source: "manual", hint: { en: "Model it serves", ko: "서비스 중인 모델" } },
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
      { key: "litellmVersion", label: "version", source: "manual", hint: { en: "LiteLLM version", ko: "LiteLLM 버전" } },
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
      { key: "openwebuiVersion", label: "version", source: "manual", hint: { en: "Open WebUI version", ko: "Open WebUI 버전" } },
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
      { key: "comfyuiVersion", label: "version", source: "manual", hint: { en: "ComfyUI version", ko: "ComfyUI 버전" } },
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
      { key: "qdrantVersion", label: "version", source: "manual", hint: { en: "Qdrant version", ko: "Qdrant 버전" } },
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
      { key: "langfuseVersion", label: "version", source: "manual", hint: { en: "Langfuse version", ko: "Langfuse 버전" } },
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
      { key: "n8nVersion", label: "version", source: "manual", hint: { en: "n8n version", ko: "n8n 버전" } },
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
// allowed probe types for the monitoring dropdown, one-line description for the
// gallery card). Entries live in TYPE_DETAIL above; kept here so that literal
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
export const INFRA_META: Record<string, { name: string; category: string; probe: string; description: string; allowedProbeTypes?: string[] }> = {
  router:        { name: "Router",        category: "Network",    probe: "tcp",    allowedProbeTypes: ["tcp", "http"],            description: "Network gateway connecting your LAN to the internet." },
  host:          { name: "Host",          category: "Compute",    probe: "system", allowedProbeTypes: ["system", "tcp", "http"],  description: "Physical or bare-metal machine." },
  vm:            { name: "VM",            category: "Compute",    probe: "system", allowedProbeTypes: ["system", "tcp", "http"],  description: "Virtual machine running on a hypervisor." },
  container:     { name: "Container",     category: "Compute",    probe: "system", allowedProbeTypes: ["system", "tcp", "http"],  description: "Lightweight OS-level container (e.g. LXC)." },
  k8s_cluster:   { name: "K8s Cluster",   category: "Kubernetes", probe: "k8s",    allowedProbeTypes: ["k8s", "tcp", "http"],     description: "A Kubernetes cluster." },
  k8s_namespace: { name: "K8s Namespace", category: "Kubernetes", probe: "k8s",    allowedProbeTypes: ["k8s"],                    description: "A namespace grouping workloads within a cluster." },
  k8s_service:   { name: "K8s Service",   category: "Kubernetes", probe: "k8s",    allowedProbeTypes: ["k8s", "tcp", "http"],     description: "A service exposing pods within a cluster." },
  k8s_pvc:       { name: "K8s PVC",       category: "Kubernetes", probe: "k8s",    allowedProbeTypes: ["k8s"],                    description: "A persistent volume claim for stateful storage." },
  k8s_cronjob:   { name: "K8s CronJob",   category: "Kubernetes", probe: "k8s",    allowedProbeTypes: ["k8s"],                    description: "A job that runs on a schedule." },
  k8s_database:  { name: "Database Cluster", category: "Kubernetes", probe: "k8s", allowedProbeTypes: ["k8s", "tcp"],             description: "A database that a Kubernetes operator runs." },
  // Reachable over the network, and that is all the probe can say. For an
  // external service an alive check is often a check of the provider's edge
  // rather than of the thing (an identity proxy in front answers 200 either
  // way) — which is what meta.probeSkipped is for.
  external_service: { name: "External Service", category: "External", probe: "http", allowedProbeTypes: ["http", "tcp", "mcp"], description: "Something you depend on and do not run." },
  hosted_app:    { name: "Hosted App",    category: "External",   probe: "http",   allowedProbeTypes: ["http", "tcp"],            description: "An app you deploy yourself, on a hosting platform or straight on your own server." },
  share:         { name: "Share",         category: "Storage",    probe: "tcp",    allowedProbeTypes: ["tcp"],                    description: "A network file share (NFS, SMB)." },
};

// Every probe type that the backend collector + buildProbe support. Used as
// the fallback when a card hasn't declared an allowedProbeTypes restriction,
// and as the universe of options the dropdown can possibly offer.
export const PROBE_TYPES = ["tcp", "http", "k8s", "proxmox", "system"];

// Probe types ProbeControl should offer for a given aspect (infra card or
// software id). Falls back to PROBE_TYPES when a card hasn't declared a
// restriction. The caller (ProbeControl) is responsible for keeping a
// saved-but-out-of-list type visible so legacy probes can still be edited.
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
