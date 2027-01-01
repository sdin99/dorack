// Agents that report to this process, and what each last said.
//
// Reports arrive every few seconds. They stay in memory and reach the database
// when something changed or once a minute. In-process only, like lib/locks.ts:
// it assumes a single api replica.

import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from "node:crypto";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { agentEnrollments, agents, agentUpdates } from "../db/schema.js";
import {
  agentState, agentStatus, DEFAULT_LOST_AFTER_MS, DUPLICATE_FOR_MS, isAgentProbe, SAVE_EVERY_MS, takesTurns, type AgentState,
} from "./policy.js";
import { PROCESS_LIFETIME } from "../usage/samples.js";
import type { DorackResult, UpdateResult } from "./release.js";
import { readReport, type AgentReport, type HostMetrics, type ProcessFacts } from "./report.js";

type Row = typeof agents.$inferSelect;
export interface Live {
  id: string;
  nodeUid: string;
  key: KeyObject;
  // The only number the next report may carry. A copy of an old report is refused.
  number: string;
  connectedAt: Date;
  // Judged by a clock that does not jump; shown by the one people read.
  seenAt?: number;
  lastSeenAt: Date | null;
  report: Partial<AgentReport>;
  // The latest list has its own timestamp. Ordinary heartbeats cannot renew it.
  processes?: { at: number; list: NonNullable<ProcessFacts["top"]> };
  /** Readings that agents/monitor.ts has not passed on to the history yet. */
  unread: { at: number; metrics: HostMetrics; oom?: number; processes?: ProcessFacts }[];
  /** The version it is being asked to install, see agents/updates.ts. */
  asked?: { version: string; until: number; tried: boolean; result?: UpdateResult };
  /** The same for Dorack itself, see agents/dorack.ts. */
  askedDorack?: { version: string; tried: boolean; result?: DorackResult; /** It may have said how it ended before anybody listened. */ again?: true };
  instances: Map<string, number>;
  duplicateUntil: number;
  port?: { at: number; target: string; open: boolean };
  savedAt: number;
  changed: boolean;
}

const live = new Map<string, Live>();
const byNode = new Map<string, Live>();
export const clock = () => performance.now();
let listeningSince = clock();

// Whoever was silent while the app could not listen gets the full wait again.
export function restartWait() {
  listeningSince = clock();
}

const newNumber = () => randomBytes(16).toString("base64url");
const RAW_KEY = Buffer.from("302a300506032b6570032100", "hex"); // Ed25519 SubjectPublicKeyInfo header
export function readKey(value: unknown): KeyObject | null {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  try {
    return createPublicKey({ key: Buffer.concat([RAW_KEY, Buffer.from(value, "base64")]), format: "der", type: "spki" });
  } catch {
    return null;
  }
}

// The purpose is part of what is signed, so one message cannot pass as another.
export function signedBy(key: KeyObject, purpose: string, body: Buffer, signature: string | undefined) {
  if (!signature || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return false;
  return verify(null, Buffer.concat([Buffer.from(purpose + "\n"), body]), key, Buffer.from(signature, "base64"));
}

export function connect(row: Row, seen = false): Live | null {
  const key = readKey(row.publicKey);
  if (!key) return null;
  const report = { ...row.report } as Partial<AgentReport>;
  if (report.processes) report.processes = { state: report.processes.state };
  const agent: Live = {
    id: row.id, nodeUid: row.nodeUid, key, number: newNumber(), connectedAt: row.createdAt,
    seenAt: seen ? clock() : undefined, lastSeenAt: row.lastSeenAt, report, unread: [],
    instances: new Map(), duplicateUntil: 0, savedAt: clock(), changed: false,
  };
  live.set(agent.id, agent);
  byNode.set(agent.nodeUid, agent);
  return agent;
}

export function forget(id: string) {
  const agent = live.get(id);
  live.delete(id);
  if (agent && byNode.get(agent.nodeUid) === agent) byNode.delete(agent.nodeUid);
}

export const agentOf = (nodeUid: string) => byNode.get(nodeUid);
export const agentById = (id: string) => live.get(id);
export const liveAgents = () => [...live.values()];

export async function loadAgents() {
  for (const row of await db.select().from(agents).where(isNull(agents.revokedAt))) {
    if (!live.has(row.id)) connect(row);
  }
}

type Answer = { status: 200 | 400 | 401 | 409 | 410; body: Record<string, unknown> };

export async function acceptReport(id: string, number: string, signature: string | undefined, body: Buffer): Promise<Answer> {
  let agent = live.get(id);
  if (!agent) {
    const [row] = await db.select().from(agents).where(eq(agents.id, id));
    if (row?.revokedAt) return { status: 410, body: { error: "disconnected" } };
    agent = live.get(id) ?? (row && connect(row)) ?? undefined;
  }
  // From here on nothing waits, so two reports cannot use one number.
  if (!agent || !signedBy(agent.key, `dorack-agent-report\n${id}\n${number}`, body, signature)) {
    return { status: 401, body: { error: "unauthorized" } };
  }
  // Only the holder of the key learns the number to use. This is also how an
  // agent carries on after the app has restarted.
  if (number !== agent.number) return { status: 409, body: { error: "stale", next: agent.number } };
  let report: AgentReport | null = null;
  try { report = readReport(JSON.parse(body.toString())); } catch { /* not JSON */ }
  if (!report) return { status: 400, body: { error: "invalid_report" } };

  const now = clock(), last = agent.report;
  if (takesTurns(agent.instances, last.instance, report.instance, now)) agent.duplicateUntil = now + DUPLICATE_FOR_MS;
  const differs = (key: "host" | "docker" | "update" | "dorack") => report[key] && JSON.stringify(report[key]) !== JSON.stringify(last[key]);
  if (report.version !== last.version || differs("host") || differs("docker") || differs("update") || differs("dorack") || report.stopping) agent.changed = true;
  // One that has just started says in its first report what it is allowed to do.
  const same = report.instance === last.instance;
  agent.report = { ...report, host: report.host ?? last.host, docker: report.docker ?? last.docker,
    processes: report.processes ? { state: report.processes.state } : same ? last.processes : undefined,
    disks: report.disks ?? (same ? last.disks : undefined), update: report.update ?? (same ? last.update : undefined),
    dorack: report.dorack ?? (same ? last.dorack : undefined) };
  const { asked, askedDorack } = agent, said = report.update;
  if (asked && said?.version === asked.version) {
    if (said.result === "trying") asked.tried = true;
    // Before that, it may still be telling how an earlier try ended.
    else if (asked.tried) asked.result = said.result;
  }
  if (askedDorack && report.dorack?.version === askedDorack.version) {
    if (report.dorack.result === "trying") askedDorack.tried = true;
    else if (askedDorack.tried) askedDorack.result = report.dorack.result;
  }
  // What it said just before a restart may not have been saved.
  const full = !agent.report.host || (agent.seenAt === undefined && !report.host) || !!askedDorack?.again;
  delete askedDorack?.again;
  agent.seenAt = now;
  agent.lastSeenAt = new Date();
  if (report.processes || !same) {
    agent.processes = report.processes?.top ? { at: agent.lastSeenAt.getTime(), list: report.processes.top } : undefined;
  }
  // The count starts over with the host.
  const kills = report.metrics.oomKills, before = last.metrics?.oomKills;
  const oom = kills === undefined || before === undefined ? undefined : kills >= before ? kills - before : kills;
  agent.unread = [...agent.unread.slice(-29), { at: agent.lastSeenAt.getTime(), metrics: report.metrics, oom, processes: report.processes }];
  agent.number = newNumber();
  delete agent.port;
  // A number and nothing else. What comes of it is up to that host.
  const update = asked && Date.now() < asked.until && !asked.tried && !report.stopping ? asked.version : undefined;
  const dorack = askedDorack && !askedDorack.tried && !report.stopping ? askedDorack.version : undefined;
  return { status: 200, body: { next: agent.number, ...(full && { full: true }), ...(update && { update }), ...(dorack && { dorack }) } };
}

export function currentProcesses(agent: Live | undefined, now: number) {
  const sample = agent?.processes;
  return sample && sample.at > now - PROCESS_LIFETIME ? sample.list : null;
}

export async function saveAgents() {
  const now = clock(), cutoff = Date.now() - PROCESS_LIFETIME;
  for (const agent of [...live.values()]) {
    if (agent.processes && agent.processes.at <= cutoff) delete agent.processes;
    while (agent.unread.length && agent.unread[0].at <= cutoff) agent.unread.shift();
    if (agent.seenAt === undefined || agent.seenAt <= agent.savedAt) continue;
    if (!agent.changed && now - agent.savedAt < SAVE_EVERY_MS) continue;
    const [row] = await db.update(agents).set({ report: { ...agent.report }, lastSeenAt: agent.lastSeenAt })
      .where(and(eq(agents.id, agent.id), isNull(agents.revokedAt))).returning({ id: agents.id });
    if (row) Object.assign(agent, { savedAt: now, changed: false });
    else forget(agent.id); // its node was deleted for good
  }
}

// Expired codes and disconnected agents answer with a reason for a while.
export async function pruneAgents() {
  await db.delete(agentUpdates).where(lt(agentUpdates.endedAt, sql`now() - interval '1 year'`));
  await db.delete(agentEnrollments).where(lt(agentEnrollments.expiresAt, sql`now() - interval '1 day'`));
  await db.delete(agents).where(lt(agents.revokedAt, sql`now() - interval '30 days'`));
}

export function stateOf(agent: Live | undefined, probe: unknown): AgentState {
  if (!agent) return "disconnected";
  const now = clock();
  return agentState({
    quietMs: now - Math.max(agent.seenAt ?? 0, listeningSince),
    reported: agent.seenAt !== undefined && agent.seenAt >= listeningSince,
    lostAfterMs: (isAgentProbe(probe) && probe.lostAfterMs) || DEFAULT_LOST_AFTER_MS,
    duplicate: agent.duplicateUntil > now, hostAnswers: agent.port?.open, stopping: agent.report.stopping,
  });
}

export function agentView(agent: Live, probe: unknown) {
  const { instance: _process, version, host, metrics, docker, processes, update } = agent.report;
  const state = stateOf(agent, probe);
  return {
    id: agent.id, nodeUid: agent.nodeUid, state, status: agentStatus[state].status,
    version, host, metrics, docker: docker && { state: docker.state, engine: docker.engine, total: docker.total },
    // Only whether there is a list. An agent before 0.4.0 has neither.
    processes: processes?.state ?? (update ? "off" as const : undefined), update,
    connectedAt: agent.connectedAt, lastSeenAt: agent.lastSeenAt,
  };
}

// Codes are typed from another screen now and then: no I, L, O or U.
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function newCode() {
  const code = Array.from(randomBytes(12), byte => LETTERS[byte & 31]).join("");
  return code.replace(/(.{4})(?=.)/g, "$1-");
}

export function codeHash(value: string) {
  const code = value.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return code.length === 12 ? createHash("sha256").update(code).digest("hex") : null;
}
