// The check of an MCP server against small servers of every generation, and
// the ones it can meet by mistake. Needs a built api/dist.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mcpAdapter } from "../api/dist/health/adapters/mcp.js";
import { mcpNode } from "../api/dist/lib/custom-software.js";
import { mcpUrl, validMcp } from "../api/dist/lib/mcp-servers.js";

const servers = [];
async function serve(handle) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    const body = text ? JSON.parse(text) : undefined;
    seen.push({ verb: req.method, url: req.url, headers: req.headers, body });
    await handle({ req, res, body, send: (status, value, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(value === undefined ? undefined : typeof value === "string" ? value : JSON.stringify(value));
    } });
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  servers.push(server);
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, seen };
}
async function check(url, timeoutMs = 3000) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  const { latencyMs, ...result } = await mcpAdapter.probe({ type: "mcp", url }, { signal: stop.signal, timeoutMs });
  clearTimeout(timer);
  assert.ok(result.status === "unknown" || Number.isInteger(latencyMs));
  return JSON.parse(JSON.stringify(result));
}
const answer = (id, result) => ({ jsonrpc: "2.0", id, result });
const refuse = (id, code, message, data) => ({ jsonrpc: "2.0", id, error: { code, message, data } });
const tools = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ name: "tool_" + (from + i), inputSchema: { type: "object" } }));
const methods = seen => seen.map(s => s.verb + (s.body ? " " + s.body.method : ""));

// The current specification, in JSON and as a stream, with pages of tools.
for (const stream of [false, true]) {
  const { url, seen } = await serve(({ res, body, send }) => {
    const result = body.method === "server/discover"
      ? { resultType: "complete", supportedVersions: ["2026-07-28", "2025-11-25"], capabilities: { tools: {} },
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "docs", version: "2.4.1" } } }
      : body.params.cursor === undefined ? { tools: tools(7), nextCursor: "" }
      : body.params.cursor === "" ? { tools: tools(4, 7), nextCursor: "last" } : { tools: tools(1, 11) };
    if (!stream) return send(200, answer(body.id, result));
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    res.write(": hello\r\n\r\nevent: message\r\ndata: " + JSON.stringify({ jsonrpc: "2.0", method: "notifications/message" }) + "\r\n\r\n");
    const text = JSON.stringify(answer(body.id, result));
    res.write("data: " + text.slice(0, 40));
    // The stream stays open: only the answer ends the wait.
    setTimeout(() => res.write(text.slice(40) + "\n\n"), 20);
  });
  assert.deepEqual(await check(url), { status: "ok", message: "connected",
    observed: { mcp: { transport: "http", spec: "2026-07-28", version: "2.4.1", tools: 12 } } });
  assert.deepEqual(methods(seen), ["POST server/discover", ...Array(3).fill("POST tools/list")]);
  for (const { headers, body } of seen) {
    assert.equal(headers["mcp-method"], body.method);
    assert.equal(headers["mcp-protocol-version"], "2026-07-28");
    assert.equal(headers.accept, "application/json, text/event-stream");
    const meta = body.params._meta;
    assert.equal(meta["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
    assert.deepEqual(meta["io.modelcontextprotocol/clientCapabilities"], {});
    assert.equal(meta["io.modelcontextprotocol/clientInfo"].name, "Dorack");
    assert.equal(headers.authorization, undefined);
  }
}

// One that starts with initialize and keeps a session. It is not asked the new
// way twice, and its session is ended.
{
  const { url, seen } = await serve(({ req, body, send }) => {
    if (req.method === "DELETE") return send(204);
    if (body.method === "initialize") return send(200, answer(body.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} },
      serverInfo: { name: "notify", version: "v1" } }), { "Mcp-Session-Id": "session-1" });
    if (req.headers["mcp-session-id"] !== "session-1") return send(400, "Bad Request: no session");
    if (body.method === "notifications/initialized") return send(202);
    send(200, answer(body.id, { tools: tools(4) }));
  });
  const expected = { status: "ok", message: "connected",
    observed: { mcp: { transport: "http", spec: "2025-06-18", version: "v1", tools: 4 } } };
  assert.deepEqual(await check(url), expected);
  await new Promise(done => setTimeout(done, 100));
  const session = ["POST initialize", "POST notifications/initialized", "POST tools/list", "DELETE"];
  assert.deepEqual(methods(seen), ["POST server/discover", ...session]);
  assert.equal(seen[3].headers["mcp-protocol-version"], "2025-06-18");
  assert.equal(seen[4].headers["mcp-session-id"], "session-1");
  seen.length = 0;
  assert.deepEqual(await check(url), expected);
  await new Promise(done => setTimeout(done, 100));
  assert.deepEqual(methods(seen), session);
}

// One that never answers a method it does not know.
{
  const { url } = await serve(({ body, send }) => {
    if (body.method === "server/discover") return;
    send(body.id ? 200 : 202, body.id && answer(body.id, body.method === "initialize"
      ? { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "prompts" } } : {}));
  });
  assert.deepEqual(await check(url, 900), { status: "ok", message: "connected",
    observed: { mcp: { transport: "http", spec: "2025-11-25", tools: 0 } } });
}

// The oldest: requests to one address, answers over another connection.
{
  let stream;
  const { url, seen } = await serve(({ req, res, body, send }) => {
    if (req.method === "GET" && req.url === "/mcp") {
      stream = res.writeHead(200, { "Content-Type": "text/event-stream" });
      return void res.write("event: endpoint\ndata: /messages?session=1\n\n");
    }
    if (req.url !== "/messages?session=1") return send(405);
    send(202);
    if (body.id === undefined) return;
    stream.write("event: message\ndata: " + JSON.stringify(answer(body.id, body.method === "initialize"
      ? { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "old", version: "0.3" } }
      : { tools: tools(3) })) + "\n\n");
  });
  assert.deepEqual(await check(url), { status: "ok", message: "connected",
    observed: { mcp: { transport: "sse", spec: "2024-11-05", version: "0.3", tools: 3 } } });
  assert.ok(methods(seen).includes("GET"));
}
// It must not be sent to somebody else's address.
{
  let asked = 0;
  const other = await serve(({ send }) => { asked++; send(202); });
  const { url } = await serve(({ req, res, send }) => {
    if (req.method !== "GET") return send(404);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("event: endpoint\ndata: " + other.url + "\n\n");
  });
  assert.deepEqual(await check(url), { status: "err", message: "no MCP server at this address" });
  assert.equal(asked, 0);
}

// A login at the door, or only before the tools.
{
  const { url, seen } = await serve(({ send }) => send(401, "", { "WWW-Authenticate": "Bearer" }));
  assert.deepEqual(await check(url), { status: "ok", message: "login required", observed: { mcp: { auth: true } } });
  assert.equal(seen.length, 1);
  const inner = await serve(({ body, send }) => body.method === "tools/list" ? send(401) : send(200, answer(body.id, {
    supportedVersions: ["2026-07-28"], capabilities: { tools: {} } })));
  assert.deepEqual(await check(inner.url), { status: "ok", message: "login required", observed: { mcp: { transport: "http", spec: "2026-07-28", auth: true } } });
}

// What is not an MCP server, or not a working one.
const page = "<!doctype html><title>Hello</title>";
for (const [handle, expected, timeoutMs] of [
  [({ send }) => send(200, page, { "Content-Type": "text/html" }), "no MCP server at this address"],
  [({ req, send }) => send(req.method === "GET" ? 200 : 405, page, { "Content-Type": "text/html" }), "no MCP server at this address"],
  [({ send }) => send(404, page), "no MCP server at this address"],
  [({ send }) => send(400, page), "HTTP 400"],
  [({ send }) => send(403, "{}"), "HTTP 403"],
  [({ send }) => send(503, "{}"), "HTTP 503"],
  [({ send }) => send(307, "", { Location: "/mcp/" }), "redirected (HTTP 307)"],
  [({ body, send }) => send(200, refuse(body.id, -32603, "no")), "MCP error -32603"],
  [() => {}, "timeout after 400ms", 400],
]) {
  const { url } = await serve(handle);
  assert.deepEqual(await check(url, timeoutMs), { status: "err", message: expected });
}
{
  const { url } = await serve(({ body, send }) => body.method === "tools/list" ? send(200, refuse(body.id, -32603, "no"))
    : send(200, answer(body.id, { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } })));
  assert.deepEqual(await check(url), { status: "warn", message: "tools could not be listed" });
}
servers.at(-1).closeAllConnections();
await new Promise(done => servers.at(-1).close(done));
assert.equal((await check(`http://127.0.0.1:${servers[0].address().port + 0}/mcp`)).status, "ok");
assert.equal((await mcpAdapter.probe({ type: "mcp" }, { signal: new AbortController().signal, timeoutMs: 100 })).status, "unknown");

// An address without a login, exactly as typed.
assert.equal(mcpUrl(" https://mcp.example.com/mcp/ "), "https://mcp.example.com/mcp/");
for (const url of ["", undefined, "mcp.example.com", "ftp://example.com", "https://a:b@example.com/mcp", "https://example.com/mcp?key=1", "https://example.com/#a"]) {
  assert.equal(mcpUrl(url), undefined);
}
for (const mcp of [{ transport: "http" }, { transport: "stdio", client: "Claude Desktop", tools: 8 },
  { transport: "sse", made: "Python · FastMCP", repo: "git@example.com:tools/docs.git", tools: 0 }]) assert.ok(validMcp(mcp));
for (const mcp of [null, {}, { transport: "tcp" }, { transport: "http", tools: -1 }, { transport: "http", tools: "4" },
  { transport: "http", made: " x" }, { transport: "http", token: "x" }, { transport: "http", repo: "https://me:key@example.com/a" }]) assert.ok(!validMcp(mcp));

// Which nodes the map shows as an MCP server.
const id = "custom-" + "a".repeat(32), mcp = { transport: "http", tools: 4 };
const meta = { software: [id], softwareSettings: { [id]: { custom: { name: "Docs", version: "", icon: "plug", mcp } } } };
assert.deepEqual(mcpNode(meta), { tools: 4 });
assert.deepEqual(mcpNode({ ...meta, observed: { software: { [id]: { mcp: { tools: 12 } } } } }), { tools: 12 });
assert.equal(mcpNode({ ...meta, software: [id, "nginx"] }), undefined);
assert.equal(mcpNode({ software: ["nginx"] }), undefined);
assert.deepEqual(mcpNode({ probe: { type: "mcp" }, observed: { mcp: { tools: 26 } } }), { tools: 26 });
assert.equal(mcpNode({ probe: { type: "http" }, observed: { mcp: { tools: 26 } } }), undefined);
assert.equal(mcpNode(null), undefined);

for (const server of servers) { server.closeAllConnections(); server.close(); }
console.log("ok: MCP servers of each generation, logins, other programs, addresses and what is kept");
