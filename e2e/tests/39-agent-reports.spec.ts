import { generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";

// No screen is involved, so one project is enough.
test.skip(({ isMobile }) => isMobile, "server rules only");
test.beforeEach(({ page }) => login(page));

// What dorack-agent does, without the host behind it.
class Agent {
  id = "";
  next = "";
  instance = randomUUID();
  key: KeyObject;
  publicKey: string;
  constructor(private api: APIRequestContext, from?: Agent) {
    const pair = generateKeyPairSync("ed25519");
    this.key = from?.key ?? pair.privateKey;
    this.publicKey = from?.publicKey ?? pair.publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64");
    if (from) Object.assign(this, { id: from.id, next: from.next });
  }
  private post(path: string, purpose: string, body: string, headers = {}, key = this.key) {
    const signature = sign(null, Buffer.from(purpose + "\n" + body), key).toString("base64");
    return this.api.post("/api/agent/" + path, { data: Buffer.from(body), headers: { "x-dorack-signature": signature, ...headers } });
  }
  async enroll(code: string, key = this.key) {
    const r = await this.post("enroll", "dorack-agent-enroll", JSON.stringify({ code, publicKey: this.publicKey,
      instance: this.instance, version: "0.1.0", host: { name: "web-01", os: "Debian GNU/Linux 12", kernel: "6.1.0" } }), {}, key);
    const body = await r.json();
    if (r.ok()) Object.assign(this, { id: body.agentId, next: body.next });
    return { status: r.status(), ...body };
  }
  send(number = this.next, key = this.key, more = {}) {
    const body = JSON.stringify({ instance: this.instance, version: "0.1.0",
      metrics: { cpuPercent: 12, memoryUsed: 2 ** 30, memoryTotal: 2 ** 32, uptimeSeconds: 90_061 }, ...more });
    return this.post("report", `dorack-agent-report\n${this.id}\n${number}`, body,
      { "x-dorack-agent": this.id, "x-dorack-number": number }, key);
  }
  // A refused number comes with the right one, as after a restart of the app.
  async report() {
    let r = await this.send();
    if (r.status() === 409) r = await this.send((await r.json()).next);
    const body = await r.json();
    if (body.next) this.next = body.next;
    return r.status();
  }
}

async function setup(admin: APIRequestContext, meta = {}) {
  const id = "agent-" + randomUUID().slice(0, 8);
  const created = await admin.post("/api/nodes", { data: { id, type: "vm", name: id, meta } });
  expect(created.ok()).toBe(true);
  const { uid } = await created.json();
  return {
    id, uid,
    code: async () => (await (await admin.post(`/api/agents/node/${uid}/enrollment`)).json()).code as string,
    view: async () => (await admin.get(`/api/agents/node/${uid}`)).json(),
    node: async () => (await admin.get("/api/nodes/" + id)).json(),
    patch: (probe: unknown) => admin.patch("/api/nodes/" + id, { data: { meta: { probe } } }),
    remove: () => admin.delete("/api/nodes/" + id),
  };
}

test("a code connects one host once, and only its own next report counts", async ({ page, request }) => {
  const admin = page.request;
  const target = await setup(admin, { probe: { type: "tcp", host: "192.0.2.7", port: 22 }, manual: { os: "typed by hand" } });
  try {
    // Reporting is open to hosts without a session. Managing agents is not.
    for (const path of ["/api/agents", `/api/agents/node/${target.uid}`]) expect((await request.get(path)).status()).toBe(401);
    expect((await request.post(`/api/agents/node/${target.uid}/enrollment`)).status()).toBe(401);
    expect((await target.view())).toEqual({ agent: null, enrollment: null });

    const old = await target.code(), code = await target.code();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
    expect((await target.view()).enrollment.expiresAt).toBeTruthy();
    const agent = new Agent(request), thief = new Agent(request);
    expect(await agent.enroll(old)).toMatchObject({ status: 410, error: "code_unknown" });
    expect(await agent.enroll(code, thief.key)).toMatchObject({ status: 401 });
    // Read aloud or typed again, it is still the same code.
    expect(await agent.enroll(code.toLowerCase().replaceAll("-", " "))).toMatchObject({ status: 200 });
    expect(await thief.enroll(code)).toMatchObject({ status: 410, error: "code_used" });
    const first = agent.id;
    expect(await agent.enroll(code)).toMatchObject({ status: 200, agentId: first });

    // Connecting switched this node over, and left the typed value alone.
    let node = await target.node();
    expect(node.meta.probe).toEqual({ type: "system", transport: "agent" });
    expect(node.meta.manual.os).toBe("typed by hand");

    const used = agent.next;
    expect(await agent.report()).toBe(200);
    expect(agent.next).not.toBe(used);
    const again = await agent.send(used);
    expect(again.status()).toBe(409);
    expect((await agent.send(agent.next, thief.key)).status()).toBe(401);
    expect((await agent.send(used, thief.key)).status()).toBe(401);
    expect((await agent.send(agent.next, agent.key, { instance: "x" })).status()).toBe(400);
    expect((await agent.send(agent.next, agent.key, { pad: "x".repeat(70_000) })).status()).toBe(413);
    // None of the refused ones used up the number.
    expect((await again.json()).next).toBe(agent.next);
    expect(await agent.report()).toBe(200);

    const { agent: seen, enrollment } = await target.view();
    expect(enrollment).toBeNull();
    expect(seen).toMatchObject({ id: first, state: "ok", status: "ok", version: "0.1.0",
      host: { name: "web-01", os: "Debian GNU/Linux 12" }, metrics: { cpuPercent: 12 } });
    expect(Date.now() - Date.parse(seen.lastSeenAt)).toBeLessThan(10_000);
    expect(await (await admin.get("/api/agents")).json()).toContainEqual(
      expect.objectContaining({ id: first, nodeId: target.id, nodeName: target.id }));

    // Reinstalling replaces the agent. Disconnecting ends the check as well.
    const second = new Agent(request);
    expect(await second.enroll(await target.code())).toMatchObject({ status: 200 });
    expect(await agent.report()).toBe(410);
    expect(await second.report()).toBe(200);
    expect((await admin.delete("/api/agents/" + second.id)).ok()).toBe(true);
    expect((await admin.delete("/api/agents/" + second.id)).status()).toBe(404);
    expect(await second.report()).toBe(410);
    expect((await target.view()).agent).toBeNull();
    node = await target.node();
    expect(node.monitored).toBe(false);
  } finally {
    await target.remove();
  }
});

test("a copied key is noticed, a restarted agent is not", async ({ page, request }) => {
  const target = await setup(page.request);
  try {
    const agent = new Agent(request);
    expect(await agent.enroll(await target.code())).toMatchObject({ status: 200 });
    expect(await agent.report()).toBe(200);
    agent.instance = randomUUID();
    expect(await agent.report()).toBe(200);
    expect(await agent.report()).toBe(200);
    expect((await target.view()).agent.state).toBe("ok");
    const copy = new Agent(request, agent);
    for (const host of [copy, agent, copy]) expect(await host.report()).toBe(200);
    expect((await target.view()).agent).toMatchObject({ state: "duplicate", status: "warn" });
  } finally {
    await target.remove();
  }
});

test("only a node's own check can be an agent, with settings that make sense", async ({ page }) => {
  const target = await setup(page.request), agent = { type: "system", transport: "agent" };
  try {
    for (const wrong of [{ lostAfterMs: 5000 }, { checkPort: 0 }, { host: "http://192.0.2.7" }, { url: "http://192.0.2.7" }]) {
      expect((await target.patch({ ...agent, ...wrong })).status(), JSON.stringify(wrong)).toBe(400);
    }
    expect((await target.patch({ type: "tcp", transport: "agent", host: "192.0.2.7", port: 22 })).status()).toBe(400);
    const software = await page.request.patch("/api/nodes/" + target.id,
      { data: { meta: { software: ["redis"], softwareProbes: { redis: agent } } } });
    expect(software.status()).toBe(400);
    expect((await target.patch({ ...agent, lostAfterMs: 180_000, checkPort: 22 })).ok()).toBe(true);
    const tried = await page.request.post(`/api/nodes/${target.id}/probe/test`, { data: agent });
    expect(await tried.json()).toEqual({ status: "unknown", message: "no agent connected" });
  } finally {
    await target.remove();
  }
});

test("silence is late first, then lost, and one report ends it", async ({ page, request }) => {
  test.setTimeout(120_000);
  const target = await setup(page.request);
  const { collector } = await (await page.request.get("/api/inventory")).json();
  const alerts = async () => (await (await page.request.get("/api/alerts")).json())
    .filter((a: { nodeId: string }) => a.nodeId === target.id).map((a: { eventKind: string }) => a.eventKind);
  const state = async () => (await target.view()).agent.state;
  const status = async () => (await target.node()).currentHealth.status;
  try {
    const agent = new Agent(request);
    expect(await agent.enroll(await target.code())).toMatchObject({ status: 200 });
    expect((await target.patch({ type: "system", transport: "agent", lostAfterMs: 30_000 })).ok()).toBe(true);
    expect(await agent.report()).toBe(200);
    if (collector.enabled) {
      await expect.poll(status, { timeout: 10_000 }).toBe("ok");
      expect((await target.node()).meta.observed).toMatchObject({
        os: "Debian GNU/Linux 12", uptime: "1d 1h", metrics: { cpu: { pct: 12 }, mem: { used: 1, total: 4, unit: "GB" } } });
    }
    expect(await state()).toBe("ok");
    await expect.poll(state, { timeout: 20_000 }).toBe("late");
    if (collector.enabled) await expect.poll(status, { timeout: 10_000 }).toBe("warn");
    await expect.poll(state, { timeout: 20_000 }).toBe("lost");
    if (collector.enabled) {
      await expect.poll(status, { timeout: 10_000 }).toBe("err");
      expect(await alerts()).toEqual(["opened"]);
      // What was measured last stays readable during an outage.
      expect((await target.node()).meta.observed.os).toBe("Debian GNU/Linux 12");
    }
    expect(await agent.report()).toBe(200);
    expect(await state()).toBe("ok");
    if (collector.enabled) {
      await expect.poll(status, { timeout: 10_000 }).toBe("ok");
      expect((await alerts()).sort()).toEqual(["opened", "recovered"]);
    }
  } finally {
    await target.remove();
  }
});

test("a slower software check beside an agent keeps its result", async ({ page, request }) => {
  const { collector } = await (await page.request.get("/api/inventory")).json();
  test.skip(!collector.enabled, "needs the background checks");
  test.setTimeout(3 * collector.intervalMs + 30_000);
  // Nothing answers here, so the check is still waiting while the agent's reading is saved.
  const target = await setup(page.request, { software: ["redis"],
    softwareProbes: { redis: { type: "tcp", host: "203.0.113.1", port: 80, timeoutMs: 1500 } } });
  const checks = async () => (await target.node()).currentHealth.checks;
  const pause = (maintenance: true | null) => page.request.patch("/api/nodes/" + target.id, { data: { meta: { maintenance } } });
  const agent = new Agent(request);
  let talking = true;
  try {
    expect(await agent.enroll(await target.code())).toMatchObject({ status: 200 });
    const talk = (async () => { while (talking) { await agent.report(); await new Promise(r => setTimeout(r, 3000)); } })();
    await expect.poll(async () => (await checks()).redis.status, { timeout: collector.intervalMs + 10_000 }).toBe("err");
    const swept = Date.parse((await target.node()).meta.observed.software.redis.health.lastCheckedAt) - 1500;
    // Resuming asks both for a new reading, just before the next sweep.
    await page.waitForTimeout(swept + collector.intervalMs - 2000 - Date.now());
    await pause(true);
    await pause(null);
    expect((await checks()).redis.reason).toBe("pending");
    await expect.poll(async () => (await checks()).redis.status, { timeout: 8000 }).toBe("err");
    expect((await checks()).infra.status).toBe("ok");
    talking = false;
    await talk;
  } finally {
    talking = false;
    await target.remove();
  }
});
