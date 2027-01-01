// API client — fetches the inventory/runbooks/alerts the web shell needs.
// Errors bubble to React Query; callers don't need try/catch.

import type { ContainerView, DockerFacts } from "../../../../api/src/agents/containers";
import type { AgentState } from "../../../../api/src/agents/policy";
import type { AppRelease, DorackUpdate, Installation, UpdateBackup, UpdateFacts, UpdateState } from "../../../../api/src/agents/release";
import type { Overlay } from "../../../../api/src/notify/overlay";
import type { Cause } from "../../../../api/src/usage/causes";
import type { EventFacts, EventKind, EventLabel, Kept } from "../../../../api/src/usage/events";
import type { Choices, Conditions, Step } from "../../../../api/src/usage/history";
import type { JobView, RunView, Schedule } from "../../../../api/src/jobs/types";
import type { Report, ReportKind } from "../../../../api/src/usage/report-rules";
import type { MarkCause, MarkKind, Range } from "../../../../api/src/usage/samples";
import type { McpReading } from "../../../../api/src/lib/mcp-servers";
import type { Lang } from "@/i18n/languages";
import type { MailServer } from "@/lib/mail-services";

export type CurrentState = "ok" | "warn" | "err" | "unknown" | "maintenance" | "unmonitored";
type Assessment = {
  status: CurrentState;
  reason: "maintenance" | "unmonitored" | "disabled" | "pending" | "invalidTime" | "stale" | "result";
};
export interface ApiNode {
  // Server assessment. The legacy status below is the stored judgement.
  currentHealth?: Assessment & {
    primary: string | null;
    checks: Record<string, Assessment & { periodMs: number; validForMs: number }>;
    extraFailures: string[];
  };
  id: string;
  uid: string;
  editVersion: string;
  type: string;
  parentId: string | null;
  name: string;
  status: "ok" | "warn" | "err" | "unknown";
  // Derived by the api from the node's own probe config, never stored.
  // `status: "unknown"` with `monitored: false` means nothing is watching it;
  // with `monitored: true` it means something looked and could not tell.
  monitored?: boolean;
  meta: Record<string, unknown>;
  // Free-form labels — hybrid format. "wireguard" = bare label, "env:prod" =
  // key:value (parsed at filter time, stored as-is).
  tags: string[];
  position: { x: number; y: number } | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiEdge {
  id: string;
  sourceId: string;
  targetId: string;
  type: string;
  meta: Record<string, unknown>;
  createdAt: string;
}

export interface RunbookTemplateRef {
  source: string; id: string; version: string; derivedAt: string;
}
export interface RunbookMeta {
  tags: string[];
  runbookRefs: string[];
  severity: string;
  author: string;
  template: RunbookTemplateRef | null;
  schema: number;
  /** The event it was written about. */
  event?: string;
  /** Or the report. */
  report?: string;
}
export interface ApiRunbook {
  id: string;
  title: string;
  category: "task" | "sop" | "incident" | "postmortem" | "design_doc";
  status: "planned" | "in_progress" | "completed" | "rolled_back";
  summary: string;
  markdown: string;
  nodeRefs: string[];
  meta: RunbookMeta;
  createdAt: string;
  updatedAt: string;
  revision: string;          // changes with the content; see updateRunbook
}

export interface ApiAlert {
  nodeUid?: string | null;
  incidentId?: string | null;
  eventKind?: "opened" | "recovered" | "ended" | null;
  checkKey?: string | null;
  closedAt?: string | null;
  outageId?: string | null;
  /** The check at which that outage began. */
  cause?: { nodeUid: string; checkKey: string } | null;
  id: string;
  severity: "ok" | "warn" | "err";
  title: string;
  detail: string | null;
  nodeId: string | null;
  age: string | null;
  createdAt: string;
}

// Thrown on a 401 so callers (and the global handler) can distinguish
// "logged out" from other failures.
export class UnauthorizedError extends Error {
  constructor() { super("unauthorized"); this.name = "UnauthorizedError"; }
}

// Global 401 hook — AuthProvider registers this so an expired session
// anywhere flips the app back to the login gate.
// So does an answer that this account may not do something: its role has just
// been changed, and the screen has to follow.
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) { onUnauthorized = fn; }

export async function getJSON<T>(url: string): Promise<T> {
  const r = await fetch(url, { credentials: "include" });
  if (r.status === 401) { onUnauthorized?.(); throw new UnauthorizedError(); }
  if (!r.ok) {
    if (r.status === 403) onUnauthorized?.();
    throw new Error(`${url} ${r.status}`);
  }
  return r.json();
}

export class WriteError extends Error {
  constructor(public status: number, message: string, public code = "") { super(message); }
}

export function writeKey(): string {
  // randomUUID requires a secure context, but private-network HTTP also needs retries.
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (v, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + v.toString(16).padStart(2, "0")).join("");
}
type Method = "POST" | "PATCH" | "DELETE";
type Guard = Pick<ApiNode, "uid" | "editVersion">;

export async function sendJSON<T>(method: Method, url: string, body?: unknown, guard?: Guard | string, key?: string): Promise<T> {
  const match = typeof guard === "string" ? guard : guard?.uid && guard.editVersion ? `${guard.uid}:${guard.editVersion}` : "";
  const r = await fetch(url, {
    method,
    signal: key ? AbortSignal.timeout(15000) : undefined,
    credentials: "include",
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(key ? { "Idempotency-Key": key } : {}),
      ...(match ? { "If-Match": `"${match}"` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { onUnauthorized?.(); throw new UnauthorizedError(); }
  if (!r.ok) {
    let detail = "";
    try { detail = (await r.json()).error ?? ""; } catch { /* swallow */ }
    if (r.status === 403 && detail === "role") onUnauthorized?.();
    throw new WriteError(r.status, `${method} ${url} ${r.status}${detail ? `: ${detail}` : ""}`, detail);
  }
  if (r.status === 204) return undefined as T;
  return r.json();
}

// Only routes with transactional receipts are safe to repeat after losing a reply.
async function nodeRequest<T>(method: Method, url: string, body?: unknown, guard?: Guard, key = writeKey()): Promise<T> {
  const send = () => sendJSON<T>(method, url, body, guard, key);
  try { return await send(); }
  catch (e) {
    if (e instanceof UnauthorizedError || (e instanceof WriteError && ![500, 502, 503, 504].includes(e.status))) throw e;
    await new Promise(resolve => setTimeout(resolve, 300));
    return send();
  }
}

export interface CollectorInfo {
  timeoutMs?: number;
  freshnessMultiplier?: number;
  enabled: boolean;
  intervalMs: number;
  postgresTargets?: { nodeId: string; host: string; port: number; database: string }[];
}

export const fetchInventory = () =>
  getJSON<{ nodes: ApiNode[]; archivedNodes?: ArchivedNode[]; edges: ApiEdge[]; collector?: CollectorInfo }>("/api/inventory");

type Identity = Pick<ApiNode, "id" | "uid" | "name">;
export type ArchivedNode = Identity & { archivedAt: string };
// The metadata list and the document body are edited in different places.
export type ArchiveReference = { id: string; title: string; listed: boolean; mentioned: boolean };
export type ArchiveEntry = ArchivedNode & { references: ArchiveReference[]; managed: boolean };
export interface ArchivePlan {
  affectedKeys?: number;
  token: string;
  targets: Identity[];
  children: (Identity & { destination: Identity | null })[];
  links: Pick<ApiEdge, "id" | "sourceId" | "targetId" | "type">[];
  books: { id: string; title: string; nodeIds: string[] }[];
}
export const previewArchive = (ids: string[]) =>
  sendJSON<ArchivePlan>("POST", "/api/nodes/archive/preview", { ids });
export const applyArchive = (plan: ArchivePlan, children: "parent" | "root", detach: boolean) =>
  nodeRequest("POST", "/api/nodes/archive/apply", {
    ids: plan.targets.map(n => n.id), token: plan.token, children, detach,
  });
export const fetchArchives = () => getJSON<ArchiveEntry[]>("/api/nodes/archive/list");
export const changeArchive = (action: "restore" | "purge", { id, uid, archivedAt }: Omit<ArchivedNode, "name">, key?: string) =>
  nodeRequest<{ ok: true; editVersion?: string }>("POST", "/api/nodes/archive/" + action, { id, uid, archivedAt }, undefined, key);
// Session-only review, never retry a confirmation or preparation implicitly.
export async function runbookVersion<T>(id: string, path = "", data?: unknown): Promise<T> {
  const post = data !== undefined;
  const response = await fetch("/api/runbooks/" + encodeURIComponent(id) + "/versions" + path, {
    method: post ? "POST" : "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { "X-Dorack-UI": "runbooks", ...(post ? { "Content-Type": "application/json" } : {}) },
    body: post ? JSON.stringify(data) : undefined,
  });
  if (response.status === 401) { onUnauthorized?.(); throw new UnauthorizedError(); }
  const result = await response.json();
  if (!response.ok) throw new WriteError(response.status, result.error);
  return result;
}

export const fetchRunbooks = () => getJSON<ApiRunbook[]>("/api/runbooks");

export interface RunbookCreatePayload {
  title: string;
  category?: ApiRunbook["category"];
  status?: ApiRunbook["status"];
  summary?: string;
  markdown?: string;
  nodeRefs?: string[];
  meta?: Partial<RunbookMeta>;
}
export type RunbookUpdatePayload = Partial<RunbookCreatePayload>;

export const createRunbook = (payload: RunbookCreatePayload) =>
  sendJSON<ApiRunbook>("POST", "/api/runbooks", payload);
// Fails with 412 if the runbook is no longer the revision the caller has seen.
export const updateRunbook = (row: Pick<ApiRunbook, "id" | "revision">, patch: RunbookUpdatePayload) =>
  sendJSON<ApiRunbook>("PATCH", `/api/runbooks/${encodeURIComponent(row.id)}`, patch, row.revision);
export const deleteRunbook = (id: string) =>
  sendJSON<void>("DELETE", `/api/runbooks/${encodeURIComponent(id)}`);

export interface ApiRunbookTemplate {
  id: string;
  name: string;
  description: string;
  category: ApiRunbook["category"];
  summary: string;
  markdown: string;
}
// ── agents that report from a host ──────────────────────────────────
export type { ContainerView };
export interface AgentView {
  id: string;
  nodeUid: string;
  state: AgentState;
  status: "ok" | "warn" | "err" | "unknown";
  version?: string;
  host?: { name?: string; os?: string };
  docker?: Pick<DockerFacts, "state" | "engine" | "total">;
  /** Neither is there for an agent before 0.4.0. */
  processes?: "on" | "hidden" | "off";
  update?: UpdateFacts;
  lastUpdate?: { fromVersion: string; version: string; state: "done" | "failed"; reason: string | null; askedBy: string; at: string };
  connectedAt: string;
  lastSeenAt: string | null;
}
export interface UpdateBatch {
  version: string; askedBy: string; askedAt: string; running: boolean;
  hosts: { agentId: string; nodeId: string; nodeName: string; fromVersion: string; state: UpdateState; reason: string | null }[];
}
export interface NodeAgent {
  agent: (AgentView & { observed?: Record<string, unknown>; containers?: ContainerView[] }) | null;
  enrollment: { expiresAt: string } | null;
}
/** Percent, over time. `max` is the highest reading of each step, `total` is in GiB. */
export interface UsageSeries {
  key: "cpu" | "mem" | "disk" | "gpu" | "vram"; gpu: number;
  /** Which disk it is. The one of the system has no path if it is the only one known. */
  path?: string; label?: string; system?: boolean; goneSince?: number;
  mean: (number | null)[]; max?: (number | null)[]; total?: (number | null)[];
}
export interface UsageHistory {
  range: Range; from: number; to: number; since: number | null; every: number; apart: number;
  at: number[]; series: UsageSeries[]; marks: { kind: Exclude<MarkKind, "run"> | "away"; cause?: MarkCause; from: number; to: number }[];
}
/** One server now. Shares are percentages, sizes GB, the network bytes a second. The disk is the fullest one, with a name unless it is that of the system. */
export interface LiveValues {
  at: number; cpu: number | null; mem: number | null; memTotal: number | null; disk: number | null; diskTotal: number | null; diskName?: string;
  netIn: number | null; netOut: number | null; gpus?: { busy: number | null; mem: number | null; memTotal: number | null }[];
}
export interface LiveNow { at: number; enabled: boolean; servers: Record<string, LiveValues | { silent: { since: number; cause: MarkCause | null } }> }
export const fetchNow = () => getJSON<LiveNow>("/api/monitoring/now");

/** cpu, mem, disk, netIn, netOut, gpu, vram, gpu2 …: a value for each minute, or none. */
export type Lines = Record<string, (number | null)[]>;
export interface HighValue { uid: string; what: "mem" | "disk"; value: number; since: number | null;
  /** Of a disk: when it is estimated to be full, how much is left in GB, and which one it is if not the one of the system. */
  fullAt?: number | null; left?: number | null; name?: string }
export const fetchHour = (lines: boolean) => getJSON<{ from: number; every: number; servers: Record<string, Lines>; high: HighValue[] }>("/api/monitoring/hour" + (lines ? "?lines=1" : ""));
/** With a state there are no values: closed to services, no permission, or no answer. */
export interface Disk {
  path: string; label?: string; system?: boolean; used: number | null; total: number | null; left: number | null;
  state?: "hidden" | "denied" | "silent"; fullAt?: number; goneSince?: number;
}
export interface ServerHour {
  disks: Disk[]; /** Too old to know more than the disk of the system. */ olderAgent: boolean;
  lines: Lines; processes: { name: string; service?: string; container?: boolean; count: number; cpu: number; memory: number }[] | null;
  /** Null where the agent is too old to say, or where there is none. */
  allowed: "on" | "hidden" | "off" | null;
}
export const fetchServerHour = (uid: string) => getJSON<ServerHour>("/api/monitoring/servers/" + uid);

export interface MonitoringEvent {
  id: string; uid: string; checkKey: string | null; kind: EventKind; from: number; to: number | null; facts: Omit<EventFacts, "machine" | "answers">; label: EventLabel | null;
  /** The first of what may have caused it. */
  cause: Pick<Cause, "key" | "sure" | "node"> | null;
}
export const fetchEvents = (limit: number) => getJSON<{ events: MonitoringEvent[] }>("/api/monitoring/events?limit=" + limit);

/** Looking back. `every` is in minutes, the values are percentages by the uid of the server. */
export interface HistoryMark { uid: string; kind: "silent" | "maintenance" | "boot" | "failed"; from: number; to: number | null; checkKey?: string }
export interface MonitoringHistory { from: number; to: number; every: number; servers: Record<string, (number | null)[]>; marks: HistoryMark[] }
const search = (from: number, to: number, conditions: Conditions = {}, more: Record<string, string | number> = {}) => {
  const params = new URLSearchParams(Object.entries({ from, to, ...more }).map(([key, value]) => [key, String(value)]));
  for (const [key, values] of Object.entries(conditions)) for (const value of values ?? []) params.append(key, value);
  return "?" + params;
};
export const fetchHistory = (from: number, to: number, every: number, metric: string) => getJSON<MonitoringHistory>("/api/monitoring/history" + search(from, to, {}, { every, metric }));
export const EXPORTS = ["usage", "disks", "events"] as const;
/** A file for a spreadsheet, with the times of the reader. */
export const exportUrl = (kind: typeof EXPORTS[number], from: number, to: number, conditions: Conditions, lang: string) => `/api/monitoring/export/${kind}.csv${search(from, to, conditions, { tz: Intl.DateTimeFormat().resolvedOptions().timeZone, lang })}`;
/** `beyond` is how many fit outside of that time, `first` when the first of all of them began. */
export interface FoundEvents { events: MonitoringEvent[]; count: number; beyond: number; first: number | null; servers: string[] }
export const findEvents = (from: number, to: number, conditions: Conditions, limit: number) => getJSON<FoundEvents>("/api/monitoring/events/find" + search(from, to, conditions, { limit }));
export const fetchChoices = (from: number, to: number, conditions: Conditions, typed: string, means: string[]) => getJSON<Choices>("/api/monitoring/events/choices" + search(from, to, conditions, { typed }) + means.map(one => "&typedMeans=" + one).join(""));
export const fetchEventDays = (from: number, to: number, conditions: Conditions, tz: string) => getJSON<{ days: string[]; oldest: number | null }>("/api/monitoring/events/days" + search(from, to, conditions, { tz }));
interface Alike { count: number; events: { id: string; from: number; to: number | null }[] }
export interface EventDetail extends MonitoringEvent {
  /** None at all for events from before causes were looked for. */
  causes: Cause[] | null; machine: EventFacts["machine"] | null; steps: Step[]; marks: HistoryMark[];
  /** The machine it ran on, if it is among the kept ones. */
  own: string | null; kept: Kept | null; before: Alike; after: Alike;
}
/** Null when it is no longer there. */
export const fetchEvent = (id: string) => getJSON<EventDetail>("/api/monitoring/events/" + encodeURIComponent(id)).catch((error: Error) => { if (/ 404$/.test(error.message)) return null; throw error; });
export const labelEvent = (id: string, label: EventLabel | null) => sendJSON<{ id: string; label: EventLabel | null }>("PATCH", "/api/monitoring/events/" + encodeURIComponent(id), { label });

/** What runs at set times and says how it went. */
export type { Schedule, JobView as Job, RunView as JobRun };
export interface JobList { enabled: boolean; limits: { node: number; all: number }; jobs: JobView[] }
export type JobInput = Pick<JobView, "name" | "schedule" | "zone" | "grace">;
export const JOB_FAULTS = ["name", "schedule", "zone", "grace", "often", "never", "node", "nodeLimit", "limit", "missing", "changed", "failed"] as const;
export type JobFault = typeof JOB_FAULTS[number];
const jobUrl = (id: string) => "/api/jobs/" + encodeURIComponent(id);
export const fetchJobs = () => getJSON<JobList>("/api/jobs");
export const fetchJobRuns = (id: string) => getJSON<{ runs: RunView[] }>(jobUrl(id) + "/runs");
/** What is wrong with these together, and the next times. */
export const checkJob = (input: Omit<JobInput, "name">) => sendJSON<{ error: JobFault | null; next: number[] }>("POST", "/api/jobs/check", input);
export const addJob = (input: JobInput & { nodeId: string }) => sendJSON<{ id: string; key: string }>("POST", "/api/jobs", input);
export const changeJob = (id: string, patch: Partial<JobInput> & { paused?: boolean; was?: JobInput }) => sendJSON<{ ok: true }>("PATCH", jobUrl(id), patch);
export const renewJobKey = (id: string) => sendJSON<{ key: string }>("POST", jobUrl(id) + "/key");
export const removeJob = (id: string) => sendJSON<{ ok: true }>("DELETE", jobUrl(id));

export interface MonitoringSettings {
  /** Zero is for good. */
  keepDays: number; choices: number[]; bytes: number; oldest: number | null;
  /** How many servers have sent values within the last hour. */
  servers: number;
  /** An older Dorack has none, such as right after somebody went back a version. */
  reports?: ReportSettings;
}
export const fetchMonitoringSettings = () => getJSON<MonitoringSettings>("/api/monitoring/settings");
export const saveKeepDays = (keepDays: number) => sendJSON<MonitoringSettings>("PATCH", "/api/monitoring/settings", { keepDays });
/** The zone is null until somebody asks for reports. It says where the days begin. */
export interface ReportSettings { on: boolean; hour: number; zone: string | null }
export const saveReportSettings = (reports: Partial<ReportSettings>) => sendJSON<MonitoringSettings>("PATCH", "/api/monitoring/settings", { reports });
export interface ReportList extends ReportSettings { enabled: boolean; making: boolean; reports: { id: string; kind: ReportKind; day: string; count: number }[] }
export interface SavedReport { id: string; kind: ReportKind; day: string; zone: string; madeAt: number; content: Report }
export const fetchReports = () => getJSON<ReportList>("/api/monitoring/reports");
/** Null when it is no longer there. */
export const fetchReport = (id: string) => getJSON<SavedReport>("/api/monitoring/reports/" + encodeURIComponent(id)).catch((error: Error) => { if (/ 404$/.test(error.message)) return null; throw error; });
/** To a mail connection that is there already. */
export const mailReport = (id: string, channel: string) => sendJSON<{ ok: true; refused?: string[] }>("POST", "/api/monitoring/reports/" + encodeURIComponent(id) + "/mail", { channel });
export const deleteReport = (id: string) => sendJSON<unknown>("DELETE", "/api/monitoring/reports/" + encodeURIComponent(id));

export const fetchUsage = (uid: string, range: Range) =>
  getJSON<UsageHistory>(`/api/usage/${uid}?${new URLSearchParams({ range, tz: Intl.DateTimeFormat().resolvedOptions().timeZone })}`);
export const fetchAgents = () => getJSON<(AgentView & { nodeId: string; nodeName: string })[]>("/api/agents");
export const fetchAgentUpdates = () => getJSON<UpdateBatch | null>("/api/agents/updates");
export const stopAgentUpdates = () => sendJSON<void>("POST", "/api/agents/updates/stop");
export class UpdateRefused extends Error {
  /** `left`: how many wrong codes more until this session ends. */
  constructor(readonly code: string, readonly left?: number) { super(code); }
}
async function askForUpdate(path: string, body: object) {
  const r = await fetch(path, { method: "POST", credentials: "include",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  if (r?.status === 401) { onUnauthorized?.(); throw new UnauthorizedError(); }
  if (r?.ok) return;
  const answer = await r?.json().catch(() => null);
  throw new UpdateRefused(answer?.error ?? "unreachable", answer?.left);
}
export const updateAgents = (agents: string[], version: string, code: string) => askForUpdate("/api/agents/updates", { agents, version, code });
export const fetchNodeAgent = (uid: string) => getJSON<NodeAgent>("/api/agents/node/" + uid);
export const createAgentCode = (uid: string) =>
  sendJSON<{ code: string; expiresAt: string }>("POST", `/api/agents/node/${uid}/enrollment`);
export const disconnectAgent = (id: string) => sendJSON<void>("DELETE", "/api/agents/" + id);

export const fetchRunbookTemplates = () => getJSON<ApiRunbookTemplate[]>("/api/runbooks/_templates");
export const fetchAlerts = () => getJSON<ApiAlert[]>("/api/alerts?view=bell");

// ── node mutations (Phase 3B) ────────────────────────────────────────

export interface NodeCreatePayload {
  id: string;
  type: string;
  name: string;
  parentId?: string | null;
  status?: ApiNode["status"];
  meta?: Record<string, unknown>;
  tags?: string[];
  position?: { x: number; y: number } | null;
}
export type NodeUpdatePayload = Partial<NodeCreatePayload>;

export const updateNode = (id: string, patch: NodeUpdatePayload, guard: Guard, key?: string) =>
  nodeRequest<ApiNode>("PATCH", `/api/nodes/${encodeURIComponent(id)}`, patch, guard, key);
export const updateBatch = (items: Array<Guard & { id: string; patch: NodeUpdatePayload }>, key?: string) =>
  nodeRequest<ApiNode[]>("POST", "/api/nodes/batch", { items }, undefined, key);

// Run a probe config once without saving — for the "test connection" button.
export interface PostgresInfo {
  pgVersion: string;
  pgCheckedAt: string;
  pgRecovery: boolean;
  dbSize: string;
  connections: number;
}

export interface ProbeTestResult {
  observed?: Partial<PostgresInfo> & { mcp?: McpReading };
  status: "ok" | "warn" | "err" | "unknown";
  latencyMs?: number;
  message?: string;
}
export const testProbe = (id: string, config: Record<string, unknown>) =>
  sendJSON<ProbeTestResult>("POST", `/api/nodes/${encodeURIComponent(id)}/probe/test`, config);

// ── edge mutations (Phase 3D) ────────────────────────────────────────

export type EdgeEndpoints = { sourceId: string; targetId: string; sourceUid: string; targetUid: string };
type End = Pick<ApiEdge, "type" | "meta">;
export type TopologyPlan =
  | { kind: "append"; id: string; parentId: string | null; parentUid: string | null;
      siblings: Array<{ uid: string; order: number | null }> }
  | (EdgeEndpoints & { kind: "edge";
      next?: EdgeEndpoints & { software: Record<string, string[] | null | false> };
      before: (End & Pick<ApiEdge, "id" | "createdAt">) | null; after: End | null;
      bindings: Record<string, string[]> });

export async function changeTopology(plan: TopologyPlan, node?: NodeCreatePayload, prior?: string, key = writeKey()) {
  await nodeRequest("POST", "/api/topology/changes", { plan, node, prior }, undefined, key);
  return key;
}

// ── auth ─────────────────────────────────────────────────────────────
// These handle their own 401s (login = bad creds, me = logged out) so
// they don't trip the global onUnauthorized handler / loop.

export interface FailedSecondStep { count: number; at: string }
export type Role = "viewer" | "editor" | "admin";
export interface MeResponse { user: { id: string; username: string; role: Role }; failed: FailedSecondStep | null }
// Sent once the server has asked for it. `mistakes` are the wrong codes typed
// on this screen, so that only other people's failures are reported later.
export interface SecondStep { code?: string; recovery?: string; mistakes: number }

export async function login(username: string, password: string, second?: SecondStep): Promise<void> {
  const r = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password, ...second }),
  });
  if (!r.ok) {
    const detail = await r.json().catch(() => ({}));
    throw Object.assign(new Error(detail.error ?? `login ${r.status}`), { status: r.status });
  }
}

export async function logout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const r = await fetch("/api/auth/password", {
    method: "PATCH",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  if (!r.ok) {
    const detail = await r.json().catch(() => ({}));
    const err = new Error(detail.error ?? `password ${r.status}`);
    (err as any).status = r.status;
    throw err;
  }
}

// Resolves to the current user, or null if not authenticated.
export async function fetchMe(): Promise<MeResponse | null> {
  const r = await fetch("/api/auth/me", { credentials: "include" });
  if (r.status === 401) return null;
  if (!r.ok) throw new Error(`me ${r.status}`);
  return r.json();
}

// ── Git ──────────────────────────────────────────────────────────────
export type GitFieldSource = "env" | "db" | null;
export interface GitFailure {
  ok: false;
  reason: string;            // the git library's own text
  code?: string;             // key under git.error in the translations
  branches?: string[];       // code "branch": what the remote does have
}
export interface GitStatus {
  configured: boolean;       // git mode + remote OK (client has cfg)
  enabled: boolean;          // explicit storage-mode toggle
  repo: boolean;
  empty?: boolean;           // no repo and no files yet: clone, not adopt
  branch?: string;
  dirty: number;
  dirtyFiles: string[];      // per-file paths (UI: per-runbook diff)
  ahead: number;
  behind: number;
  lastFetchAt?: string;
  remote?: string;
  error?: string;
  errorCode?: string;
}
export interface GitConfigView {
  enabled: boolean;
  remote: string;
  branch: string;
  username: string;
  authorName: string;
  authorEmail: string;
  tokenSet: boolean;
  source: {
    enabled: GitFieldSource;
    remote: GitFieldSource;
    branch: GitFieldSource;
    username: GitFieldSource;
    token: GitFieldSource;
    authorName: GitFieldSource;
    authorEmail: GitFieldSource;
  };
}
export type GitConfigPatch = Partial<{
  enabled: boolean;
  remote: string | null;
  branch: string | null;
  username: string | null;
  token: string | null;
  authorName: string | null;
  authorEmail: string | null;
}>;

export const fetchGitStatus = () => getJSON<GitStatus>("/api/git/status");
export const fetchGitConfig = () => getJSON<GitConfigView>("/api/git/config");
export const updateGitConfig = (patch: GitConfigPatch) =>
  sendJSON<{ ok: true; check?: { ok: true } | GitFailure }>("PATCH", "/api/git/config", patch);
// A runbook that both sides changed in the same place (code "overlap"). Text is
// null on the side that deleted it, and missing for files that are not text.
export interface GitOverlap { path: string; here?: string | null; remote?: string | null }
export type GitKeep = { at: string; files: Record<string, "here" | "remote"> };
export type GitPullResult =
  | { ok: true; merged?: boolean; combined?: string[] }
  | (GitFailure & { overlaps?: GitOverlap[]; at?: string });
export const gitPull = (keep?: GitKeep) => sendJSON<GitPullResult>("POST", "/api/git/pull", keep);
export const gitClone = () => sendJSON<{ ok: true } | GitFailure>("POST", "/api/git/clone");
export const gitPush = () => sendJSON<{ ok: true } | GitFailure>("POST", "/api/git/push");
// Turn an existing runbook directory into a repo on the configured remote.
// `conflicts` lists filenames present on both sides — the one failure the
// user can act on directly.
export const gitAdopt = () =>
  sendJSON<
    | { ok: true; merged: boolean; filesCommitted: number }
    | (GitFailure & { conflicts?: string[] })
  >("POST", "/api/git/adopt");
export const gitCommitPush = (message: string) =>
  sendJSON<
    | { ok: true; oid: string; filesCommitted: number }
    | GitFailure
  >("POST", "/api/git/commit-push", { message });
export const fetchRunbookGitDiff = (id: string) =>
  getJSON<{ head: string | null; working: string | null }>(`/api/git/diff/${encodeURIComponent(id)}`);
export const fetchGitBranches = () =>
  getJSON<{ current: string; branches: string[] }>("/api/git/branches");
export const gitCreateBranch = (name: string) =>
  sendJSON<{ ok: true } | GitFailure>("POST", "/api/git/branches", { name });
export const gitCheckoutBranch = (name: string) =>
  sendJSON<{ ok: true } | GitFailure>("POST", "/api/git/checkout", { name });

// ── Outside alerts ───────────────────────────────────────────────────
export type Messenger = "discord" | "telegram" | "slack" | "teams" | "ntfy" | "mail" | "webhook";
/** An app that somebody has registered in Microsoft Entra, and the last day of its secret. */
export type MicrosoftApp = { tenant: string; client: string; expires: string };
/** The account that sends all mail. Without a user, its server asks for no sign-in. */
export type MailAccount = { address: string } & (MailServer & { user: string | null } | MicrosoftApp);
export type TelegramChat = { id: number; title: string; type: "private" | "group" | "channel" };
/** Where to send. A part that is left out stays as it is saved, and null removes it. */
export type ChannelTarget = { address?: string; token?: string | null; chat?: TelegramChat; server?: string; topic?: string; header?: { name: string; value?: string } | null;
  to?: string[]; zone?: string; account?: { address: string } & (MailServer & { user?: string; password?: string | null } | MicrosoftApp & { clientSecret?: string }) };
/** Outages, jobs, disks that are nearly full, the reports of the weeks and those of the months. Only a mail can have reports. */
export type Gets = "alerts" | "jobs" | "disk" | "week" | "month";
type ChannelSettings = { kind: Messenger; name: string; tags: string[] | null; lang: Lang; gets?: Gets[] };
export type ChannelInput = ChannelSettings & ChannelTarget;
/** Its kind may be one that only a newer version knows. */
export type ChannelView = Omit<ChannelSettings, "kind"> & { id: string; kind: string; lastSentAt: string | null; chat?: TelegramChat | null;
  ntfy?: { server: string; topic: string; signedIn: boolean } | null; webhook?: { host: string; header: string | null } | null;
  mail?: { to: string[]; zone: string } | null;
  failing: { error: string; since: string; stopped: boolean } | null };
export type Notifications = { channels: ChannelView[]; baseUrl: string | null; mail: MailAccount | null; reports: { on: boolean; hour: number }; available: boolean;
  /** The service outside that notices when Dorack stops. Its address is never shown again. */
  pulse: { host: string | null; sentAt: string | null; failing: { since: string; error: string } | null } | null;
  /** `own` is null for an image without a version, and then nothing is newer. */
  version: { on: boolean; own: string | null; installation: Installation; newer: NewerVersion | null;
    /** On Kubernetes: what this was built from, where the cluster is deployed from, and whether an update backs up. */
    commit: string | null; overlay: Overlay | null; backup: UpdateBackup } };
export type NewerVersion = AppRelease;
export const notificationsKey = ["notifications"] as const;
export const fetchNotifications = () => getJSON<Notifications>("/api/notifications");
export const saveChannel = (input: ChannelInput, id?: string) =>
  sendJSON<ChannelView>(id ? "PATCH" : "POST", "/api/notifications" + (id ? "/" + id : ""), input);
export const deleteChannel = (id: string) => sendJSON<{ ok: true }>("DELETE", "/api/notifications/" + id);
export const testChannel = (input: Pick<ChannelInput, "kind" | "lang"> & ChannelTarget & { id?: string; name?: string }) =>
  sendJSON<{ ok: true; status?: number; refused?: string[] }>("POST", "/api/notifications/test", input);
/** A token that was just typed, or the one of a saved channel. */
export type BotSource = { token: string } | { id: string };
export const readTelegramBot = (from: BotSource) => sendJSON<{ username: string }>("POST", "/api/notifications/telegram/bot", from);
/** By the code in a link that somebody opened, or by the ID or public name of a chat. */
export const findTelegramChat = (ask: BotSource & ({ code: string } | { chat: string })) =>
  sendJSON<{ chat: TelegramChat | null }>("POST", "/api/notifications/telegram/chat", ask);
export const saveBaseUrl = (baseUrl: string | null) =>
  sendJSON<{ baseUrl: string | null }>("PATCH", "/api/notifications/settings", { baseUrl });
export const saveVersionCheck = (versionCheck: boolean) => sendJSON<object>("PATCH", "/api/notifications/settings", { versionCheck });
/** Asks GitHub right now. Null when this is the newest one. */
export const lookForVersion = () => sendJSON<{ newer: NewerVersion | null }>("POST", "/api/notifications/version", {});
/** Dorack itself, updated by the agent on its host. `ready`: there is one that may do it. The last one stays, however it ended. */
export interface DorackUpdateView { own: string | null; ready: boolean; last: (Omit<DorackUpdate, "agentId"> & { step: number | null; waits: boolean }) | null }
export const fetchDorackUpdate = () => getJSON<DorackUpdateView>("/api/notifications/version/update");
export const updateDorack = (version: string, code: string) => askForUpdate("/api/notifications/version/update", { version, code });
export const connectOverlay = (overlay: Overlay) => sendJSON<{ overlay: Overlay }>("POST", "/api/notifications/version/overlay", overlay);
export const disconnectOverlay = () => sendJSON<object>("DELETE", "/api/notifications/version/overlay");
/** Sends one signal first, and saves the address only if that arrived. */
export const connectPulse = (address: string) => sendJSON<object>("POST", "/api/notifications/pulse", { address });
export const disconnectPulse = () => sendJSON<object>("DELETE", "/api/notifications/pulse");

// ── Runbook attachments ──────────────────────────────────────────────
export interface AttachmentUploaded {
  filename: string;
  url: string;
  size: number;
  contentType: string;
}
export async function uploadRunbookAttachment(runbookId: string, file: File): Promise<AttachmentUploaded> {
  const fd = new FormData();
  fd.append("file", file, file.name || "file");
  const r = await fetch(`/api/runbooks/${encodeURIComponent(runbookId)}/attachments`, {
    method: "POST",
    credentials: "include",
    body: fd,
  });
  if (r.status === 401) { onUnauthorized?.(); throw new UnauthorizedError(); }
  if (!r.ok) {
    let detail = "";
    try { detail = (await r.json()).error ?? ""; } catch { /* swallow */ }
    throw new Error(`upload ${r.status}${detail ? `: ${detail}` : ""}`);
  }
  return r.json();
}
