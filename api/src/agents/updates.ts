// Has agents install the release that goes with this Dorack. One host after the
// other, and the first that fails ends it: the next would likely fail as well.
//
// All that is sent is the number of a version. Each host decides whether it
// takes that, and checks who signed what it then installs.

import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { agentUpdates, nodes } from "../db/schema.js";
import { withLock } from "../lib/locks.js";
import { AGENT_VERSION, newer, wayToUpdate } from "./release.js";
import { agentById, stateOf, type Live } from "./store.js";

type Row = typeof agentUpdates.$inferSelect;

// An agent gives up on its own after eight minutes.
const GIVE_UP_MS = 10 * 60_000;
// What is still to do, in order. The first may be under way.
let open: Row[] | null = null;
// Serialize mutations, but let stop win while a node is still being read.
const QUEUE = "agent-updates";
const deadline = (row: Row) => row.sentAt ? row.sentAt.getTime() + GIVE_UP_MS : 0;

export function loadUpdates() {
  return withLock(QUEUE, async () => {
    const rows = await db.select().from(agentUpdates).where(inArray(agentUpdates.state, ["queued", "sent"]))
      .orderBy(asc(agentUpdates.askedAt), asc(agentUpdates.place));
    for (const row of rows) if (row.state === "sent") ask(row);
    open = rows;
  });
}

function ask(row: Row) {
  const agent = agentById(row.agentId), until = deadline(row);
  if (!agent) return;
  // A restart may precede the tick that records the timeout.
  if (Date.now() >= until) delete agent.asked;
  else agent.asked = { version: row.version, tried: !!row.triedAt, until };
}

/** Why this one cannot be asked now. */
function obstacle(agent: Live | undefined) {
  if (!agent) return "disconnected";
  const state = stateOf(agent, undefined);
  if (state === "duplicate") return "duplicate";
  if (state !== "ok" && state !== "late") return "offline";
  return agent.report.update?.state === "on" ? null : "not_allowed";
}

/** Called every few seconds. */
export async function advanceUpdates() {
  const row = open?.[0];
  if (!row) return;
  // A node that is archived meanwhile must not keep the others waiting.
  const [there] = await db.select({ uid: nodes.uid }).from(nodes).where(and(eq(nodes.uid, row.nodeUid), isNull(nodes.archivedAt)));
  return withLock(QUEUE, async () => {
    if (open?.[0] !== row) return;
    const agent = there && agentById(row.agentId), version = agent?.report.version;
    const arrived = version === row.version || newer(version, row.version);
    if (row.state === "queued") {
      if (arrived) return await finish(row, "done"); // somebody did it by hand
      const why = obstacle(agent);
      if (why) return await finish(row, "failed", why);
      const sentAt = new Date();
      const [sent] = await db.update(agentUpdates).set({ state: "sent", sentAt })
        .where(and(eq(agentUpdates.id, row.id), eq(agentUpdates.state, "queued"))).returning({ id: agentUpdates.id });
      if (!sent) {
        open.shift();
        return;
      }
      Object.assign(row, { state: "sent", sentAt });
      return ask(row);
    }
    if (!agent) return await finish(row, "failed", "disconnected");
    const late = Date.now() >= deadline(row), result = agent.asked?.result;
    // It keeps the version before until it is sure of the new one.
    if (arrived && (late || agent.report.update?.result !== "trying")) return await finish(row, "done");
    if (result && result !== "updated" && !arrived) return await finish(row, "failed", result);
    if (late) return await finish(row, "failed", "no_answer");
    if (agent.asked?.tried && !row.triedAt) {
      const triedAt = new Date();
      await db.update(agentUpdates).set({ triedAt }).where(eq(agentUpdates.id, row.id));
      row.triedAt = triedAt;
    }
  });
}

async function finish(row: Row, state: "done" | "failed", reason?: string) {
  await db.transaction(async tx => {
    await tx.update(agentUpdates).set({ state, reason, endedAt: sql`now()` }).where(eq(agentUpdates.id, row.id));
    if (state === "failed") await dropRest(tx);
  });
  delete agentById(row.agentId)?.asked;
  open = state === "failed" ? [] : open!.filter(other => other !== row);
  console.log(`[agents] update of ${row.nodeUid} from ${row.fromVersion} to ${row.version}: ${reason ?? state}`);
}

const dropRest = (tx: Pick<typeof db, "update">) =>
  tx.update(agentUpdates).set({ state: "stopped", endedAt: sql`now()` }).where(eq(agentUpdates.state, "queued"));

export const updatesRunning = () => open === null || open.length > 0;

/** Those that can be updated from here, in the order given. Null if one cannot. */
export function updatable(agentIds: string[]) {
  const found = agentIds.map(agentById);
  return found.every((agent): agent is Live => !!agent && wayToUpdate(agent.report) === "button" && !obstacle(agent)) ? found : null;
}

/** False when somebody else was faster. */
export function startUpdates(agents: Live[], askedBy: string) {
  return withLock(QUEUE, async () => {
    if (updatesRunning()) return false;
    const batch = randomUUID();
    const rows = await db.insert(agentUpdates).values(agents.map((agent, place) => ({
      batch, place, agentId: agent.id, nodeUid: agent.nodeUid, fromVersion: agent.report.version!, version: AGENT_VERSION, askedBy,
    }))).returning();
    open = rows.sort((a, b) => a.place - b.place);
    return true;
  });
}

/** The one that is under way cannot be called back. */
export function stopUpdates() {
  return withLock(QUEUE, async () => {
    await dropRest(db);
    if (open) open = open.filter(row => row.state === "sent");
  });
}

/** The latest batch, for the screen that follows it. */
export async function latestUpdates() {
  const [last] = await db.select({ batch: agentUpdates.batch }).from(agentUpdates).orderBy(desc(agentUpdates.askedAt)).limit(1);
  if (!last) return null;
  const rows = await db.select({ agentId: agentUpdates.agentId, nodeId: nodes.id, nodeName: nodes.name, version: agentUpdates.version,
    fromVersion: agentUpdates.fromVersion, state: agentUpdates.state, reason: agentUpdates.reason, askedBy: agentUpdates.askedBy, askedAt: agentUpdates.askedAt })
    .from(agentUpdates).innerJoin(nodes, eq(nodes.uid, agentUpdates.nodeUid)).where(eq(agentUpdates.batch, last.batch)).orderBy(asc(agentUpdates.place));
  return rows.length ? { version: rows[0].version, askedBy: rows[0].askedBy, askedAt: rows[0].askedAt, running: rows.some(row => row.state === "queued" || row.state === "sent"),
    hosts: rows.map(({ askedBy: _by, askedAt: _at, version: _version, ...row }) => row) } : null;
}

/** What came of the last update of each agent, and who asked for it. */
export async function lastUpdates(agentId?: string) {
  const rows = await db.selectDistinctOn([agentUpdates.agentId], { agentId: agentUpdates.agentId, fromVersion: agentUpdates.fromVersion, version: agentUpdates.version,
    state: agentUpdates.state, reason: agentUpdates.reason, askedBy: agentUpdates.askedBy, at: agentUpdates.endedAt }).from(agentUpdates)
    .where(and(inArray(agentUpdates.state, ["done", "failed"]), agentId ? eq(agentUpdates.agentId, agentId) : undefined))
    .orderBy(agentUpdates.agentId, desc(agentUpdates.endedAt));
  return new Map(rows.map(({ agentId, ...row }) => [agentId, row]));
}
