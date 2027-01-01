// Pipe into a disposable, migrated API container. Updates Dorack from its page
// as far as the server goes: who is asked, with what, and how it ends, also after
// the server itself was replaced. No real agent, and nothing reaches GitHub.
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { registerHooks } from "node:module";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
// An image that was built for a test has no version.
const OWN = "0.22.0", NEXT = "0.23.0";
registerHooks({ load: (url, context, next) => url.endsWith("/distribution.json")
  ? { format: "json", shortCircuit: true, source: JSON.stringify({ version: OWN }) } : next(url, context) });
let releases = [], digests = 0;
globalThis.fetch = async url => {
  assert.match(String(url), /^https:\/\/api\.github\.com\/repos\/sdin99\/dorack\/releases\?/);
  digests++;
  return Response.json(releases);
};
const { eq, inArray, sql } = await import("drizzle-orm"), { Hono } = await import("hono");
const { db, schema } = await import("./dist/db/index.js"), store = await import("./dist/agents/store.js");
const dorack = await import("./dist/agents/dorack.js"), queue = await import("./dist/agents/updates.js"), { AGENT_VERSION } = await import("./dist/agents/release.js");
const { notificationsRoutes } = await import("./dist/routes/notifications.js"), { keepActivity } = await import("./dist/lib/activity.js");
const steps = await import("./dist/lib/two-factor.js");

const release = (version, files) => ({ tag_name: "v" + version, draft: false, prerelease: false, published_at: "2026-12-31T00:00:00Z", assets: files.map(name => ({ name })) });
const signed = [release(NEXT, ["compose.yaml", "dorack-release.txt", "update.sh"]), release(OWN, [])], nodes = [], users = [];

// ── How an update ends ──
{
  const at = "2026-12-31T00:00:00.000Z", row = { agentId: "a", from: OWN, to: NEXT, by: "lab", at, state: "sent" }, MIN = 60_000, ago = ms => Date.parse(at) + ms;
  const end = (own, asked, ms) => { const got = dorack.outcomeOf(row, own, asked, ago(ms)); return got && (got.reason ?? got.state); };
  assert.equal(end(OWN, { tried: false }, MIN), null);
  assert.equal(end(OWN, { tried: false }, 3 * MIN), "no_answer");
  assert.equal(end(OWN, { tried: true }, 60 * MIN), null);
  assert.equal(end(OWN, { tried: true }, 151 * MIN), "no_answer");
  assert.equal(end(NEXT, { tried: true }, 5 * MIN), null, "the new version still has to be found working");
  assert.equal(end(NEXT, { tried: true, result: "updated" }, MIN), "done");
  assert.equal(end(OWN, { tried: true, result: "updated" }, MIN), "error");
  assert.equal(end(OWN, { tried: true, result: "stopped" }, MIN), "stopped");
  assert.equal(end(NEXT, undefined, 3 * MIN), "done", "the agent was removed, and the new version runs");
  assert.equal(end("0.24.0", { tried: true }, 151 * MIN), "done");
}

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
async function host() {
  const [node] = await db.insert(schema.nodes).values({ id: randomUUID(), name: "demo", type: "vm" }).returning();
  nodes.push(node.uid);
  const [row] = await db.insert(schema.agents).values({ nodeUid: node.uid, publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64") }).returning();
  return row;
}
const report = async (id, dorack, more = {}) => {
  const live = store.agentById(id), body = Buffer.from(JSON.stringify({ instance: "test-instance-1", version: AGENT_VERSION, metrics: { cpuPercent: 10 }, update: { state: "on" }, ...(dorack && { dorack }), ...more }));
  const answer = await store.acceptReport(id, live.number, sign(null, Buffer.concat([Buffer.from(["dorack-agent-report", id, live.number, ""].join("\n")), body]), privateKey).toString("base64"), body);
  assert.equal(answer.status, 200);
  return answer.body;
};

const [user] = await db.insert(schema.users).values({ username: "e2e-" + randomUUID().slice(0, 8), passwordHash: "x", role: "admin" }).returning();
users.push(user.id);
const app = new Hono().use(async (c, next) => { c.set("user", { id: user.id, username: user.username, role: "admin" }); await next(); }).use(keepActivity).route("/", notificationsRoutes);
const call = async (method, path, data) => {
  const answer = await app.request(path, { method, headers: { cookie: "dorack_session=test; sorack_session=test", ...(data && { "content-type": "application/json" }) }, ...(data && { body: JSON.stringify(data) }) });
  return [answer.status, await answer.json()];
};
const ask = async (version, code = "000000") => { const [status, { error }] = await call("POST", "/version/update", { version, code }); return error ? `${status} ${error}` : status; };
const view = async () => (await call("GET", "/version/update"))[1];

// What an authenticator app shows.
let key = "", step = Math.floor(Date.now() / 30_000) - 1;
function code() {
  const bits = [...key].map(c => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join(""), counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step++));
  const mac = createHmac("sha1", Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)))).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}
// A step can be used once. There is no waiting for the next one here.
const fresh = async () => { await db.update(schema.twoFactor).set({ lastStep: 0 }).where(eq(schema.twoFactor.userId, user.id)); step = Math.floor(Date.now() / 30_000); return code(); };
const begin = async version => { assert.equal(await ask(version, await fresh()), 202); };
const ended = async () => { await dorack.advanceDorackUpdate(); return (await view()).last; };

try {
  await db.delete(schema.notifySettings);
  assert.equal(await ask(NEXT), "409 two_factor_off");
  const { key: made, setup } = steps.startSetup(user.id);
  key = made;
  const { ready } = steps.checkSetup(user.id, setup, code());
  assert.equal(await steps.finishSetup(user.id, ready), "ok");
  assert.ok(await steps.twoFactorOf(user.id));

  // Until the server has read what was going on, it begins nothing.
  // And it says so, or the page that waits would take it for one that never was updated.
  assert.equal(await ask(NEXT), "409 running");
  assert.deepEqual(await call("GET", "/version/update"), [503, { error: "starting" }]);
  await queue.loadUpdates();
  await dorack.loadDorackUpdate();
  assert.deepEqual(await view(), { own: OWN, ready: false, last: null });
  assert.equal(await ask(NEXT), "409 version", "nobody has looked yet");
  releases = [release(NEXT, ["compose.yaml", "update.sh"]), release(OWN, [])];
  assert.deepEqual((await call("POST", "/version"))[1].newer, { version: NEXT, publishedAt: "2026-12-31T00:00:00.000Z" });
  assert.equal(await ask(NEXT), "409 version", "a release that nobody signed");
  releases = signed;
  assert.equal((await call("POST", "/version"))[1].newer.signed, true);
  for (const version of ["0.24.0", OWN, "0.22", "../../x"]) assert.equal(await ask(version), "409 version");
  assert.equal(await ask(7), "400 invalid");
  assert.equal(await ask(NEXT), "409 unavailable", "there is no agent");

  // Only the agent next to this very Dorack, and only if that was allowed there.
  const [{ id }] = await db.execute(sql`SELECT system_identifier::text AS id FROM pg_control_system()`), agent = await host();
  store.connect(agent, true);
  for (const facts of [undefined, { state: "off", id }, { state: "http", id }, { state: "on" }, { state: "on", id: "7000000000000000001" }, { state: "on", id: id + "x" }]) {
    await report(agent.id, facts);
    assert.equal((await view()).ready, false, JSON.stringify(facts));
    assert.equal(await ask(NEXT), "409 unavailable");
  }
  await report(agent.id, { state: "on", id });
  assert.equal((await view()).ready, true);
  assert.match(await ask(NEXT, "12"), /^403 /);

  // It works. The number of a version is all that is sent, until it is taken.
  await begin(NEXT);
  assert.equal(await ask(NEXT), "409 running");
  assert.equal(await queue.updatesRunning(), false);
  assert.equal(dorack.dorackUpdating(), true);
  const { dorack: sent, next, ...rest } = await report(agent.id, { state: "on", id });
  assert.deepEqual([sent, typeof next, rest], [NEXT, "string", { full: true }]);
  assert.deepEqual(await ended(), { from: OWN, to: NEXT, by: user.username, at: (await view()).last.at, state: "sent", step: null, waits: false });
  const says = (result, more) => report(agent.id, { state: "on", id, version: NEXT, result, ...more });
  assert.equal((await says("trying", { step: 2 })).dorack, undefined);
  assert.equal((await ended()).step, 2);
  await says("trying", { step: 9 });
  assert.equal((await ended()).step, null);
  await says("trying", { step: 4 });

  // The version before put it into the database, and this one was just started.
  await dorack.loadDorackUpdate();
  assert.equal((await ended()).state, "sent");
  assert.equal((await says("updated")).full, true, "it is asked to say everything again");
  assert.deepEqual([(await ended()).state, (await view()).last.reason], ["failed", "error"], "this is still the version from before");
  assert.equal(dorack.dorackUpdating(), false);

  // It came back. Then the agent does not take that version for a day, and this does not ask.
  await begin(NEXT);
  // How the one before ended says nothing about this one.
  await says("updated");
  assert.equal((await ended()).state, "sent");
  await says("trying", { step: 3 });
  await says("stopped");
  const back = await ended();
  assert.deepEqual([back.state, back.reason, back.waits], ["failed", "stopped", true]);
  assert.equal(await ask(NEXT), "409 unavailable");
  await dorack.loadDorackUpdate();
  assert.equal(await ask(NEXT), "409 unavailable", "also after a restart");
  const [{ saved }] = await db.select({ saved: schema.notifySettings.dorackUpdate }).from(schema.notifySettings);
  await db.update(schema.notifySettings).set({ dorackUpdate: { ...saved, at: new Date(Date.now() - 25 * 3600_000).toISOString() } });
  await dorack.loadDorackUpdate();
  assert.equal((await view()).last.waits, false);

  // This was started again before the agent heard of it. Then it is asked again, and not for ever.
  await begin(NEXT);
  await dorack.loadDorackUpdate();
  assert.equal((await ended()).state, "sent");
  assert.equal((await report(agent.id, { state: "on", id })).dorack, NEXT);
  const [{ open }] = await db.select({ open: schema.notifySettings.dorackUpdate }).from(schema.notifySettings);
  assert.equal(open.state, "sent");
  delete store.agentById(agent.id).askedDorack;
  await db.update(schema.notifySettings).set({ dorackUpdate: { ...open, at: new Date(Date.now() - 3 * 60_000).toISOString() } });
  await dorack.loadDorackUpdate();
  assert.equal((await ended()).reason, "no_answer");

  // Everybody can see later who did it.
  const did = await db.select().from(schema.activity).where(eq(schema.activity.userId, user.id));
  assert.deepEqual(did.map(one => [one.action, one.detail]), Array(3).fill(["settings.dorack-update", { text: NEXT }]));
  assert.equal(digests, 2, "nothing asks GitHub by itself");
  console.log("ok: Dorack can be updated from its page");
} finally {
  await db.delete(schema.activity).where(inArray(schema.activity.userId, users));
  await db.delete(schema.users).where(inArray(schema.users.id, users));
  await db.delete(schema.nodes).where(inArray(schema.nodes.uid, nodes));
  await db.delete(schema.notifySettings);
}
process.exit();
