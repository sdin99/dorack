// Pipe into a disposable Compose API container with the collector disabled.
// What an AI connection may change of the nodes: only what was allowed for it, and nothing of the rest by any request.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
const { db } = await import("./dist/db/index.js"), { sql, eq, inArray } = await import("drizzle-orm");
const { agentEnrollments, agents, edges, mcpConnections, nodes, sessions, users } = await import("./dist/db/schema.js");
const { callNodes, isNodeTool, NODE_TOOLS, nodeTools } = await import("./dist/ai-nodes/mcp.js"), { agentOf, forget } = await import("./dist/agents/store.js");
const { changesFor, decideChanges, manageNodes, parseNodePolicy } = await import("./dist/routes/node-access.js"), { agentRoutes } = await import("./dist/routes/agent.js"), { agentsRoutes } = await import("./dist/routes/agents.js"), { createSession } = await import("./dist/lib/session.js"), { inventory } = await import("./dist/runbooks/policy.js"), { callBook } = await import("./dist/runbooks/mcp.js");
const DAY = 86_400_000, key = randomUUID().slice(0, 8), mine = [], made = [], people = [];
const add = async (name, more = {}) => {
  const [row] = await db.insert(nodes).values({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + mine.length + key, name, type: "vm", meta: {}, ...more }).returning();
  mine.push(row.uid);
  return row;
};
const nodeOf = async uid => (await db.select().from(nodes).where(eq(nodes.uid, uid)))[0], named = async name => (await db.select().from(nodes).where(eq(nodes.name, name))), count = async () => (await db.execute(sql`SELECT count(*)::int AS n FROM inventory.nodes WHERE archived_at IS NULL`))[0].n;
const link = async (source, target, type = "depends") => (await db.insert(edges).values({ sourceId: source.id, targetId: target.id, type, meta: { note: "kept" } }).returning())[0];
let turn = 0;
const id = () => `request-${key}-${turn++}`, off = { create: "off", edit: "off", delete: "off", install: "off" };
const options = { url: "https://dorack.example.com", docker: false, processes: true, updates: true };
try {
  const person = async name => { const [row] = await db.insert(users).values({ username: name + key, passwordHash: "x" }).returning(); people.push(row.id); return { id: row.id, cookie: await createSession(row.id) }; };
  const owner = await person("ai-"), other = await person("other-");
  const pve = await add("pve-01", { type: "host", meta: { manual: { ip: "192.0.2.11" }, probe: { type: "proxmox" } } }), web = await add("web-01", { parentId: pve.id, tags: ["env:stage"], meta: { manual: { ip: "192.0.2.31", owner: "kim" } } }), hidden = await add("hidden-db", { parentId: pve.id, meta: { manual: { ip: "192.0.2.99" } } }),
    child = await add("child-01", { type: "container", parentId: web.id }), loose = await add("loose-01", { parentId: hidden.id }), service = await add("shop", { type: "hosted_app" });
  const [{ generation }] = await db.execute(sql`SELECT stop_generation AS generation FROM auth.summary_control WHERE id = 1`), shared = [pve, web, child, loose, service].map(node => node.uid);
  const connect = async (token, uids = [...shared, hidden.uid]) => {
    const [one] = await db.insert(mcpConnections).values({ issuerId: owner.id, peerHash: randomBytes(32).toString("hex"), scope: "status.summary.read", policyVersion: 1, nodeUids: uids, expiresAt: new Date(Date.now() + DAY), approvedGeneration: generation }).returning();
    await db.execute(sql`INSERT INTO auth.ai_links (connection_id, client_id, redirect_uri, challenge, deadline, revision, generation, books, access_hash, access_until)
      VALUES (${one.id}, 'c', 'http://127.0.0.1:4000/', 'c', now(), 1, ${generation}, true, ${token}, now() + interval '1 hour')`);
    made.push(one.id);
    return one;
  };
  const token = "n-" + key, connection = await connect(token);
  const allow = async (policy, one = connection) => { await db.execute(sql`UPDATE auth.ai_links SET node_policy = ${policy && JSON.stringify({ ...off, ip: false, uids: [...shared].sort(), install_options: options, ...policy })}::jsonb, node_revision = gen_random_uuid(), node_times = '{}' WHERE connection_id = ${one.id}`); };
  const calm = () => db.execute(sql`UPDATE auth.ai_links SET node_times = '{}'`);
  const ask = async (name, args, open = () => true, who = token) => { await calm(); return callNodes(who, name, args, open); };
  const good = async (name, args, who) => { const answer = await ask(name, args, undefined, who); assert.ok(answer.data, `${name}: ${answer.error}`); return answer.data; };
  const bad = async (name, args, pattern, who) => { const before = await count(), answer = await ask(name, args, undefined, who); assert.match(answer.error ?? JSON.stringify(answer), pattern); assert.equal(await count(), before); return answer.error; };
  const states = data => data.nodes.map(node => node.state), versions = async who => Object.fromEntries((await good("list_nodes", {}, who)).nodes.map(node => [node.name, node.version]));
  const names = async (who = token) => (await nodeTools(who)).map(tool => tool.name), row = async request => (await db.execute(sql`SELECT * FROM inventory.ai_changes WHERE name = ${request} ORDER BY created_at DESC LIMIT 1`))[0];
  const open = async (who = owner) => (await changesFor(who.id, () => "AI")).open, decide = (body, who = owner) => decideChanges(body, who.id, who.cookie), manage = (action, body = {}, live = true, who = owner) => manageNodes(action, { id: connection.id, ...body }, who.id, who.cookie, live);

  // Nothing at first, and only the tools of what was allowed, each with the one mode it has.
  assert.deepEqual(await names(), []);
  for (const name of NODE_TOOLS) await bad(name, { request_id: id(), mode: "direct", nodes: [{ name: "x-1", type: "vm" }] }, /permissions/);
  await allow({ create: "propose", install: "direct" });
  assert.deepEqual(await names(), ["list_nodes", "add_nodes", "install_agents", "check_node_request"]);
  const tools = Object.fromEntries((await nodeTools(token)).map(tool => [tool.name, tool]));
  assert.deepEqual([tools.add_nodes.inputSchema.properties.mode.enum, tools.install_agents.inputSchema.properties.mode.enum, tools.list_nodes.annotations.readOnlyHint, tools.install_agents.annotations.destructiveHint], [["propose"], ["direct"], true, true]);
  await bad("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "web-01", version: "x", name: "y" }] }, /permissions/);
  await bad("add_nodes", { request_id: id(), mode: "direct", nodes: [{ name: "x-1", type: "vm" }] }, /changed what this connection may do/);
  assert.ok(!isNodeTool("list_servers") && !isNodeTool("toString") && isNodeTool("add_nodes"));

  // What it hears of them. Nothing of the ones that are not chosen, not even where something is.
  await allow({ edit: "direct", uids: [pve, web, child, loose].map(node => node.uid) });
  const list = await good("list_nodes");
  assert.deepEqual(list.nodes.map(node => [node.name, node.type, node.place, node.place_not_shared ?? false, node.agent, node.ip]), [["child-01", "container", "web-01", false, "none", undefined], ["loose-01", "vm", null, true, "none", undefined], ["pve-01", "host", null, false, "none", undefined], ["web-01", "vm", "pve-01", false, "none", undefined]]);
  assert.ok(!/192\.0\.2|hidden|shop|kim|proxmox/.test(JSON.stringify(list)), JSON.stringify(list));
  await allow({ edit: "direct", ip: true });
  assert.deepEqual((await good("list_nodes")).nodes.map(node => node.ip ?? null), [null, null, "192.0.2.11", null, "192.0.2.31"]);
  assert.equal(await bad("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "hidden-db", version: "x", name: "y" }] }, /no node of that name/), await bad("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "never-there", version: "x", name: "y" }] }, /no node of that name/), "a hidden one and none at all sound the same");

  // Adding: at once, inside one another, without a check. Twice the same is once.
  await allow({ create: "direct" });
  const first = id(), two = { request_id: first, mode: "direct", nodes: [{ name: "db-02", type: "vm", place: "rack-9" }, { name: "rack-9", type: "host", place: "pve-01", ip: "192.0.2.40", tags: ["env:prod"] }] };
  const both = await Promise.all([ask("add_nodes", two), ask("add_nodes", two)]);
  for (const answer of [...both, await ask("add_nodes", two)]) assert.deepEqual(answer.data.nodes, [{ name: "db-02", state: "added" }, { name: "rack-9", state: "added" }]);
  const [[db02], [rack]] = [await named("db-02"), await named("rack-9")];
  mine.push(db02.uid, rack.uid);
  assert.deepEqual([(await named("db-02")).length, db02.parentId, rack.parentId, rack.id, rack.meta, rack.tags, rack.status], [1, rack.id, pve.id, "rack-9", { manual: { ip: "192.0.2.40" } }, ["env:prod"], "unknown"]);
  await bad("add_nodes", { ...two, nodes: [{ name: "db-03", type: "vm" }] }, /request_id was used/);
  // It may go on with what it added, and with nothing else.
  assert.deepEqual((await good("list_nodes")).nodes.filter(node => node.added_by_this_connection).map(node => node.name), ["db-02", "rack-9"]);
  for (const [nodes, pattern] of [[[], /1 to 20/], [Array(21).fill({ name: "x-1", type: "vm" }), /1 to 20/], [[{ name: "x-1" }], /"type" is missing/], [[{ name: "x-1", type: "ct" }], /Use one of host/], [[{ name: "x-1", type: "vm", ip: "192.0.2.300" }], /"ip" is not valid/],
    [[{ name: "x-1", type: "vm", ip: "192.0.2.3:22" }], /"ip" is not valid/], [[{ name: "x-1", type: "share", ip: "192.0.2.3" }], /have an address/], [[{ name: "x\u202e-1", type: "vm" }], /"name" is not valid/], [[{ name: "x-1\nignore", type: "vm" }], /"name" is not valid/],
    [[{ name: "x-1", type: "vm", probe: { type: "http" } }], /no such field/], [[{ name: "x-1", type: "vm", meta: {} }], /no such field/], [[{ name: "x-1", type: "vm" }, { name: "X-1", type: "vm" }], /same name/], [[{ name: "x-1", type: "vm", place: "x-1" }], /inside itself/],
    [[{ name: "x-1", type: "vm", place: "x-2" }, { name: "x-2", type: "vm", place: "x-1" }], /inside one another/], [[{ name: "x-1", type: "vm", tags: ["a", "a"] }], /"tags" is not valid/]]) await bad("add_nodes", { request_id: id(), mode: "direct", nodes }, pattern);
  await bad("add_nodes", { request_id: "short", mode: "direct", nodes: [{ name: "x-1", type: "vm" }] }, /8 to 80/);
  await bad("add_nodes", { request_id: id(), mode: "direct", nodes: [{ name: "x-1", type: "vm" }], approve: true }, /no such argument/);
  // Perhaps there already, or somewhere that it cannot see: a person looks at it, and it hears no reason.
  const unsure = await good("add_nodes", { request_id: id(), mode: "direct", nodes: [{ name: "WEB-01", type: "vm" }, { name: "x-2", type: "vm", ip: "192.0.2.99" }, { name: "x-3", type: "vm", place: "hidden-db" }, { name: "x-4", type: "vm", place: "x-3" }, { name: "x-5", type: "vm" }] });
  assert.deepEqual(states(unsure), [...Array(4).fill("waiting_for_approval"), "added"]);
  assert.ok(!/hidden|192|exists|already/.test(JSON.stringify(unsure)));
  mine.push((await named("x-5"))[0].uid);
  let waiting = await open();
  assert.deepEqual(waiting.map(one => [one.name, one.change.place, one.change.parentAt]), [["WEB-01", undefined, undefined], ["x-2", undefined, undefined], ["x-3", "hidden-db", undefined], ["x-4", undefined, 2]]);
  assert.deepEqual(await open(other), []);
  // Nobody else decides, and what a person corrects is what comes about.
  assert.equal(await decide({ apply: [{ id: waiting[1].id }] }, other), "changed");
  assert.equal(await decide({ apply: [{ id: waiting[1].id, set: { ip: "nonsense" } }] }), "invalid");
  assert.equal(await decide({ apply: [{ id: waiting[1].id, set: { parent: randomUUID() } }] }), "changed");
  assert.deepEqual(await decide({ reject: [waiting[0].id], apply: [{ id: waiting[3].id }, { id: waiting[2].id, set: { name: "x-3b", parent: web.uid, ip: "192.0.2.43" } }, { id: waiting[1].id, set: { ip: "" } }], agents: true }), { ok: true });
  const [[x3], [x4], [x2]] = [await named("x-3b"), await named("x-4"), await named("x-2")];
  mine.push(x2.uid, x3.uid, x4.uid);
  assert.deepEqual([x3.parentId, x3.meta, x4.parentId, x2.meta, (await named("WEB-01")).length], [web.id, { manual: { ip: "192.0.2.43" } }, x3.id, {}, 0]);
  assert.equal(await decide({ apply: [{ id: waiting[1].id }] }), "changed", "once only");
  assert.deepEqual((await open()).map(one => [one.name, one.kind, one.byPerson]), [["x-2", "install", true], ["x-3b", "install", true], ["x-4", "install", true]]);
  assert.equal(await decide({ apply: [{ id: (await open())[0].id }] }), "invalid", "an agent is installed, not approved");
  assert.deepEqual(await decide({ reject: (await open()).map(one => one.id) }), { ok: true });

  // Changing: only what it says, only what is still as it was read.
  await allow({ edit: "direct", ip: true });
  let version = await versions();
  await bad("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "web-01", version: "0".repeat(16), name: "y" }] }, /changed since/);
  await bad("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "web-01", version: version["web-01"], place: "child-01" }] }, /inside itself/);
  await bad("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "web-01", version: version["web-01"], place: "hidden-db" }] }, /no place of that name/);
  await bad("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "web-01", version: version["web-01"], ip: "192.0.2.31" }] }, /already is like that/);
  await bad("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "web-01", version: version["web-01"], name: "web-1" }, { node: "web-01", version: version["web-01"], tags: [] }] }, /twice/);
  await bad("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "web-01", version: version["web-01"], name: "web-1" }, { node: "shop", version: version.shop, ip: "192.0.2.77" }] }, /have an address/);
  assert.equal((await nodeOf(web.uid)).name, "web-01", "all of it or nothing");
  assert.deepEqual(states(await good("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "web-01", version: version["web-01"], name: "web-1", ip: "192.0.2.41", tags: ["env:prod"], place: "" }] })), ["changed"]);
  let after = await nodeOf(web.uid);
  assert.deepEqual([after.id, after.name, after.meta.manual, after.tags, after.parentId], [web.id, "web-1", { ip: "192.0.2.41", owner: "kim" }, ["env:prod"], null]);
  // Undone as a whole, unless somebody changed it since.
  const change = (await row("web-01")).id;
  assert.equal(await manage("nodes-undo", { change }, true, other), null);
  assert.deepEqual(await manage("nodes-undo", { change }), { ok: true });
  after = await nodeOf(web.uid);
  assert.deepEqual([after.name, after.meta.manual, after.tags, after.parentId], ["web-01", { ip: "192.0.2.31", owner: "kim" }, ["env:stage"], pve.id]);
  assert.equal(await manage("nodes-undo", { change }), null);
  version = await versions();
  await good("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "loose-01", version: version["loose-01"], name: "loose-1" }] });
  await db.update(nodes).set({ name: "renamed by a person" }).where(eq(nodes.uid, loose.uid));
  await assert.rejects(manage("nodes-undo", { change: (await row("loose-01")).id }));
  assert.equal((await nodeOf(loose.uid)).name, "renamed by a person");
  // Its token goes to the address of a Proxmox node, so that one is asked for, whatever was allowed.
  assert.deepEqual(states(await good("update_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "pve-01", version: version["pve-01"], ip: "192.0.2.13" }, { node: "shop", version: version.shop, tags: ["x"] }] })), ["waiting_for_approval", "changed"]);
  assert.equal((await nodeOf(pve.uid)).meta.manual.ip, "192.0.2.11");
  const [toPve] = await open();
  assert.deepEqual([toPve.before, toPve.change], [{ ip: "192.0.2.11" }, { ip: "192.0.2.13" }]);
  await db.update(nodes).set({ meta: { ...pve.meta, manual: { ip: "192.0.2.12" } } }).where(eq(nodes.uid, pve.uid));
  assert.equal(await decide({ apply: [{ id: toPve.id }] }), "changed", "somebody changed it in the meantime");
  await db.update(nodes).set({ meta: pve.meta }).where(eq(nodes.uid, pve.uid));
  assert.deepEqual(await decide({ apply: [{ id: toPve.id }] }), { ok: true });
  assert.equal((await nodeOf(pve.uid)).meta.manual.ip, "192.0.2.13");

  // Deleting goes to the archive. Undoing it brings back the place, what was below, the links and who used them.
  await allow({ delete: "direct" });
  const into = await link(service, web), out = await link(web, loose), program = "custom-" + "a".repeat(32);
  await db.update(nodes).set({ meta: { ...after.meta, software: [program], softwareSettings: { [program]: { custom: { name: "Shop" }, edgeIds: [into.id] } } } }).where(eq(nodes.uid, web.uid));
  version = await versions();
  const removal = { request_id: id(), mode: "direct", nodes: [{ node: "web-01", version: version["web-01"] }, { node: "child-01", version: version["child-01"] }] };
  assert.deepEqual(states(await good("delete_nodes", removal)), ["archived", "archived"]);
  assert.ok((await nodeOf(web.uid)).archivedAt && (await nodeOf(child.uid)).archivedAt);
  assert.deepEqual([(await nodeOf(x3.uid)).parentId, (await db.select().from(edges).where(inArray(edges.id, [into.id, out.id]))).length], [pve.id, 0]);
  assert.deepEqual(await manage("nodes-undo", { change: (await row("web-01")).id }), { ok: true });
  const back = await nodeOf(web.uid);
  assert.deepEqual([back.archivedAt, back.parentId, back.meta.softwareSettings[program].edgeIds, (await nodeOf(child.uid)).parentId, (await nodeOf(x3.uid)).parentId], [null, pve.id, [into.id], web.id, web.id]);
  assert.deepEqual((await db.select().from(edges).where(inArray(edges.id, [into.id, out.id])).orderBy(edges.id)).map(({ createdAt, ...edge }) => edge), [into, out].sort((a, b) => a.id < b.id ? -1 : 1).map(({ createdAt, ...edge }) => edge));
  // The connection gave them up and has them again. Anybody else who shares one would be suspended, so a person decides.
  assert.deepEqual((await db.select().from(mcpConnections).where(eq(mcpConnections.id, connection.id)))[0].nodeUids.sort(), [...shared, hidden.uid].sort());
  assert.deepEqual((await manage("nodes")).policy.uids, [...shared].sort());
  await assert.rejects(db.execute(sql`UPDATE auth.mcp_connections SET node_uids = array_remove(node_uids, ${hidden.uid}::uuid) WHERE id = ${connection.id}`));
  const neighbour = await connect("neighbour" + key);
  assert.deepEqual(states(await good("delete_nodes", { request_id: id(), mode: "direct", nodes: [{ node: "shop", version: (await versions()).shop }] })), ["waiting_for_approval"]);
  const [removing] = await open();
  assert.deepEqual([removing.name, removing.ends], ["shop", 1]);
  assert.deepEqual(await decide({ apply: [{ id: removing.id }] }), { ok: true });
  const suspended = async one => (await db.select().from(mcpConnections).where(eq(mcpConnections.id, one.id)))[0].suspendedAt;
  assert.ok(await suspended(neighbour) && !await suspended(connection));
  assert.deepEqual(await manage("nodes-undo", { change: (await row("shop")).id }), { ok: true });
  // What was added can go again, unless a person has put something on it.
  const rackChange = (await row("rack-9")).id, wire = await link(rack, pve);
  await assert.rejects(manage("nodes-undo", { change: rackChange }));
  await db.delete(edges).where(eq(edges.id, wire.id));
  assert.deepEqual(await manage("nodes-undo", { change: rackChange }), { ok: true });
  assert.ok((await nodeOf(rack.uid)).archivedAt && (await nodeOf(db02.uid)).archivedAt);
  assert.ok(!(await good("list_nodes")).nodes.some(node => node.name === "rack-9"));

  // Proposals: five at most, over after a week, and with what allowed them.
  await allow({ create: "propose", edit: "propose" });
  const five = [];
  for (let i = 0; i < 5; i++) five.push(await good("add_nodes", { request_id: id(), mode: "propose", nodes: [{ name: "p-" + i, type: "vm" }] }));
  assert.ok(five.every(data => states(data)[0] === "waiting_for_approval" && /under the bell/.test(data.next)));
  await bad("add_nodes", { request_id: id(), mode: "propose", nodes: [{ name: "p-6", type: "vm" }] }, /5 proposals/);
  await db.execute(sql`UPDATE inventory.ai_changes SET created_at = now() - interval '8 days' WHERE name = 'p-0'`);
  assert.deepEqual((await open()).map(one => one.name), ["p-1", "p-2", "p-3", "p-4"]);
  assert.deepEqual(states(await good("check_node_request", { request_id: five[0].request_id })), ["expired"]);
  await bad("check_node_request", { request_id: id() }, /no such request/);
  const state = await manage("nodes");
  assert.deepEqual([state.active, state.policy.create, state.nodes.length, state.history[0].items[0].name.slice(0, 2)], [true, "propose", 6, "p-"]);
  assert.equal(await manage("nodes-apply", { revision: state.revision, policy: { ...state.policy, create: "off" } }, false), null, "not from another address");
  assert.equal(await manage("nodes-apply", { revision: randomUUID(), policy: state.policy }), null);
  assert.deepEqual(await manage("nodes-apply", { revision: state.revision, policy: { ...state.policy, create: "off" } }), { ok: true });
  assert.deepEqual(await open(), [], "turned off, so nobody can approve it");
  // What somebody may allow.
  const right = { ...off, create: "direct", ip: true, uids: [web.uid], install_options: options }, there = [web.uid];
  assert.deepEqual(parseNodePolicy(right, there), right);
  assert.equal(parseNodePolicy({ ...right, install_options: { ...options, url: "https://dorack.example.com/" } }, there).install_options.url, "https://dorack.example.com");
  for (const wrong of [{ create: "off" }, { create: "yes" }, { ip: 1 }, { uids: [hidden.uid] }, { uids: "all" }, { create: "off", edit: "direct", uids: [] }, { install: "direct", install_options: { ...options, url: "" } }, { install_options: { ...options, url: "https://dorack.example.com/'; reboot" } }, { install_options: { ...options, updates: "yes" } }, { install_options: null }]) assert.equal(parseNodePolicy({ ...right, ...wrong }, there), null, JSON.stringify(wrong));

  // Agents: a command of our own, a code for one node and one time.
  const keys = generateKeyPairSync("ed25519");
  const enroll = async (code, pair = keys) => {
    const body = JSON.stringify({ code, publicKey: pair.publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64"), instance: "process-0001", version: "0.5.0", host: { name: "web-01", os: "Ubuntu 24.04" } });
    const answer = await agentRoutes.request("/enroll", { method: "POST", body, headers: { "x-dorack-signature": sign(null, Buffer.concat([Buffer.from("dorack-agent-enroll\n"), Buffer.from(body)]), pair.privateKey).toString("base64") } }, { incoming: { socket: { remoteAddress: "127.0.0.1", remotePort: 1, remoteFamily: "IPv4" } } });
    return [answer.status, await answer.json()];
  };
  const codeIn = data => /--code ([0-9A-Z-]{14})/.exec(data.nodes[0].command)[1], installing = (node, os = "linux") => ({ request_id: id(), mode: "direct", nodes: [{ node, os }] });
  await allow({ install: "direct" });
  await bad("install_agents", installing("shop"), /runs on a host/);
  await bad("install_agents", { ...installing("web-01"), nodes: [{ node: "web-01", os: "linux; reboot" }] }, /Use one of linux, windows/);
  await bad("install_agents", { ...installing("web-01"), nodes: [{ node: "web-01", os: "linux", url: "https://evil.example" }] }, /no such field/);
  const asked = installing("web-01"), one = await good("install_agents", asked);
  assert.match(one.nodes[0].command, /^curl -fsSL https:\/\/github\.com\/sdin99\/dorack\/releases\/download\/agent-v[\d.]+\/install\.sh \| sudo sh -s -- --url 'https:\/\/dorack\.example\.com' --code [0-9A-Z-]{14} --processes --updates$/);
  assert.match((await good("install_agents", installing("child-01", "windows"))).nodes[0].command, /install\.ps1\)\)\) -Url 'https:\/\/dorack\.example\.com' -Code [0-9A-Z-]{14} -Processes -Updates$/);
  // Again gives another code, and the one before is over.
  const again = await good("install_agents", asked);
  assert.notEqual(codeIn(one), codeIn(again));
  assert.equal((await enroll(codeIn(one)))[1].error, "code_unknown");
  assert.deepEqual(states(await good("check_node_request", { request_id: asked.request_id })), ["waiting_for_agent"]);
  assert.ok(!JSON.stringify(await db.execute(sql`SELECT * FROM inventory.ai_changes`)).includes(codeIn(again)), "no code is kept");
  // Without the permission, or without the connection, a code that is out is worth nothing.
  await allow({ install: "propose" });
  assert.equal((await enroll(codeIn(again)))[1].error, "code_unknown");
  await allow({ install: "direct" });
  const third = await good("install_agents", installing("web-01"));
  await allow({ install: "direct", uids: [pve.uid] });
  assert.equal((await enroll(codeIn(third)))[1].error, "code_unknown", "the node is not chosen any more");
  await allow({ install: "direct" });
  const fourth = await good("install_agents", installing("web-01")), [status, enrolled] = await enroll(codeIn(fourth));
  assert.equal(status, 200, JSON.stringify(enrolled));
  assert.ok(agentOf(web.uid));
  assert.deepEqual([(await enroll(codeIn(fourth)))[0], states(await good("check_node_request", { request_id: fourth.request_id })), (await nodeOf(web.uid)).meta.probe], [200, ["agent_connected"], { type: "system", transport: "agent" }], "the same agent may hear it twice");
  const strange = generateKeyPairSync("ed25519");
  assert.equal((await enroll(codeIn(fourth), strange))[1].error, "code_used");
  await bad("install_agents", installing("web-01"), /connected to it already/);
  assert.deepEqual((await changesFor(owner.id, () => "AI")).news[0].names, ["web-01"]);
  // A person who is at it is not disturbed. One who takes over ends the code of the AI.
  const personal = await agentsRoutes.request(`/node/${pve.uid}/enrollment`, { method: "POST" });
  assert.equal(personal.status, 201);
  await bad("install_agents", installing("pve-01"), /Somebody else is installing/);
  const taken = await good("install_agents", installing("child-01"));
  await agentsRoutes.request(`/node/${child.uid}/enrollment`, { method: "POST" });
  assert.equal((await enroll(codeIn(taken)))[1].error, "code_unknown");
  assert.equal((await db.select().from(agentEnrollments).where(eq(agentEnrollments.nodeUid, child.uid)))[0].changeId, null);

  // A connection of its own for what is left, with nodes that nobody else has.
  const late = "late" + key, host = await add("late-host", { type: "host", meta: { manual: { ip: "192.0.2.71" } } }), app = await add("late-app", { parentId: host.id }), space = await add("late-space", { type: "k8s_namespace", meta: { probe: { type: "k8s" } } }), under = await add("late-hidden", { parentId: host.id });
  const its = [host, app, space].map(node => node.uid), by = await connect(late, [...its, under.uid]), can = policy => allow({ uids: [...its].sort(), ...policy }, by), to = (action, body = {}) => manageNodes(action, { id: by.id, ...body }, owner.id, owner.cookie, true);
  const sendTo = (name, args, mode = "direct") => good(name, { request_id: id(), mode, nodes: args }, late), last = async name => (await row(name)).id;
  // Who may not see an address cannot find it out by guessing either.
  await can({ edit: "propose" });
  version = await versions(late);
  const guess = ip => ({ node: "late-host", version: version["late-host"], ip });
  assert.deepEqual([states(await sendTo("update_nodes", [guess("192.0.2.71")], "propose")), states(await sendTo("update_nodes", [guess("192.0.2.72")], "propose"))], [["waiting_for_approval"], ["waiting_for_approval"]]);
  assert.equal(await bad("update_nodes", { request_id: id(), mode: "propose", nodes: [guess("192.0.2.72"), guess("192.0.2.71")] }, /twice/, late), await bad("update_nodes", { request_id: id(), mode: "propose", nodes: [guess("192.0.2.71"), guess("192.0.2.73")] }, /twice/, late));
  assert.deepEqual(await decide({ reject: (await open()).map(one => one.id) }), { ok: true });
  // Another name is another namespace to check, so that is for a person.
  await can({ create: "direct", edit: "direct", delete: "direct", install: "direct" });
  assert.deepEqual(states(await sendTo("update_nodes", [{ node: "late-space", version: version["late-space"], name: "kube-system" }])), ["waiting_for_approval"]);
  // And so is deleting what holds something that this connection does not have.
  assert.deepEqual(states(await sendTo("delete_nodes", [{ node: "late-host", version: version["late-host"] }])), ["waiting_for_approval"]);
  assert.deepEqual([(await nodeOf(host.uid)).archivedAt, (await nodeOf(under.uid)).parentId], [null, host.id]);
  assert.deepEqual(await decide({ reject: (await open()).map(one => one.id) }), { ok: true });
  // What waits is inside what is there by now, also for the person who looks at it.
  assert.deepEqual(states(await sendTo("add_nodes", [{ name: "late-new", type: "host" }, { name: "Late-App", type: "vm", place: "late-new" }])), ["added", "waiting_for_approval"]);
  const [fresh] = await named("late-new"), [inFresh] = await open();
  mine.push(fresh.uid);
  assert.deepEqual([inFresh.change.parent, inFresh.change.parentAt], [fresh.uid, undefined]);
  // A person who asked for the agent, or has a code already, is not disturbed, not even by the same request again.
  assert.deepEqual(await decide({ apply: [{ id: inFresh.id, set: { name: "late-inner" } }], agents: true }), { ok: true });
  mine.push((await named("late-inner"))[0].uid);
  await bad("install_agents", installing("late-inner"), /Somebody else is installing/, late);
  assert.deepEqual((await open()).map(one => [one.name, one.byPerson]), [["late-inner", true]]);
  const early = installing("late-app"), lost = codeIn(await good("install_agents", early, late));
  const { code: hers } = await (await agentsRoutes.request(`/node/${app.uid}/enrollment`, { method: "POST" })).json();
  const repeated = await good("install_agents", early, late);
  assert.deepEqual([states(repeated), repeated.nodes[0].command], [["expired"], undefined]);
  assert.match(repeated.expired, /new request_id/);
  assert.equal((await enroll(lost, generateKeyPairSync("ed25519")))[1].error, "code_unknown");
  await db.execute(sql`UPDATE monitoring.agent_enrollments SET expires_at = now() - interval '1 second' WHERE node_uid = ${app.uid}`);
  assert.ok(hers);
  // One try after another is kept. A code is over with its time, and when it was turned off meanwhile.
  const tries = [installing("late-app"), installing("late-app")];
  for (const one of tries) await good("install_agents", one, late);
  assert.deepEqual([states(await good("check_node_request", { request_id: tries[0].request_id }, late)), states(await good("check_node_request", { request_id: tries[1].request_id }, late))], [["expired"], ["waiting_for_agent"]]);
  await bad("install_agents", { ...tries[0], nodes: [{ node: "late-host", os: "linux" }] }, /request_id was used/, late);
  await db.execute(sql`UPDATE monitoring.agent_enrollments SET expires_at = now() - interval '1 second' WHERE node_uid = ${app.uid}`);
  assert.deepEqual(states(await good("check_node_request", { request_id: tries[1].request_id }, late)), ["expired"]);
  const held = codeIn(await good("install_agents", installing("late-app"), late));
  for (const install of ["propose", "direct"]) { const { revision, policy } = await to("nodes"); assert.deepEqual(await to("nodes-apply", { revision, policy: { ...policy, install } }), { ok: true }); }
  assert.equal((await enroll(held, generateKeyPairSync("ed25519")))[1].error, "code_unknown", "it was turned off in between");
  // Undoing what was added: with its own changes, but not with anything that a person or somebody else has of it.
  const hides = async name => (await db.transaction(tx => inventory(tx))).privateNames.includes(name);
  for (const [what, set, clear] of [
    ["renamed", uid => db.update(nodes).set({ name: "late-other" }).where(eq(nodes.uid, uid)), uid => db.update(nodes).set({ name: "backup" }).where(eq(nodes.uid, uid))],
    ["checked", uid => db.update(nodes).set({ meta: { probe: { type: "tcp", port: 22 } } }).where(eq(nodes.uid, uid)), uid => db.update(nodes).set({ meta: {} }).where(eq(nodes.uid, uid))],
    ["described", uid => db.update(nodes).set({ meta: { manual: { owner: "kim" } } }).where(eq(nodes.uid, uid)), uid => db.update(nodes).set({ meta: { manual: {}, observed: {} } }).where(eq(nodes.uid, uid))],
    ["shared", uid => connect("more" + key, [uid]), () => db.execute(sql`UPDATE auth.mcp_connections SET revoked_at = clock_timestamp() WHERE id = ${made.at(-1)}`)]]) {
    if (what === "renamed") { await sendTo("add_nodes", [{ name: "spare", type: "vm" }]); await sendTo("update_nodes", [{ node: "spare", version: (await versions(late)).spare, name: "backup", tags: ["env:lab"] }]); mine.push((await named("backup"))[0].uid); }
    const [{ uid }] = await named("backup"), change = await last("spare"), adding = (await db.execute(sql`SELECT id FROM inventory.ai_changes WHERE node_uid = ${uid} AND kind = 'create'`))[0].id;
    assert.ok(change && await hides("backup"));
    await set(uid);
    await assert.rejects(to("nodes-undo", { change: adding }), what);
    assert.equal((await nodeOf(uid)).archivedAt, null, what);
    await clear(uid);
    if (what === "shared") { assert.deepEqual(await to("nodes-undo", { change: adding }), { ok: true }); assert.ok((await nodeOf(uid)).archivedAt && !await hides("backup"), "its name hides no runbook any more"); }
  }
  // Undoing a deletion gives nothing back to a permission that somebody changed since.
  const uidsNow = async () => [(await to("nodes")).policy.uids.includes(app.uid), (await db.select().from(mcpConnections).where(eq(mcpConnections.id, by.id)))[0].nodeUids.includes(app.uid)];
  for (const [narrowed, expected] of [[false, [true, true]], [true, [false, true]]]) {
    await sendTo("delete_nodes", [{ node: "late-app", version: (await versions(late))["late-app"] }]);
    assert.deepEqual(await uidsNow(), [false, false]);
    if (narrowed) await can({ delete: "direct", install: "direct", create: "direct", uids: [host.uid] });
    assert.deepEqual(await to("nodes-undo", { change: await last("late-app") }), { ok: true });
    assert.deepEqual(await uidsNow(), expected);
  }
  // All of it at the same time: they wait for one another, and never each for the other.
  await can({ create: "direct", edit: "direct", install: "direct" });
  await db.execute(sql`UPDATE auth.ai_links SET book_policy = ${JSON.stringify({ read: true, create: "off", edit: "off", auto: true, uids: [host.uid], exclude: [], pinned: [] })}::jsonb WHERE connection_id = ${by.id}`);
  const deadlocks = async () => { await new Promise(done => setTimeout(done, 1200)); return Number((await db.execute(sql`SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()`))[0].deadlocks); };
  const ended = await deadlocks();
  for (let round = 0; round < 12; round++) {
    await calm();
    await db.execute(sql`UPDATE auth.mcp_connections SET attempt_times = '{}' WHERE id = ${by.id}`);
    const answers = await Promise.all([callNodes(late, "install_agents", installing("late-app"), () => true), callBook(late, "search_runbooks", {}, () => true), callNodes(late, "add_nodes", { request_id: id(), mode: "direct", nodes: [{ name: `m-late-${round}`, type: "vm", place: "late-host" }] }, () => true), callBook(late, "search_runbooks", {}, () => true), callNodes(late, "install_agents", installing("late-app"), () => true)]);
    for (const answer of answers) assert.ok(answer && typeof answer === "object" && !answer.error, JSON.stringify(answer));
  }
  assert.equal(await deadlocks(), ended);

  // Stopped, revoked or paused: no tools, no codes and nothing left to approve.
  for (const [what, set] of [["revoked", sql`revoked_at = clock_timestamp()`], ["suspended", sql`suspended_at = clock_timestamp()`], ["paused", sql`approved_generation = NULL`]]) {
    const who = what + key, one = await connect(who);
    await allow({ create: "propose", install: "direct" }, one);
    await good("add_nodes", { request_id: id(), mode: "propose", nodes: [{ name: "from-" + what, type: "vm" }] }, who);
    const code = codeIn(await good("install_agents", installing("renamed by a person"), who));
    assert.ok((await open()).some(change => change.name === "from-" + what));
    await db.execute(sql`UPDATE auth.mcp_connections SET ${set} WHERE id = ${one.id}`);
    assert.deepEqual([await names(who), (await ask("list_nodes", {}, undefined, who)).data], [[], undefined], what);
    assert.equal((await enroll(code, strange))[1].error, "code_unknown", what);
    assert.ok(!(await open()).some(change => change.connection === one.id), what);
  }
  // Turned off or closed while it was at work: nothing of it stays.
  await allow({ create: "direct" });
  const total = await count();
  assert.match((await ask("add_nodes", { request_id: id(), mode: "direct", nodes: [{ name: "cut-1", type: "vm" }] }, () => false)).error, /permissions/);
  assert.equal(await count(), total);
  // What was done is on record under whoever made the connection, by the name of the app.
  const [did] = await db.execute(sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE a.via IS NOT NULL AND u.username IS NOT NULL)::int AS known FROM auth.activity a LEFT JOIN auth.users u ON u.id = a.user_id WHERE a.via IS NOT NULL AND a.action = 'node.add'`);
  assert.ok(did.n > 0 && did.n === did.known, JSON.stringify(did));
  // A day, and a minute.
  await db.execute(sql`INSERT INTO inventory.ai_changes (connection_id, request_hash, payload_hash, position, kind, state, name) SELECT ${connection.id}, 'many', '', i, 'create', 'rejected', 'many' FROM generate_series(1, 90) i`);
  await bad("add_nodes", { request_id: id(), mode: "direct", nodes: Array.from({ length: 11 }, (_, i) => ({ name: "m-" + i, type: "vm" })) }, /100 of these in 24 hours/);
  await calm();
  const quick = await Promise.all(Array.from({ length: 32 }, () => callNodes(token, "list_nodes", {}, () => true)));
  assert.equal(quick.filter(answer => /a minute/.test(answer.error ?? "")).length, 2);
  console.log("ok: what an AI may do with nodes, what waits for a person, codes for agents and undoing, with nothing of what is not shared");
} finally {
  const all = [...mine, ...(await db.select({ uid: nodes.uid }).from(nodes).where(sql`${nodes.name} LIKE 'm-%' OR ${nodes.name} LIKE 'p-%'`)).map(row => row.uid)];
  for (const uid of all) { const agent = agentOf(uid); if (agent) forget(agent.id); }
  if (made.length) for (const id of made) {
    await db.execute(sql`DELETE FROM inventory.ai_changes WHERE connection_id = ${id}`);
    for (const table of ["ai_book_calls", "ai_links"]) await db.execute(sql`DELETE FROM ${sql.raw("auth." + table)} WHERE connection_id = ${id}`);
    await db.delete(mcpConnections).where(eq(mcpConnections.id, id));
  }
  if (all.length) {
    await db.delete(agents).where(inArray(agents.nodeUid, all));
    await db.execute(sql`DELETE FROM inventory.edges WHERE meta->>'note' = 'kept'`);
    await db.delete(nodes).where(inArray(nodes.uid, all));
  }
  if (people.length) { await db.delete(sessions).where(inArray(sessions.userId, people)); await db.delete(users).where(inArray(users.id, people)); }
}
process.exit(0);
