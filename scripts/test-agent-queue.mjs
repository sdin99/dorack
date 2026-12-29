// Pipe into a disposable, migrated API container. No real agent or installer.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "./dist/db/index.js";
import * as store from "./dist/agents/store.js";
import * as queue from "./dist/agents/updates.js";
import { AGENT_VERSION } from "./dist/agents/release.js";

assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
await queue.loadUpdates();
assert.equal(queue.updatesRunning(), false);
const nodes = [], agents = [];
async function host() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const [node] = await db.insert(schema.nodes).values({ id: randomUUID(), name: "demo", type: "vm" }).returning();
  nodes.push(node.uid);
  const [row] = await db.insert(schema.agents).values({ nodeUid: node.uid,
    publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64") }).returning();
  const live = store.connect(row, true);
  agents.push(live);
  const report = async (version = "0.4.0", extra = {}) => {
    const body = Buffer.from(JSON.stringify({ instance: "test-instance-1", version, metrics: { cpuPercent: 10 }, update: { state: "on" }, ...extra }));
    const purpose = ["dorack-agent-report", live.id, live.number, ""].join("\n");
    const signature = sign(null, Buffer.concat([Buffer.from(purpose), body]), privateKey).toString("base64");
    const answer = await store.acceptReport(live.id, live.number, signature, body);
    assert.equal(answer.status, 200);
    return answer.body.update;
  };
  await report();
  return report;
}

const states = async () => (await queue.latestUpdates()).hosts.map(row => row.state);
const start = async () => {
  assert.equal(await queue.startUpdates(agents, "test"), true);
  assert.deepEqual(await states(), ["queued", "queued"]);
};
try {
  const first = await host(), second = await host();

  // A heartbeat keeps the live list, but cannot renew it or put it in the snapshot.
  await first("0.4.0", { processes: { state: "on", top: [{ name: "demo-task", count: 1, cpu: 12, memory: 10 }] } });
  const [live] = agents, at = live.processes.at;
  await first();
  assert.equal(store.currentProcesses(live, at)[0].name, "demo-task");
  assert.equal(store.currentProcesses(live, at + 7 * 86400_000), null);
  await store.saveAgents();
  const [saved] = await db.select().from(schema.agents).where(eq(schema.agents.id, live.id));
  assert.deepEqual(saved.report.processes, { state: "on" });

  // Stop while the scheduler is reading the node. It has already taken
  // the old head of the queue, but cannot yet decide to send it.
  await start();
  let advancing;
  await db.transaction(async tx => {
    await tx.execute(sql`LOCK TABLE inventory.nodes IN ACCESS EXCLUSIVE MODE`);
    advancing = queue.advanceUpdates();
    await queue.stopUpdates();
  });
  await advancing;
  assert.deepEqual(await states(), ["stopped", "stopped"]);
  assert.equal(await first(), undefined);
  assert.equal(queue.updatesRunning(), false);

  // Sending won the race. Only the second host can still be stopped.
  await start();
  await queue.advanceUpdates();
  await queue.stopUpdates();
  await queue.loadUpdates();
  assert.deepEqual(await states(), ["sent", "stopped"]);
  assert.equal(await first(), AGENT_VERSION);
  assert.equal(await second(), undefined);
  await first(AGENT_VERSION);
  await queue.advanceUpdates();
  assert.deepEqual(await states(), ["done", "stopped"]);

  // No scheduler tick between a restart and the first report.
  await first();
  await start();
  await queue.advanceUpdates();
  await db.update(schema.agentUpdates).set({ sentAt: new Date(Date.now() - 20 * 60_000) }).where(eq(schema.agentUpdates.state, "sent"));
  delete agents[0].asked;
  await queue.loadUpdates();
  assert.equal(await first(), undefined);
  await queue.advanceUpdates();
  assert.deepEqual(await states(), ["failed", "stopped"]);
  assert.equal((await queue.latestUpdates()).hosts[0].reason, "no_answer");

  // The deadline can pass between two ticks without a restart, too.
  await start();
  await queue.advanceUpdates();
  const realNow = Date.now, deadline = agents[0].asked.until;
  assert.ok(Number.isFinite(deadline));
  try {
    Date.now = () => deadline;
    assert.equal(await first(), undefined);
    await queue.advanceUpdates();
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(await states(), ["failed", "stopped"]);
  assert.equal(queue.updatesRunning(), false);
  console.log("ok: stopping updates, restarting and the last instant of delivery");
} finally {
  for (const agent of agents) store.forget(agent.id);
  if (nodes.length) await db.delete(schema.nodes).where(inArray(schema.nodes.uid, nodes));
  await db.$client.end();
}
