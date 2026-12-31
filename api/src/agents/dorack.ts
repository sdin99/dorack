// Has the agent on the same host update Dorack itself. A container cannot
// replace itself, and one that could would own the host.
//
// All that is sent is the number of a version. The agent decides whether it
// takes that, checks who signed the release, backs up, and puts everything back
// if the new version does not start. Dorack is not there for a part of that, so
// what it needs afterwards is written down before it begins.

import { eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { notifySettings } from "../db/schema.js";
import { withLock } from "../lib/locks.js";
import { lastFound, ownVersion } from "../notify/version.js";
import { newer, type DorackResult, type DorackUpdate } from "./release.js";
import { agentById, liveAgents, stateOf, type Live } from "./store.js";
import { updatesRunning } from "./updates.js";

const LOCK = "dorack-update";
// To say that it was understood, and for all of it. A download may take long.
const TAKEN_MS = 2 * 60_000, LIMIT_MS = 2.5 * 60 * 60_000;
// The agent does not take a version again for a day after it did not work there.
const DAY = 24 * 60 * 60_000, CAME_BACK = ["stopped", "failed_before", "lost"];

let last: DorackUpdate | null = null, loaded = false;

let own: Promise<string | null> | null = null;
/** Which Dorack this is. The agent reads the same number out of the database next to it. */
const ownId = () => own ??= db.execute<{ id: string }>(sql`SELECT system_identifier::text AS id FROM pg_control_system()`)
  .then(rows => rows[0]?.id ?? null, () => { own = null; return null; });

const save = (row: DorackUpdate) => db.insert(notifySettings).values({ id: 1, dorackUpdate: row })
  .onConflictDoUpdate({ target: notifySettings.id, set: { dorackUpdate: row } });

export function loadDorackUpdate() {
  return withLock(LOCK, async () => {
    const [row] = await db.select({ last: notifySettings.dorackUpdate }).from(notifySettings).where(eq(notifySettings.id, 1));
    last = row?.last ?? null;
    loaded = true;
    // Most likely it is the update that has just started this. It is not asked for twice,
    // unless this was started again before the agent heard of it.
    const agent = last?.state === "sent" && agentById(last.agentId);
    if (agent) agent.askedDorack = { version: last!.to, tried: !!last!.tried || ownVersion !== last!.from, again: true };
  });
}

export const dorackUpdating = () => last?.state === "sent";

/** How an update ended, or null while it goes on. */
export function outcomeOf(row: DorackUpdate, version: string | null, asked: { tried: boolean; result?: DorackResult } | undefined, now: number): Pick<DorackUpdate, "state" | "reason"> | null {
  const runs = version === row.to || newer(version, row.to), since = now - Date.parse(row.at), result = asked?.result;
  if (result === "updated") return runs ? { state: "done" } : { state: "failed", reason: "error" };
  if (result && result !== "trying") return { state: "failed", reason: result };
  // It works, or nobody could have asked. The agent may have been removed meanwhile.
  if (since > LIMIT_MS || since > TAKEN_MS && !asked?.tried) return runs ? { state: "done" } : { state: "failed", reason: "no_answer" };
  return null;
}

/** Called every few seconds. */
export async function advanceDorackUpdate() {
  if (last?.state !== "sent") return;
  await withLock(LOCK, async () => {
    if (last?.state !== "sent") return;
    const agent = agentById(last.agentId), end = outcomeOf(last, ownVersion, agent?.askedDorack, Date.now());
    if (!end && agent?.askedDorack?.tried && !last.tried) await save(last = { ...last, tried: true });
    if (!end) return;
    last = { ...last, ...end };
    await save(last);
    if (agent) delete agent.askedDorack;
    console.log(`[dorack] update from ${last.from} to ${last.to}: ${last.reason ?? last.state}`);
  });
}

/** The one that was allowed to update this very Dorack, if it can be reached. */
async function agentHere(): Promise<Live | null> {
  const id = await ownId();
  return id && liveAgents().find(agent => agent.report.dorack?.state === "on" && agent.report.dorack.id === id && ["ok", "late"].includes(stateOf(agent, undefined))) || null;
}

const waits = (version: string) => last?.state === "failed" && last.to === version && CAME_BACK.includes(last.reason!) && Date.now() - Date.parse(last.at) < DAY;

/** What the page shows, or null as long as this has only just started and does not know yet. The step is what the agent said last, if this is not the new version already. */
export async function dorackUpdateView() {
  if (!loaded) return null;
  const step = last?.state !== "sent" ? null : ownVersion === last.to ? 4 : agentById(last.agentId)?.report.dorack?.step ?? null;
  const { agentId: _agent, tried: _tried, ...shown } = last ?? { agentId: "" };
  return { own: ownVersion, ready: !!await agentHere(), last: last ? { ...shown as Omit<DorackUpdate, "agentId" | "tried">, step, waits: waits(last.to) } : null };
}

/** Why this version cannot be installed from here now. */
export async function cannotUpdateDorack(version: string) {
  if (!loaded || last?.state === "sent" || updatesRunning()) return "running" as const;
  const found = await lastFound();
  // The page may be older than what was found since.
  if (!newer(version, ownVersion) || found?.version !== version || !found.signed) return "version" as const;
  return waits(version) || !await agentHere() ? "unavailable" as const : null;
}

/** False when somebody else was faster. */
export function startDorackUpdate(version: string, by: string) {
  return withLock(LOCK, async () => {
    const agent = await agentHere();
    if (last?.state === "sent" || !agent || !ownVersion) return false;
    const row: DorackUpdate = { agentId: agent.id, from: ownVersion, to: version, by, at: new Date().toISOString(), state: "sent" };
    await save(row);
    last = row;
    agent.askedDorack = { version, tried: false };
    return true;
  });
}
