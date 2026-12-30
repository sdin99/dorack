// The two addresses an agent uses. No session: enrolling needs a one-time
// code, reporting needs the key that enrolled. Answers never carry anything
// about the app, its nodes or other agents. The only request in them is to
// install a newer official release, by its number.

import { getConnInfo } from "@hono/node-server/conninfo";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { isAgentProbe } from "../agents/policy.js";
import { readReport } from "../agents/report.js";
import { agentConnected, mayEnroll } from "../ai-nodes/changes.js";
import { acceptReport, agentOf, codeHash, connect, forget, readKey, signedBy } from "../agents/store.js";
import { db } from "../db/index.js";
import { agentEnrollments, agents, nodes } from "../db/schema.js";
import { emitEvent } from "../events.js";
import { endMonitoring } from "../health/incidents.js";
import { rateLimit } from "../lib/ratelimit.js";
import { mergeNodeMeta } from "./nodes.js";

export const agentRoutes = new Hono();
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const limit = (maxSize: number) => bodyLimit({ maxSize, onError: c => c.json({ error: "too_large" }, 413) });

agentRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

agentRoutes.post("/report", limit(64 * 1024), async c => {
  const id = c.req.header("x-dorack-agent") ?? "";
  if (!UUID.test(id)) return c.json({ error: "unauthorized" }, 401);
  const answer = await acceptReport(id, c.req.header("x-dorack-number") ?? "",
    c.req.header("x-dorack-signature"), Buffer.from(await c.req.arrayBuffer()));
  return c.json(answer.body, answer.status);
});

agentRoutes.post("/enroll", limit(16 * 1024), async c => {
  // Guessing a code is hopeless. This only keeps the attempts cheap.
  if (!rateLimit("agent-enroll:" + getConnInfo(c).remote.address, { windowMs: 60_000, max: 30 })) {
    return c.json({ error: "rate_limited" }, 429);
  }
  const raw = Buffer.from(await c.req.arrayBuffer());
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw.toString()) ?? {}; } catch { return c.json({ error: "invalid_request" }, 400); }
  const hash = typeof body.code === "string" ? codeHash(body.code) : null;
  const key = readKey(body.publicKey), report = readReport({ ...body, metrics: {} });
  if (!hash || !key || !report) return c.json({ error: "invalid_request" }, 400);
  // Whoever enrolls a key must also hold it.
  if (!signedBy(key, "dorack-agent-enroll", raw, c.req.header("x-dorack-signature"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const publicKey = body.publicKey as string;

  const result = await db.transaction(async tx => {
    const [code] = await tx.update(agentEnrollments).set({ usedAt: sql`now()` }).where(and(
      eq(agentEnrollments.codeHash, hash), isNull(agentEnrollments.usedAt), gt(agentEnrollments.expiresAt, sql`now()`),
    )).returning();
    if (!code) {
      const [spent] = await tx.select().from(agentEnrollments).where(eq(agentEnrollments.codeHash, hash));
      if (!spent?.usedAt) return { error: spent ? "code_expired" as const : "code_unknown" as const };
      // The first answer may have been lost on the way. Give it once more, to the same key only.
      const [same] = spent.agentId ? await tx.select().from(agents).where(and(
        eq(agents.id, spent.agentId), eq(agents.publicKey, publicKey), isNull(agents.revokedAt))) : [];
      return same ? { agent: same } : { error: "code_used" as const };
    }
    const [node] = await tx.select().from(nodes)
      .where(and(eq(nodes.uid, code.nodeUid), isNull(nodes.archivedAt))).for("update");
    // An AI got this code, and by now it may not do that any more.
    if (!node || code.changeId && !await mayEnroll(tx, code.changeId)) return { error: "code_unknown" as const };
    const [replaced] = await tx.update(agents).set({ revokedAt: sql`now()` })
      .where(and(eq(agents.nodeUid, node.uid), isNull(agents.revokedAt))).returning({ id: agents.id });
    const [agent] = await tx.insert(agents).values({
      nodeUid: node.uid, publicKey, lastSeenAt: new Date(),
      report: { instance: report.instance, version: report.version, ...(report.host && { host: report.host }) },
    }).onConflictDoNothing().returning();
    if (!agent) return tx.rollback();
    await tx.update(agentEnrollments).set({ agentId: agent.id }).where(eq(agentEnrollments.nodeUid, node.uid));
    // The code was made for this node's monitoring, so connecting turns it on.
    if (!isAgentProbe(node.meta.probe)) {
      const ended: string[] = [];
      const meta = mergeNodeMeta(node.meta, { probe: { type: "system", transport: "agent" } }, ended);
      await tx.update(nodes).set({ meta, updatedAt: new Date() }).where(eq(nodes.uid, node.uid));
      if (ended.length) await endMonitoring(tx, node, ended);
    }
    await agentConnected(tx, node.uid);
    return { agent, replaced: replaced?.id };
  }).catch(e => {
    if (e instanceof Error && e.name === "TransactionRollbackError") return { error: "key_in_use" as const };
    throw e;
  });
  if ("error" in result) return c.json({ error: result.error }, result.error === "key_in_use" ? 409 : 410);
  if (result.replaced) forget(result.replaced);
  const known = agentOf(result.agent.nodeUid);
  const agent = known?.id === result.agent.id ? known : connect(result.agent, true)!;
  emitEvent({ type: "inventory.changed" });
  emitEvent({ type: "ai.changed" });
  return c.json({ agentId: agent.id, next: agent.number });
});
