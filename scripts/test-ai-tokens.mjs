// Connections by address and token, on the address of the management page and on the MCP
// domain. Run by scripts/run-tests.mjs in api/, on a database of its own.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { request } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import postgres from "postgres";

assert.equal(process.env.SUMMARY_TEST, "disposable");
assert.equal(process.env.POSTGRES_HOST, "postgres");
assert.equal(process.env.POSTGRES_DB, "summary_c1_test");
const sql = postgres({ host: "postgres", user: "lab", database: "summary_c1_test", password: process.env.POSTGRES_PASSWORD });
const random = () => randomBytes(32).toString("base64url"), password = random(), secret = random(), DAY = 86_400_000, mcp = "mcp.example.com";

/** A Dorack of its own with these settings, which asks and is asked at this address. */
async function dorack(port, host, settings = {}) {
  const child = spawn(process.execPath, ["dist/server.js"], { stdio: "ignore", env: { ...process.env, PORT: String(port), DORACK_ADMIN_PASSWORD: password, DORACK_AUTH_SECRET: secret, ...settings } });
  let cookie = "";
  const call = (path, { method, body, headers = {} } = {}, at = host) => new Promise((done, fail) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    const req = request({ hostname: "127.0.0.1", port, path, method: method ?? (text ? "POST" : "GET"), headers: { host: at, ...(text && { "content-type": "application/json" }), ...headers } },
      res => { let all = ""; res.on("data", part => { all += part; }); res.on("end", () => { let parsed = all; try { parsed = JSON.parse(all); } catch { /* a page */ } done({ status: res.statusCode, headers: res.headers, body: parsed }); }); });
    req.on("error", fail); req.end(text);
  });
  const me = {
    child, call,
    async admin(path, body, status = 200) {
      const keys = path.startsWith("/api/summary-keys"), answer = await call(keys ? path : "/api/ai" + path, { body, headers: { cookie, origin: `${host.startsWith("localhost") ? "http" : "https"}://${host}`, "x-dorack-ui": keys ? "summary-keys" : "ai" } });
      assert.equal(answer.status, status, `${path}: ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`);
      return answer.body;
    },
    async rpc(token, method, params = {}, { status = 200, at = host, path = "/mcp", headers = {} } = {}) {
      const answer = await call(path, { body: { jsonrpc: "2.0", id: 1, method, params }, headers: { ...(token && { authorization: "Bearer " + token }), ...headers } }, at);
      assert.equal(answer.status, status, `${method} at ${at}${path}: ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`);
      return answer;
    },
    tools: async (token, more) => (await me.rpc(token, "tools/list", {}, more)).body.result.tools.map(tool => tool.name),
    async use(token, name, args = {}, more) { const { result } = (await me.rpc(token, "tools/call", { name, arguments: args }, more)).body; assert.ok(!result.isError, JSON.stringify(result)); return result.structuredContent; },
    row: async id => (await me.admin("")).rows.find(row => row.id === id),
    stop: () => new Promise(done => { child.on("close", done); child.kill("SIGKILL"); }),
  };
  for (let i = 0; !await call("/api/health").then(r => r.status === 200, () => false); i++) { if (i === 150 || child.exitCode !== null) throw new Error("The server did not start."); await wait(100); }
  cookie = (await call("/api/auth/login", { body: { username: "lab", password } })).headers["set-cookie"][0].split(";")[0];
  return me;
}
const running = [], start = async (...args) => { const one = await dorack(...args); running.push(one); return one; };
try {
  const page = "dorack.example.com", d = await start(3001, page, { DORACK_COOKIE_SECURE: "true", DORACK_TRUSTED_PROXIES: "127.0.0.1" });
  const probe = { type: "system", transport: "agent" };
  const [a, b, c] = (await sql`INSERT INTO inventory.nodes (id, type, name, meta) VALUES ('tok-a', 'vm', 'media-01', ${sql.json({ probe })}), ('tok-b', 'vm', 'plain-01', '{}'), ('tok-c', 'vm', 'hidden-01', ${sql.json({ probe })}) RETURNING uid`).map(row => row.uid);
  const want = { name: " Cursor at work ", app: "cursor", days: 30, uids: [a, b], usage: true, events: true, zone: "Asia/Seoul", password };

  // Closed like an address that is not there, until there is a token.
  for (const method of ["GET", "POST"]) assert.equal((await d.call("/mcp", { method })).status, 404);
  const before = await d.admin("");
  assert.deepEqual([before.tokens, before.endpoint, before.rows], [true, null, []]);
  for (const wrong of [{ days: 31 }, { days: 365 }, { days: "30" }, { name: " " }, { name: "x".repeat(61) }, { name: "a\nb" }, { app: "toString" }, { uids: [] }, { uids: [a, a] }, { uids: ["x"] }, { usage: undefined }, { id: a }]) await d.admin("/token", { ...want, ...wrong }, 400);
  assert.equal((await d.admin("/token", { ...want, password: "wrong" }, 403)).error, "reauth");
  await d.admin("/token", { ...want, uids: [a, "00000000-0000-4000-8000-000000000000"] }, 409);
  assert.equal((await d.call("/mcp", { body: {} })).status, 404);
  console.log("ok: no address without a token, and none without the password");

  const { id, token, watched } = await d.admin("/token", want);
  assert.match(token, /^dorack_token_[\w-]{43}$/); assert.equal(watched, 1);
  const [{ everything }] = await sql`SELECT row_to_json(l)::text || row_to_json(g)::text AS everything FROM auth.ai_links l JOIN auth.mcp_connections g ON g.id = l.connection_id WHERE g.id = ${id}`;
  assert.ok(!everything.includes(token) && !everything.includes(token.slice(13)) && !everything.includes(createHash("sha256").update(token).digest("hex")));
  const fresh = await d.row(id);
  assert.deepEqual([fresh.name, fresh.app, fresh.client, fresh.seen, fresh.seenFrom, fresh.last, fresh.monitoringOn, fresh.paused, fresh.pending], ["Cursor at work", "Cursor at work", "cursor", null, null, null, true, false, false]);
  assert.ok(Math.abs(Date.parse(fresh.expires) - Date.now() - 30 * DAY) < 60_000);

  // Whoever has no token learns only that there is one to have. Nothing of a sign-in, which some apps would prefer to their token.
  assert.equal((await d.rpc(null, "tools/list", {}, { status: 401 })).headers["www-authenticate"], "Bearer");
  for (const wrong of [token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"), "dorack_ai_" + random(), token + "x"]) assert.equal((await d.rpc(wrong, "tools/list", {}, { status: 401 })).headers["www-authenticate"], 'Bearer error="invalid_token"');
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/token"]) assert.equal((await d.call(path, { method: path.startsWith("/oauth") ? "POST" : "GET" })).status, 404, path);
  for (const headers of [{ origin: "https://" + page }, { cookie: "a=b" }, { "x-api-key": token }]) await d.rpc(token, "tools/list", {}, { status: 403, headers });
  await d.rpc(token, "tools/list", {}, { status: 404, path: "/mcp?token=" + token });
  await d.rpc(token, "tools/list", {}, { status: 404, path: "/mcp/runbooks" });
  assert.equal((await d.row(id)).seen, null);
  const get = await d.call("/mcp", { headers: { authorization: "Bearer " + token } });
  assert.deepEqual([get.status, get.headers.allow], [405, "POST"]);
  for (const path of ["/api/inventory", "/api/ai", "/api/v1/status-summary"]) assert.notEqual((await d.call(path, { headers: { authorization: "Bearer " + token } })).status, 200, path);

  const hello = await d.rpc(token, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "x", version: "1" } }, { headers: { "x-forwarded-for": "198.51.100.7" } });
  assert.equal(hello.headers["cache-control"], "no-store");
  const first = await d.row(id);
  assert.ok(first.seen && !first.last); assert.equal(first.seenFrom, "198.51.100.7");
  const reading = ["get_status_summary", "list_servers", "get_usage_history", "list_events", "get_report"];
  assert.deepEqual(await d.tools(token), reading);
  const servers = JSON.stringify(await d.use(token, "list_servers"));
  assert.ok(servers.includes("media-01") && !servers.includes("plain-01") && !servers.includes("hidden-01"));
  assert.equal(Object.values(await d.use(token, "get_status_summary")).reduce((sum, count) => sum + count, 0), 2);
  assert.ok((await d.row(id)).last);
  console.log("ok: only the hash is kept, and the address answers nobody else");

  // Counts alone, when nothing else was asked for.
  const counts = await d.admin("/token", { ...want, name: "n8n", app: "n8n", days: 7, usage: false, events: false });
  assert.deepEqual([counts.watched, await d.tools(counts.token), (await d.row(counts.id)).monitoringOn], [0, ["get_status_summary"], false]);
  const none = await d.admin("/token", { ...want, name: "Only plain", app: "other", days: 90, uids: [b] });
  assert.deepEqual([none.watched, await d.tools(none.token)], [0, ["get_status_summary"]]);
  for (const one of [counts, none]) await d.admin("/revoke", { id: one.id });
  await d.rpc(none.token, "tools/list", {}, { status: 401 });

  // More rights on the page that it is used at, by its name.
  const nodes = await d.admin("/nodes", { id }), policy = { create: "propose", edit: "off", delete: "off", install: "off", ip: false, uids: [a], install_options: { url: "", docker: false, processes: false, updates: false } };
  await d.admin("/nodes-apply", { id, revision: nodes.revision, policy, password });
  const asked = await d.use(token, "add_nodes", { request_id: "token-request-1", mode: "propose", nodes: [{ name: "by-token", type: "vm" }] });
  assert.equal(asked.nodes[0].state, "waiting_for_approval");
  const { open } = await d.admin("/changes");
  assert.deepEqual(open.map(one => [one.app, one.name]), [["Cursor at work", "by-token"]]);
  await d.admin("/decide", { apply: [{ id: open[0].id }], reject: [] });
  await wait(200);
  assert.deepEqual([...await sql`SELECT action, target, via FROM auth.activity WHERE action IN ('node.add', 'settings.ai-token', 'settings.ai-rights') ORDER BY position`].map(row => Object.values(row)),
    [["settings.ai-token", "Cursor at work", null], ["settings.ai-token", "n8n", null], ["settings.ai-token", "Only plain", null], ["settings.ai-rights", "Cursor at work", null], ["node.add", "by-token", "Cursor at work"]]);

  // Another token has the same rights, and the one before is over.
  await d.admin("/token-renew", { id, days: 90 }, 403);
  await d.admin("/token-renew", { id, days: 60, password }, 400);
  const second = (await d.admin("/token-renew", { id, days: 90, password })).token, all = [...reading, "list_nodes", "add_nodes", "check_node_request"];
  await d.rpc(token, "tools/list", {}, { status: 401 });
  const renewed = await d.row(id);
  assert.deepEqual([renewed.seen, renewed.nodesOn, renewed.monitoringOn], [null, true, true]);
  assert.ok(Math.abs(Date.parse(renewed.expires) - Date.now() - 90 * DAY) < 60_000);
  assert.deepEqual(await d.tools(second), all);
  console.log("ok: rights, requests and records by name, and a new token for the old one");

  // A stop can be taken back with the password. The same token works again, until the same day.
  await d.admin("/token-resume", { id, password }, 409);
  await d.admin("/pause", { id });
  await d.rpc(second, "tools/list", {}, { status: 401 });
  assert.equal((await d.row(id)).paused, true);
  await d.admin("/token-resume", { id, password: "wrong" }, 403);
  await d.admin("/token-resume", { id, password });
  assert.deepEqual([await d.tools(second), (await d.row(id)).expires], [all, renewed.expires]);
  await d.admin("/api/summary-keys/pause", { confirm: true });
  await d.rpc(second, "tools/list", {}, { status: 401 });
  const stopped = await d.admin("");
  assert.ok(stopped.locked && stopped.rows.find(row => row.id === id).paused);
  for (const [path, body] of [["/token", want], ["/token-renew", { id, days: 30, password }], ["/token-resume", { id, password }]]) await d.admin(path, body, 409);
  await d.admin("/unlock", { generation: stopped.generation, password });
  await d.rpc(second, "tools/list", {}, { status: 401 });
  await d.admin("/token-resume", { id, password });
  assert.deepEqual(await d.tools(second), all);

  // Nothing else can make it last longer, and not a sign-in that it is not.
  for (const change of [sql`expires_at = expires_at + interval '1 day'`, sql`issued_at = clock_timestamp(), expires_at = clock_timestamp() + interval '91 days'`, sql`issued_at = issued_at - interval '1 day'`]) await assert.rejects(sql`UPDATE auth.mcp_connections SET ${change} WHERE id = ${id}`);
  const [old] = await sql`INSERT INTO auth.mcp_connections (issuer_id, peer_hash, scope, policy_version, node_uids, expires_at) SELECT issuer_id, ${"f".repeat(64)}, scope, policy_version, node_uids, clock_timestamp() + interval '1 day' FROM auth.mcp_connections WHERE id = ${id} RETURNING id`;
  await sql`INSERT INTO auth.ai_links (connection_id, client_id, redirect_uri, challenge, deadline, revision, generation, books) VALUES (${old.id}, 'c', 'http://127.0.0.1:4000/', 'c', now(), 1, 0, true)`;
  await assert.rejects(sql`UPDATE auth.mcp_connections SET issued_at = clock_timestamp(), expires_at = clock_timestamp() + interval '2 days' WHERE id = ${old.id}`, /immutable/);
  await d.admin("/token-renew", { id: old.id, days: 30, password }, 409);
  assert.equal((await d.row(old.id)).name, null);

  // It is over on its day. The last one closes the address, and a new token opens it.
  await sql`UPDATE auth.ai_links SET access_until = clock_timestamp() WHERE connection_id = ${id}`;
  assert.equal((await d.rpc(second, "tools/list", {}, { status: 404 })).headers["www-authenticate"], undefined);
  const third = (await d.admin("/token-renew", { id, days: 7, password })).token;
  assert.deepEqual(await d.tools(third), all);
  console.log("ok: stop, emergency stop, allowing again, the end and nothing past it");
  await d.stop();

  // With the MCP domain as well, both addresses take the same token, and a sign-in is offered only there.
  const ui = "admin.example.com", both = await start(3002, ui, { DORACK_COOKIE_SECURE: "true", DORACK_SUMMARY_API_ENABLED: "true", DORACK_SUMMARY_HOST: mcp, DORACK_SUMMARY_TRUSTED_PROXY_IP: "127.0.0.1", DORACK_MCP_UI_ORIGIN: "https://" + ui });
  const there = { at: mcp, headers: { "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.9" } };
  assert.equal((await both.admin("")).endpoint, `https://${mcp}/mcp`);
  for (const path of ["/mcp", "/mcp/runbooks"]) assert.deepEqual(await both.tools(third, { ...there, path }), all);
  assert.equal((await both.row(id)).seenFrom, "203.0.113.9");
  assert.deepEqual(await both.tools(third), all);
  // Nobody listed this proxy, so nobody knows where it comes from.
  await both.rpc(third, "tools/list", {}, { headers: { "x-forwarded-for": "198.51.100.9" } });
  assert.equal((await both.row(id)).seenFrom, null);
  assert.match((await both.rpc(null, "tools/list", {}, { ...there, status: 401 })).headers["www-authenticate"], /resource_metadata="https:\/\/mcp\.example\.com/);
  assert.equal((await both.rpc(null, "tools/list", {}, { status: 401 })).headers["www-authenticate"], "Bearer");
  const rights = await both.admin("/nodes", { id });
  await both.admin("/nodes-off", { id, revision: rights.revision });
  assert.deepEqual(await both.tools(third, there), reading);
  await both.stop();

  // Without HTTPS there are no tokens, except within this computer.
  const plain = await start(3003, page, { DORACK_COOKIE_SECURE: "false" });
  assert.equal((await plain.admin("")).tokens, false);
  await plain.admin("/token", want, 409);
  await plain.rpc(third, "tools/list", {}, { status: 404 });
  assert.deepEqual(await plain.tools(third, { at: "localhost:3003" }), reading);
  await plain.rpc(third, "tools/list", {}, { status: 404, at: "localhost.example.com" });
  await plain.stop();
  const local = await start(3004, "localhost:3004", { DORACK_COOKIE_SECURE: "false" });
  const here = await local.admin("/token", { ...want, name: "이 PC", app: "code", days: 7 });
  assert.deepEqual([await local.tools(here.token), (await local.row(here.id)).app], [reading, "이 PC"]);

  // Whoever made them is no administrator any more.
  await sql`UPDATE auth.users SET suspended_at = clock_timestamp(), member_hash = password_hash, password_hash = '!'`;
  for (const token of [here.token, third]) await local.rpc(token, "tools/list", {}, { status: 404 });
  console.log("ok: both addresses, HTTPS only, and the account behind it");
} finally {
  for (const one of running) one.child.kill("SIGKILL");
  await sql.end();
}
