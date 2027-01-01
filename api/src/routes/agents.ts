// Agent management for a signed-in person: make a code, look, update, disconnect.

import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { CODE_MINUTES } from "../agents/command.js";
import { containerFacts } from "../agents/containers.js";
import { isAgentProbe } from "../agents/policy.js";
import { dorackUpdating } from "../agents/dorack.js";
import { AGENT_VERSION } from "../agents/release.js";
import { observedFrom } from "../agents/report.js";
import { agentOf, agentView, codeHash, forget, newCode } from "../agents/store.js";
import { lastUpdates, latestUpdates, startUpdates, stopUpdates, updatable, updatesRunning } from "../agents/updates.js";
import { db } from "../db/index.js";
import { agentEnrollments, agents, nodes } from "../db/schema.js";
import { emitEvent } from "../events.js";
import { endMonitoring } from "../health/incidents.js";
import { note } from "../lib/activity.js";
import { clearSessionCookie, SESSION_COOKIE } from "../lib/cookie.js";
import { confirmByCode, twoFactorOf } from "../lib/two-factor.js";
import { mergeNodeMeta } from "./nodes.js";

export const agentsRoutes = new Hono();
agentsRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
const id = "{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}}";
const active = (uid: string) => and(eq(nodes.uid, uid), isNull(nodes.archivedAt));

agentsRoutes.get("/", async c => {
  const rows = await db.select({ uid: nodes.uid, id: nodes.id, name: nodes.name, meta: nodes.meta })
    .from(agents).innerJoin(nodes, eq(nodes.uid, agents.nodeUid))
    .where(and(isNull(agents.revokedAt), isNull(nodes.archivedAt))).orderBy(nodes.name);
  const last = await lastUpdates();
  return c.json(rows.flatMap(row => {
    const agent = agentOf(row.uid);
    return agent ? [{ ...agentView(agent, row.meta.probe), nodeId: row.id, nodeName: row.name, lastUpdate: last.get(agent.id) }] : [];
  }));
});

agentsRoutes.get("/updates", async c => c.json(await latestUpdates()));

// Whoever may change what runs on every host shows a code each time. A session
// alone is not enough, and neither is an account that has no second step.
agentsRoutes.post("/updates", async c => {
  const body = await c.req.json().catch(() => null) as { agents?: unknown; version?: unknown; code?: unknown } | null;
  const ids = Array.isArray(body?.agents) ? [...new Set(body.agents)] : [];
  if (!ids.length || ids.length > 1000 || !ids.every(id => typeof id === "string")) return c.json({ error: "invalid" }, 400);
  // The screen may be older than the server and have shown something else.
  if (body!.version !== AGENT_VERSION) return c.json({ error: "version" }, 409);
  const user = c.get("user");
  if (!await twoFactorOf(user.id)) return c.json({ error: "two_factor_off" }, 409);
  if (updatesRunning() || dorackUpdating()) return c.json({ error: "running" }, 409);
  const chosen = updatable(ids as string[]);
  if (!chosen) return c.json({ error: "unavailable" }, 409);
  const { result, left } = await confirmByCode(user.id, getCookie(c, SESSION_COOKIE)!, body!.code);
  if (result === "signed_out") {
    clearSessionCookie(c);
    return c.json({ error: result }, 401);
  }
  if (result !== "ok") return c.json({ error: result, left }, 403);
  if (!await startUpdates(chosen, user.username)) return c.json({ error: "running" }, 409);
  note(c, "node.agent-update", null, { count: ids.length, text: AGENT_VERSION });
  return c.json({ ok: true }, 202);
});

agentsRoutes.post("/updates/stop", async c => {
  await stopUpdates();
  note(c, "node.agent-update-stop");
  return c.json({ ok: true });
});

// Read every few seconds while one node is open, so it answers from memory.
agentsRoutes.get(`/node/:uid${id}`, async c => {
  const uid = c.req.param("uid");
  const [node] = await db.select({ meta: nodes.meta }).from(nodes).where(active(uid));
  if (!node) return c.json({ error: "not found" }, 404);
  const [waiting] = await db.select({ expiresAt: agentEnrollments.expiresAt }).from(agentEnrollments).where(and(
    eq(agentEnrollments.nodeUid, uid), isNull(agentEnrollments.usedAt), gt(agentEnrollments.expiresAt, sql`now()`)));
  const agent = agentOf(uid);
  return c.json({
    agent: agent ? { ...agentView(agent, node.meta.probe), observed: observedFrom(agent.report), lastUpdate: (await lastUpdates(agent.id)).get(agent.id),
      containers: agent.report.docker?.containers?.map(containerFacts) } : null,
    enrollment: waiting ?? null,
  });
});

// A new code replaces the one before it, used or not.
agentsRoutes.post(`/node/:uid${id}/enrollment`, async c => {
  const uid = c.req.param("uid"), code = newCode();
  const [node] = await db.select({ uid: nodes.uid, name: nodes.name }).from(nodes).where(active(uid));
  if (!node) return c.json({ error: "not found" }, 404);
  const fresh = { codeHash: codeHash(code)!, expiresAt: sql`now() + make_interval(mins => ${CODE_MINUTES})`, usedAt: null, agentId: null, changeId: null };
  const [row] = await db.insert(agentEnrollments).values({ nodeUid: uid, ...fresh })
    .onConflictDoUpdate({ target: agentEnrollments.nodeUid, set: fresh }).returning({ expiresAt: agentEnrollments.expiresAt });
  note(c, "node.agent-code", node.name);
  return c.json({ code, expiresAt: row.expiresAt }, 201);
});

// Nothing is sent to the host. Its next report is refused, and it stops.
agentsRoutes.delete(`/:id${id}`, async c => {
  const agentId = c.req.param("id");
  const found = await db.transaction(async tx => {
    const [agent] = await tx.update(agents).set({ revokedAt: sql`now()` })
      .where(and(eq(agents.id, agentId), isNull(agents.revokedAt))).returning({ nodeUid: agents.nodeUid });
    if (!agent) return false;
    const [node] = await tx.select().from(nodes).where(eq(nodes.uid, agent.nodeUid)).for("update");
    note(c, "node.agent-remove", node?.name);
    if (node && isAgentProbe(node.meta.probe)) {
      const ended: string[] = [];
      const meta = mergeNodeMeta(node.meta, { probe: null }, ended);
      await tx.update(nodes).set({ meta, updatedAt: new Date() }).where(eq(nodes.uid, node.uid));
      if (ended.length) await endMonitoring(tx, node, ended);
    }
    return true;
  });
  if (!found) return c.json({ error: "not found" }, 404);
  forget(agentId);
  emitEvent({ type: "inventory.changed" });
  return c.json({ ok: true });
});
