// Tables grouped into Postgres schemas so SQL queries (and tooling) show
// the category up-front:
//   - inventory.nodes / inventory.edges          : topology
//   - docs.runbooks                               : documentation
//   - monitoring.alerts                           : events / alerts
//
// New domains add new schemas (audit, system, ...) — table list stays clean.
//
// Notes:
//   - meta jsonb: per-row free-form metadata (specs, IPs, versions, ...)
//   - position jsonb: x/y for React Flow drag-to-position (Phase 3)
//   - parent_id: hierarchy for drill-down (also represented in edges as
//     type='contains' once it matters)

import { sql } from "drizzle-orm";
import {
  uniqueIndex,
  pgSchema,
  index,
  text,
  jsonb,
  timestamp,
  uuid,
  varchar,
  integer,
  bigint,
  boolean,
  date,
  primaryKey,
  real,
  smallint,
} from "drizzle-orm/pg-core";
import type { AppRelease, DorackUpdate, UpdateState } from "../agents/release.js";
import type { RunState, Schedule } from "../jobs/types.js";
import type { Lang } from "../lib/languages.js";
import type { DiskSaid } from "../notify/disk-plan.js";
import type { Closed, Opened } from "../notify/message.js";
import type { Overlay } from "../notify/overlay.js";
import type { Gets, Kind } from "../notify/send.js";
import type { Cause } from "../usage/causes.js";
import type { EventFacts, EventKind, EventLabel, Kept } from "../usage/events.js";
import type { Report, ReportKind } from "../usage/report-rules.js";
import type { MarkCause, MarkKind } from "../usage/samples.js";

// ── schemas ──────────────────────────────────────────────────────────

export const inventory = pgSchema("inventory");
export const docs = pgSchema("docs");
export const monitoring = pgSchema("monitoring");
export const auth = pgSchema("auth");

// ── enums (live in their owning schema) ──────────────────────────────

export const statusEnum = inventory.enum("status", [
  "ok",
  "warn",
  "err",
  "unknown",
]);

export const runbookCategoryEnum = docs.enum("runbook_category", [
  "task",
  "sop",
  "incident",
  "postmortem",
  "design_doc",
]);
export const runbookStatusEnum = docs.enum("runbook_status", [
  "planned",
  "in_progress",
  "completed",
  "rolled_back",
]);

export const alertSeverityEnum = monitoring.enum("alert_severity", [
  "ok",
  "warn",
  "err",
]);

// Duplicate node writes share a receipt. Never persist the request or node metadata.
export const nodeWrites = inventory.table("node_writes", {
  key: uuid("key").primaryKey(),
  fingerprint: text("fingerprint").notNull(),
  result: text("result").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("node_writes_created_at_idx").on(table.createdAt)]);

// ── inventory.nodes ──────────────────────────────────────────────────

export const nodes = inventory.table("nodes", {
  id: varchar("id", { length: 128 }).primaryKey(),
  // The human-readable id can change. Future grants and approvals bind to uid.
  uid: uuid("uid").notNull().defaultRandom().unique(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  // node kind — router/host/vm/container/k8s_cluster/k8s_namespace/k8s_service/k8s_pvc/...
  type: varchar("type", { length: 64 }).notNull(),
  parentId: varchar("parent_id", { length: 128 }),
  name: varchar("name", { length: 256 }).notNull(),
  status: statusEnum("status").notNull().default("unknown"),
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  // Free-form labels for grouping/filtering. Hybrid format: a bare string
  // ("wireguard") is a label; a string with a colon ("env:prod") is parsed
  // as key:value at filter/search time. Stored as-is — no parsing on write.
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  position: jsonb("position").$type<{ x: number; y: number } | null>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ── inventory.edges ──────────────────────────────────────────────────

export const edges = inventory.table("edges", {
  id: uuid("id").primaryKey().defaultRandom(),
  sourceId: varchar("source_id", { length: 128 }).notNull(),
  targetId: varchar("target_id", { length: 128 }).notNull(),
  // 'contains' (parent→child), 'depends', 'routes', 'mounts', ...
  type: varchar("type", { length: 64 }).notNull().default("contains"),
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ── docs.runbooks ────────────────────────────────────────────────────

// Canonical RunbookMeta type lives in api/src/runbooks/loader.ts (where the
// loader/writer normalize it). The DB column just stores the blob as jsonb;
// `as unknown as` keeps drizzle happy without dragging that import in here.
export const runbooks = docs.table("runbooks", {
  id: varchar("id", { length: 256 }).primaryKey(),
  title: varchar("title", { length: 512 }).notNull(),
  category: runbookCategoryEnum("category").notNull().default("task"),
  status: runbookStatusEnum("status").notNull().default("planned"),
  // Shown in list view so the user picks the right runbook without opening it.
  summary: text("summary").notNull().default(""),
  markdown: text("markdown").notNull().default(""),
  // ["nodeId1", "nodeId2"] — inline references for click-to-jump
  nodeRefs: jsonb("node_refs").$type<string[]>().notNull().default([]),
  // Catch-all for everything else in frontmatter (see RunbookMeta in
  // runbooks/loader.ts). Loose Record so the index-signature shape passes
  // through; the loader normalizes typed fields on read.
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({
    tags: [], runbookRefs: [], severity: "", author: "", template: null, schema: 1,
  }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  // A database trigger (0016) renews it when the content changes. Editors send
  // it back in If-Match, so a save cannot undo an edit they have not seen.
  revision: uuid("draft_revision").notNull().defaultRandom(),
});

// ── monitoring.outages ───────────────────────────────────────────────
// Failures with one cause, once people are told about them (notify/plan.ts).
// The cause is a check of a node, not a row of `alerts`: it may fail again
// before the outage is over, and nothing watches Docker itself.

export const outages = monitoring.table("outages", {
  id: uuid("id").primaryKey().defaultRandom(),
  nodeUid: uuid("node_uid").notNull(),
  checkKey: text("check_key").notNull(),
  // What was known when it began and when it ended. Names may change later.
  opened: jsonb("opened").$type<Opened>().notNull(),
  closed: jsonb("closed").$type<Closed>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  recoveredAt: timestamp("recovered_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
}, table => [uniqueIndex("outages_one_open_cause").on(table.nodeUid, table.checkKey).where(sql`${table.closedAt} IS NULL`)]);

// ── monitoring.channels ──────────────────────────────────────────────
// Where outages are sent. The address is a secret and is encrypted.

export const channels = monitoring.table("channels", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").$type<Kind>().notNull(),
  name: text("name").notNull(),
  secret: text("secret").notNull(),
  // Null means every node.
  tags: jsonb("tags").$type<string[]>(),
  // Null means outages alone. What else there is depends on the kind (notify/send.ts).
  gets: jsonb("gets").$type<Gets[]>(),
  lang: text("lang").$type<Lang>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
  failures: integer("failures").notNull().default(0),
  failingSince: timestamp("failing_since", { withTimezone: true }),
  error: text("error"),
  nextTryAt: timestamp("next_try_at", { withTimezone: true }),
});

// What a channel still has to hear, and what it has heard.
export const deliveries = monitoring.table("deliveries", {
  outageId: uuid("outage_id").notNull().references(() => outages.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
  openedSentAt: timestamp("opened_sent_at", { withTimezone: true }),
  closedSentAt: timestamp("closed_sent_at", { withTimezone: true }),
}, table => [primaryKey({ columns: [table.outageId, table.channelId] })]);

// One row. The address people open Dorack at, for the links in messages.
export const notifySettings = monitoring.table("notify_settings", {
  id: integer("id").primaryKey().default(1),
  baseUrl: text("base_url"),
  mail: text("mail"),
  // The service that notices when Dorack stops (notify/pulse.ts). A secret too.
  pulse: text("pulse"),
  pulseTriedAt: timestamp("pulse_tried_at", { withTimezone: true }),
  pulseSentAt: timestamp("pulse_sent_at", { withTimezone: true }),
  pulseFailingSince: timestamp("pulse_failing_since", { withTimezone: true }),
  pulseError: text("pulse_error"),
  versionCheck: boolean("version_check").notNull().default(false),
  versionCheckedAt: timestamp("version_checked_at", { withTimezone: true }),
  versionFound: jsonb("version_found").$type<AppRelease>(),
  // The last one that somebody began on the page (agents/dorack.ts).
  dorackUpdate: jsonb("dorack_update").$type<DorackUpdate>(),
  // Where a cluster is deployed from (notify/overlay.ts).
  overlay: jsonb("overlay").$type<Overlay>(),
});

// ── monitoring.disk_alerts ───────────────────────────────────────────
// Disks that are nearly full, and who has been told (notify/disks.ts).

export const diskAlerts = monitoring.table("disk_alerts", {
  id: uuid("id").primaryKey().defaultRandom(),
  nodeUid: uuid("node_uid").notNull().references(() => nodes.uid, { onDelete: "cascade" }),
  disk: text("disk").notNull(),
  said: jsonb("said").$type<DiskSaid>().notNull(),
  since: timestamp("since", { withTimezone: true }).notNull(),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  openedAt: timestamp("opened_at", { withTimezone: true }),
  easedAt: timestamp("eased_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
}, table => [uniqueIndex("disk_alerts_one_open").on(table.nodeUid, table.disk).where(sql`${table.closedAt} IS NULL`)]);

export const diskDeliveries = monitoring.table("disk_deliveries", {
  alertId: uuid("alert_id").notNull().references(() => diskAlerts.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
  message: uuid("message"),
  openedSentAt: timestamp("opened_sent_at", { withTimezone: true }),
  closedSentAt: timestamp("closed_sent_at", { withTimezone: true }),
}, table => [primaryKey({ columns: [table.alertId, table.channelId] })]);

// ── monitoring.alerts ────────────────────────────────────────────────

export const alerts = monitoring.table("alerts", {
  id: uuid("id").primaryKey().defaultRandom(),
  severity: alertSeverityEnum("severity").notNull(),
  title: varchar("title", { length: 512 }).notNull(),
  detail: text("detail"),
  nodeId: varchar("node_id", { length: 128 }),
  age: varchar("age", { length: 32 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  // Null on legacy alerts. UID survives renames and separates reused IDs.
  nodeUid: uuid("node_uid"),
  checkKey: text("check_key"),
  incidentId: uuid("incident_id"),
  eventKind: text("event_kind").$type<"opened" | "recovered" | "ended">(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  outageId: uuid("outage_id").references(() => outages.id, { onDelete: "set null" }),
}, table => [
  index("alerts_outage_idx").on(table.outageId),
  uniqueIndex("alerts_one_open_check").on(table.nodeUid, table.checkKey)
    .where(sql`${table.eventKind} = 'opened' AND ${table.closedAt} IS NULL`),
  index("alerts_created_idx").on(table.createdAt),
]);

// ── monitoring.agents ────────────────────────────────────────────────
// Only the public half of a key made on the host. Reports live in memory
// (agents/store.ts) and are copied here when they change or once a minute.

export const agents = monitoring.table("agents", {
  id: uuid("id").primaryKey().defaultRandom(),
  nodeUid: uuid("node_uid").notNull().references(() => nodes.uid, { onDelete: "cascade" }),
  publicKey: text("public_key").notNull().unique(),
  report: jsonb("report").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, table => [uniqueIndex("agents_one_per_node").on(table.nodeUid).where(sql`${table.revokedAt} IS NULL`)]);

export const agentEnrollments = monitoring.table("agent_enrollments", {
  nodeUid: uuid("node_uid").primaryKey().references(() => nodes.uid, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
  usedAt: timestamp("used_at", { withTimezone: true }),
  // Set when an AI got the code (ai-nodes/changes.ts). It ends with that connection.
  changeId: uuid("change_id"),
});

// ── monitoring.usage ─────────────────────────────────────────────────
// What the gauges showed (usage/runtime.ts). `step` is how many minutes a row
// stands for; `gpu` is 0 for the machine itself. Percent, and totals in GiB.

export const usage = monitoring.table("usage", {
  step: smallint("step").notNull(),
  nodeUid: uuid("node_uid").notNull().references(() => nodes.uid, { onDelete: "cascade" }),
  at: timestamp("at", { withTimezone: true }).notNull(),
  gpu: smallint("gpu").notNull(),
  busy: real("busy"),
  busyMax: real("busy_max"),
  memory: real("memory"),
  memoryMax: real("memory_max"),
  memoryTotal: real("memory_total"),
  disk: real("disk"),
  diskTotal: real("disk_total"),
  // Bytes per second, and a count.
  netIn: real("net_in"),
  netInMax: real("net_in_max"),
  netOut: real("net_out"),
  netOutMax: real("net_out_max"),
  diskRead: real("disk_read"),
  diskReadMax: real("disk_read_max"),
  diskWrite: real("disk_write"),
  diskWriteMax: real("disk_write_max"),
  oom: integer("oom"),
}, table => [primaryKey({ columns: [table.step, table.nodeUid, table.at, table.gpu] })]);

// The disks of a server. The one of the system has its values in `usage`, the
// others in `disk_usage` (usage/disk-history.ts).
export const disks = monitoring.table("disks", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  nodeUid: uuid("node_uid").notNull().references(() => nodes.uid, { onDelete: "cascade" }),
  path: text("path").notNull(),
  label: text("label"),
  system: boolean("system").notNull(),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
}, table => [uniqueIndex("disks_node_uid_path_key").on(table.nodeUid, table.path)]);

export const diskUsage = monitoring.table("disk_usage", {
  diskId: integer("disk_id").notNull().references(() => disks.id, { onDelete: "cascade" }),
  step: smallint("step").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull(),
  used: real("used").notNull(),
  total: real("total"),
}, table => [primaryKey({ columns: [table.diskId, table.step, table.at] })]);

// What happened meanwhile. A run belongs to Dorack itself and has no node.
export const marks = monitoring.table("marks", {
  id: uuid("id").primaryKey().defaultRandom(),
  nodeUid: uuid("node_uid").references(() => nodes.uid, { onDelete: "cascade" }),
  kind: text("kind").$type<MarkKind>().notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  cause: text("cause").$type<MarkCause>(),
}, table => [
  index("marks_node_idx").on(table.nodeUid, table.startedAt),
  uniqueIndex("marks_one_open").on(table.nodeUid, table.kind).where(sql`${table.endedAt} IS NULL`),
]);

export const processes = monitoring.table("processes", {
  nodeUid: uuid("node_uid").notNull().references(() => nodes.uid, { onDelete: "cascade" }),
  at: timestamp("at", { withTimezone: true }).notNull(),
  list: jsonb("list").notNull(),
}, table => [primaryKey({ columns: [table.nodeUid, table.at] }), index("processes_at_idx").on(table.at)]);

// One thing that happened, from a mark, an outage or both (usage/events.ts).
export const events = monitoring.table("events", {
  id: uuid("id").primaryKey().defaultRandom(),
  nodeUid: uuid("node_uid").notNull().references(() => nodes.uid, { onDelete: "cascade" }),
  checkKey: text("check_key"),
  kind: text("kind").$type<EventKind>().notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  markId: uuid("mark_id").unique().references(() => marks.id, { onDelete: "set null" }),
  outageId: uuid("outage_id").unique().references(() => outages.id, { onDelete: "set null" }),
  also: uuid("also").array().notNull().default([]),
  facts: jsonb("facts").$type<EventFacts>().notNull(),
  kept: jsonb("kept").$type<Kept>(),
  keptUntil: timestamp("kept_until", { withTimezone: true }),
  // What may have caused it (usage/causes.ts), and when that was worked out.
  causes: jsonb("causes").$type<Cause[]>(),
  causesAt: timestamp("causes_at", { withTimezone: true }),
  // What a person says it was.
  label: text("label").$type<EventLabel>(),
  // The names in it, in small letters. A trigger (0025) fills this in.
  words: text("words").notNull().default(""),
}, table => [
  index("events_started_idx").on(table.startedAt.desc()),
  index("events_node_idx").on(table.nodeUid, table.startedAt.desc()),
]);

// One row. Zero days means for good. Reports wait until somebody's browser has
// said in which time zone a week begins.
export const monitoringSettings = monitoring.table("settings", {
  id: integer("id").primaryKey().default(1),
  keepDays: integer("keep_days").notNull().default(365),
  reports: boolean("reports").notNull().default(true),
  reportHour: smallint("report_hour").notNull().default(8),
  reportZone: text("report_zone"),
  // Since when Dorack has been there to hear a signal of a job, and when it last was (jobs/listening.ts).
  listeningSince: timestamp("listening_since", { withTimezone: true }),
  listeningSeen: timestamp("listening_seen", { withTimezone: true }),
});

// ── monitoring.jobs ──────────────────────────────────────────────────
// What has to end by itself at certain times, and tells Dorack so (jobs/).

export const jobs = monitoring.table("jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  nodeUid: uuid("node_uid").notNull().references(() => nodes.uid, { onDelete: "cascade" }),
  name: text("name").notNull(),
  schedule: jsonb("schedule").$type<Schedule>().notNull(),
  zone: text("zone").notNull(),
  // Minutes.
  grace: integer("grace").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
  pausedAt: timestamp("paused_at", { withTimezone: true }),
  firstAt: timestamp("first_at", { withTimezone: true }),
  nextAt: timestamp("next_at", { withTimezone: true }),
}, table => [index("jobs_node_idx").on(table.nodeUid)]);

export const jobRuns = monitoring.table("job_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  position: bigint("position", { mode: "number" }).generatedAlwaysAsIdentity(),
  jobId: uuid("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
  dueAt: timestamp("due_at", { withTimezone: true }),
  deadlineAt: timestamp("deadline_at", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  state: text("state").$type<RunState>().notNull(),
  code: bigint("code", { mode: "number" }),
  trouble: text("trouble").$type<"held" | "open" | "closed">(),
  since: timestamp("since", { withTimezone: true }),
  openedAt: timestamp("opened_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  eventId: uuid("event_id").references(() => events.id, { onDelete: "set null" }),
}, table => [
  index("job_runs_job_idx").on(table.jobId, table.position.desc()),
  uniqueIndex("job_runs_one_trouble").on(table.jobId).where(sql`${table.trouble} IN ('held', 'open')`),
]);

export const jobDeliveries = monitoring.table("job_deliveries", {
  runId: uuid("run_id").notNull().references(() => jobRuns.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
  openedSentAt: timestamp("opened_sent_at", { withTimezone: true }),
  closedSentAt: timestamp("closed_sent_at", { withTimezone: true }),
}, table => [primaryKey({ columns: [table.runId, table.channelId] })]);

// What a week or a month looked like (usage/reports.ts). They stay when the
// records they were made from are gone. One that somebody deleted keeps its
// row without content, so that it is not made again.
export const reports = monitoring.table("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").$type<ReportKind>().notNull(),
  // The first day, as people there call it.
  day: date("day", { mode: "string" }).notNull(),
  zone: text("zone").notNull(),
  content: jsonb("content").$type<Report>(),
  madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex("reports_kind_day_key").on(table.kind, table.day)]);

// Which reports still have to go out by mail, and which have.
export const reportDeliveries = monitoring.table("report_deliveries", {
  reportId: uuid("report_id").notNull().references(() => reports.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
  madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
}, table => [primaryKey({ columns: [table.reportId, table.channelId] })]);

// Hosts that were chosen together share a batch (agents/updates.ts).
export const agentUpdates = monitoring.table("agent_updates", {
  id: uuid("id").primaryKey().defaultRandom(),
  batch: uuid("batch").notNull(),
  place: smallint("place").notNull(),
  agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
  nodeUid: uuid("node_uid").notNull().references(() => nodes.uid, { onDelete: "cascade" }),
  fromVersion: text("from_version").notNull(),
  version: text("version").notNull(),
  state: text("state").$type<UpdateState>().notNull().default("queued"),
  reason: text("reason"),
  askedBy: text("asked_by").notNull(),
  askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  triedAt: timestamp("tried_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
}, table => [
  index("agent_updates_batch_idx").on(table.askedAt, table.batch),
  index("agent_updates_agent_idx").on(table.agentId, table.endedAt),
  uniqueIndex("agent_updates_one_sent").on(table.state).where(sql`${table.state} = 'sent'`),
]);

// ── auth.users / auth.sessions ───────────────────────────────────────
// Built-in login. What a role may do is in lib/access.ts. sessions holds
// opaque session tokens so logout / "kill all sessions" works server-side.

export const users = auth.table("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  username: varchar("username", { length: 128 }).notNull().unique(),
  // scrypt-encoded string: "scrypt$N$r$p$saltB64$hashB64". Only an admin has one
  // here, everybody else has "!" and theirs in memberHash (lib/accounts.ts).
  passwordHash: text("password_hash").notNull(),
  memberHash: text("member_hash"),
  role: text("role").$type<"admin" | "editor" | "viewer">().notNull(),
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  seenAt: timestamp("seen_at", { withTimezone: true }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const invites = auth.table("invites", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const activity = auth.table("activity", {
  position: bigint("position", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  at: timestamp("at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  userId: uuid("user_id").notNull(),
  who: text("who").notNull(),
  via: text("via"),
  action: text("action").notNull(),
  target: text("target"),
  detail: jsonb("detail").$type<ActivityDetail>(),
}, table => [index("activity_at_idx").on(table.at), index("activity_user_idx").on(table.userId, table.position)]);
/** Words of the screen (fields, role), a number of things, or a name of its own. */
export type ActivityDetail = { fields?: string[]; role?: string; count?: number; text?: string };

export const sessions = auth.table("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  // sha256(cookieToken + AUTH_SECRET) — the raw token is never stored,
  // so a DB leak doesn't hand over live session tokens.
  tokenHash: text("token_hash").notNull().unique(),
  device: text("device"),
  seenAt: timestamp("seen_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, table => [index("sessions_user_idx").on(table.userId)]);

// No row means two-factor authentication is off.
export const twoFactor = auth.table("two_factor", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  secret: text("secret").notNull(),
  recovery: text("recovery").array().notNull(),
  lastStep: bigint("last_step", { mode: "number" }).notNull(),
  enabledAt: timestamp("enabled_at", { withTimezone: true }).notNull().defaultNow(),
  failures: integer("failures").notNull().default(0),
  failedAt: timestamp("failed_at", { withTimezone: true }),
});

// Retain the historical table mapping so schema tools won't propose
// dropping existing installations' data. No management route reads it.
export const retiredApiTokens = auth.table("api_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 128 }).notNull(),
  keyHash: text("token_hash").notNull().unique(),
  scope: varchar("scope", { length: 16 }).notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at"),
});

// A pending confirmation becomes an issued key in one conditional UPDATE.
// UIDs survive deletion as a snapshot. Never cascade to a smaller grant.
export const summaryKeys = auth.table("summary_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  issuerId: uuid("issuer_id").notNull(),
  name: varchar("name", { length: 128 }).notNull(),
  scope: text("scope").notNull(),
  policyVersion: integer("policy_version").notNull(),
  nodeUids: uuid("node_uids").array().notNull(),
  previewHash: text("preview_hash"),
  externalAllowedAt: timestamp("external_allowed_at", { withTimezone: true }),
  attemptTimes: bigint("attempt_times", { mode: "number" }).array().notNull().default([]),
  previewUntil: timestamp("preview_until", { withTimezone: true }).notNull(),
  keyHash: text("key_hash").unique(),
  issuedAt: timestamp("issued_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});

// Single-row stop shared by every summary reader.
export const summaryControl = auth.table("summary_control", {
  stopGeneration: integer("stop_generation").notNull().default(0),
  id: integer("id").primaryKey(),
  revision: integer("revision").notNull().default(0),
  paused: boolean("paused").notNull().default(false),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  stoppedBy: uuid("stopped_by"),
  resumedAt: timestamp("resumed_at", { withTimezone: true }),
  resumedBy: uuid("resumed_by"),
});

// MCP registrations have a separate credential namespace and recovery state.
export const mcpConnections = auth.table("mcp_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  issuerId: uuid("issuer_id").notNull(),
  peerHash: text("peer_hash").notNull().unique(),
  scope: text("scope").notNull(),
  policyVersion: integer("policy_version").notNull(),
  nodeUids: uuid("node_uids").array().notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revision: integer("revision").notNull().default(1),
  approvedGeneration: integer("approved_generation"),
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  attemptTimes: bigint("attempt_times", { mode: "number" }).array().notNull().default([]),
}, t => [index("mcp_connections_targets").using("gin", t.nodeUids)]);

export const mcpSessions = auth.table("mcp_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  connectionId: uuid("connection_id").notNull().references(() => mcpConnections.id),
  revision: integer("revision").notNull(),
  generation: integer("generation").notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, t => [index("mcp_sessions_expiry").on(t.expiresAt)]);

export const mcpReads = auth.table("mcp_reads", {
  requestId: uuid("request_id").primaryKey().defaultRandom(),
  connectionId: uuid("connection_id"),
  revision: integer("revision"),
  policyVersion: integer("policy_version"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  reason: text("reason").notNull(),
  minute: timestamp("minute", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(1),
}, t => [index("mcp_reads_expiry").on(t.occurredAt)]);

export const mcpActions = auth.table("mcp_actions", {
  id: uuid("id").primaryKey().defaultRandom(),
  connectionId: uuid("connection_id").notNull(),
  actorId: uuid("actor_id").notNull(),
  revision: integer("revision").notNull(),
  action: text("action").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
});

// One row per successful external read. Rejections share a minute bucket.
export const summaryReads = auth.table("summary_reads", {
  operation: text("operation").notNull().default("read"),
  requestId: uuid("request_id").primaryKey().defaultRandom(),
  keyId: uuid("key_id"),
  policyVersion: integer("policy_version"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  reason: text("reason").notNull(),
  minute: timestamp("minute", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(1),
}, t => [
  index("summary_reads_by_key").on(t.keyId, t.occurredAt.desc()),
  index("summary_reads_expiry").on(t.occurredAt),
  // Partial unique index with NULLS NOT DISTINCT lives in migration 0011.
]);

// ── docs.git_config ─────────────────────────────────────────────────
// Single-row table holding the operator's Git settings (remote URL,
// branch, PAT, commit author). "Single row" is enforced by a CHECK on
// id=1 in the migration; an upsert on id=1 always writes the existing
// row. Env vars (DORACK_GIT_*) take precedence — see git/config.ts.
//
// Token is stored plaintext here: v1 assumes a single-tenant Dorack
// instance and a self-hosted Postgres the operator already trusts. A
// later round can swap to an env-injected encryption key.

export const gitConfig = docs.table("git_config", {
  id: integer("id").primaryKey().default(1),
  // `enabled` is the explicit storage-mode toggle (Local file ↔ Git
  // sync). false = ignore everything below, runbook files live in the
  // local volume only. Decoupled from "config is filled in" so the user
  // can keep the PAT around while temporarily switching back to local.
  enabled: boolean("enabled").notNull().default(false),
  remote: text("remote"),
  branch: text("branch"),
  username: text("username"),
  token: text("token"),
  authorName: text("author_name"),
  authorEmail: text("author_email"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
