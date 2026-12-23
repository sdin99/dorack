// The only inputs are generated credentials and the port of a loopback lab.
// Test failures must never include a response body or a private key.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmdirSync } from "node:fs";
import { createServer as httpsServer } from "node:https";
import { createServer as socketServer } from "node:net";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { randomBytes } from "node:crypto";

const tool = JSON.parse(readFileSync(new URL("tool.json", import.meta.url)));
const args = { name: "get_status_summary", arguments: {} };
const protocol = "io.modelcontextprotocol/protocolVersion";
const meta = { [protocol]: "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "lab", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {} };
const counts = n => ({ ok: 0, warn: 0, err: 0, unknown: 0, unmonitored: n, maintenance: 0 });
const marker = "PRIVATE_TEST_MARKER";
const executable = "/usr/local/bin/dorack-mcp-lab";
const sessionPath = "/internal/mcp/v1/session";
const summaryPath = "/internal/mcp/v1/status-summary";
const problem = message => { console.error("Rust check:", message); throw Error(message); };
const check = (ok, message) => { if (!ok) problem(message); };
async function bounded(promise, ms = 8500) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Rust client deadline")), ms);
    })]);
  } finally { clearTimeout(timer); }
}

async function connect(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function withClient({ port, ca, cert, key, legacy, proxy }, fn) {
  const cwd = mkdtempSync("/tmp/mcp-");
  const pipe = socketServer(socket => {
    pipe.close();
    socket.end(JSON.stringify({ port, ca, cert, key }));
  });
  pipe.listen(cwd + "/identity.sock");
  await once(pipe, "listening");
  const child = spawn(executable, [], { cwd, env: {
    HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy,
    ALL_PROXY: proxy, DORACK_MOCK: "suite", RUST_LOG: "trace",
  } });
  try {
    await exerciseDevice(child,legacy,fn);
  } finally {
    if (pipe.listening) pipe.close();
    rmdirSync(cwd);
  }
}

export async function exerciseDevice(child,legacy,fn,inspect) {
  const exited = once(child, "close");
  let stderr = false, id = 0, ended = false;
  child.stderr.on("data", () => { stderr = true; });
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  function write(method, params = {}, notification = false, edit = s => s) {
    const frame = { jsonrpc: "2.0", method, params: legacy ? params : { _meta: meta, ...params } };
    if (!notification) frame.id = ++id;
    child.stdin.write(edit(JSON.stringify(frame)) + "\n");
    return id;
  }
  async function receive() {
    const { value, done } = await bounded(output.next());
    check(!done && !/dorack_mcp_|BEGIN |example\.com|127\.0\.0\.1|PRIVATE_TEST_MARKER|transport-marker/.test(value),
      "unexpected stdout or premature exit");
    let r;
    inspect?.(value);
    try { r = JSON.parse(value); } catch { problem("non-protocol stdout"); }
    check(r.jsonrpc === "2.0", "protocol");
    return r;
  }
  async function request(method, params, edit) {
    const sent = write(method, params, false, edit);
    const response = await receive();
    assert.equal(response.id, sent);
    return response;
  }
  async function close() {
    child.stdin.end();
    const [code] = await bounded(exited, 3000);
    ended = true;
    assert.equal(code, 0);
    check((await output.next()).done && !stderr, "late stdout or unexpected stderr");
  }
  try {
    const info = legacy ? await request("initialize", { capabilities: {}, protocolVersion: "2025-11-25",
      clientInfo: { name: "lab", version: "1" } }) : await request("server/discover");
    if (legacy) write("notifications/initialized", {}, true);
    assert.deepEqual(info.result.capabilities, { tools: {} });
    assert.deepEqual((await request("tools/list")).result.tools, [tool]);
    const proc = "/proc/" + child.pid;
    const command=inspect ? "/usr/local/bin/dorack-proof\0first-read\0" : executable+"\0";
    check(readFileSync(proc + "/cmdline", "utf8") === command, "unexpected process arguments");
    const env=readFileSync(proc + "/environ", "utf8");
    if(inspect) assert.equal(env.length,0);
    check(!/PRIVATE KEY|dorack_mcp_|POSTGRES|DORACK_AUTH_SECRET/.test(env),
      "credential in environment");
    await fn({ write, request, receive, close, call: () => request("tools/call", args) });
    if (!ended) await close();
  } finally {
    if (!ended && child.exitCode === null) child.kill();
  }
}

function success(msg, n) {
  const r = msg.result;
  check(r && !r.isError && r.content?.length === 1 && r.content[0].type === "text", "expected success");
  assert.deepEqual(r.structuredContent, counts(n));
  assert.deepEqual(JSON.parse(r.content[0].text), counts(n));
  // The modern protocol carries a completion discriminator on the envelope.
  check(Object.keys(r).every(k => ["content","structuredContent","isError","resultType"].includes(k))
    && (!Object.hasOwn(r, "resultType") || r.resultType === "complete"), "unexpected result fields");
}
export function unavailable(msg) {
  const r = msg.result;
  check(r?.isError && !r.structuredContent && r.content?.length === 1 &&
    r.content[0].type === "text" && r.content[0].text === "Unavailable", "expected sanitized error");
}

async function pair(c, n) {
  const ids = [c.write("tools/call", args), c.write("tools/call", args)];
  const replies = [await c.receive(), await c.receive()];
  assert.deepEqual(replies.map(r => r.id).sort((a,b) => a-b), ids);
  for (const r of replies) success(r, n);
}

// A separate, authenticated test double supplies malformed responses and
// short relative lifetimes. No fault injection options in the executable.
async function faults(pki, proxy, waitFor) {
  let n = 0, issues = 0, mode = "normal", body = "", bad = false, closed = 0, bearer;
  const serve = identity => httpsServer({
    ...identity, ca: pki.clientCa, requestCert: true, rejectUnauthorized: true, minVersion: "TLSv1.3",
  }, (req, res) => {
    if (!req.socket.authorized || req.socket.isSessionReused()) bad = true;
    res.setHeader("content-type", "application/json");
    if (req.url === sessionPath && req.method === "POST") {
      issues++;
      if (req.headers.authorization) bad = true;
      bearer = "dorack_mcp_" + randomBytes(32).toString("base64url");
      const session = { token: bearer, expiresInMs: mode === "brief" ? 3200 : 60000,
        count: 3, revision: 1, generation: 0 };
      if (mode === "badSession") session.token = marker;
      res.end(JSON.stringify(session));
      return;
    }
    if (req.url !== summaryPath || req.method !== "GET" || req.headers.authorization !== "Bearer " + bearer) bad = true;
    n++;
    if (mode === "hold") {
      res.once("close", () => { closed++; });
      return;
    }
    if (mode === "redirect") {
      res.writeHead(307, { location: proxy + "/redirect" });
      res.end(marker);
    } else if (mode === "error") {
      res.writeHead(503);
      res.end(marker);
    } else if (mode === "badBody") {
      res.end(body);
    } else {
      res.end(JSON.stringify(counts(3)));
    }
  });
  const config = { ...pki.rustOne, ca: pki.serverCa, proxy };
  console.log("test: B3 wrong server name, IP-only SAN and untrusted issuer");
  for (const [identity, ca] of [[pki.wrongName, pki.serverCa], [pki.wrongIp, pki.serverCa],
    [pki.server, pki.alternateCa]]) {
    const server = serve(identity);
    try {
      await withClient({ ...config, ca, port: await connect(server) }, async c => unavailable(await c.call()));
      assert.equal(issues, 0);
    } finally { server.close(); }
  }
  const server = serve(pki.server);
  try {
    config.port = await connect(server);
    const good = JSON.stringify(counts(3));
    console.log("test: B2 invalid output, redirect, upstream error, no retry");
    await withClient(config, async c => {
      mode = "badSession";
      unavailable(await c.call());
      assert.equal(n, 0);
      mode = "badBody";
      for (body of [
        JSON.stringify(counts(2)), JSON.stringify(counts(10001)), JSON.stringify(counts(4)),
        good.replace('"ok":0', '"ok":0,"ok":0'), good.replace('"ok":0,', ""),
        good.replace('"ok":0','"ok":-1'), good.replace('"ok":0','"ok":0.1'),
        JSON.stringify({ ...counts(3), private: marker }), good.slice(0,-1), good + " ".repeat(1024),
      ]) {
        const old = n;
        unavailable(await c.call());
        assert.equal(n, old + 1);
      }
      for (mode of ["redirect", "error"]) {
        const old = n;
        unavailable(await c.call());
        assert.equal(n, old + 1);
      }
      mode = "normal";
      success(await c.call(), 3);
    });
    console.log("test: B4 near-expiry shared refresh and no background refresh");
    mode = "brief";
    await withClient(config, async c => {
      const before = issues;
      await pair(c, 3);
      assert.equal(issues, before + 1);
      await delay(2550);
      assert.equal(issues, before + 1);
      await pair(c, 3);
      assert.equal(issues, before + 2);
    });

    console.log("test: B4 cancellation and EOF close the active socket, timeout never retries");
    mode = "hold";
    for (const finish of ["cancel", "eof", "timeout"]) {
      const old = n, prev = closed;
      await withClient(config, async c => {
        const id = c.write("tools/call", args);
        await waitFor(() => n > old);
        if (finish === "eof") await c.close();
        if (finish === "timeout") unavailable(await c.receive());
        if (finish === "cancel") {
          c.write("notifications/cancelled", { requestId: id, reason: marker }, true);
          await waitFor(() => closed === prev + 1, 2000);
          const list = c.write("tools/list");
          let r = await c.receive();
          if (r.id === id) {
            if (!r.error) unavailable(r);
            r = await c.receive();
          }
          assert.equal(r.id, list);
          assert.deepEqual(r.result.tools, [tool]);
        }
      });
      await waitFor(() => closed === prev + 1);
      assert.equal(n, old + 1);
    }
    assert(!bad);
  } finally { server.closeAllConnections(); server.close(); }
}

export async function checkRust({ pki, server, grant, sessions, successes, used, pause, approve, waitFor, sql }) {
  let contacted = 0;
  const trap = socketServer(socket => { contacted++; socket.destroy(); });
  const proxy = "http://127.0.0.1:" + await connect(trap);
  try {
    console.log("test: B1 and B2 both protocols, exact inputs and variable grants via real TypeScript listeners");
    for (const [identity, count, legacy] of [[pki.rustOne, 1, false], [pki.rustEight, 8, true], [pki.rustMany, 17, false]]) {
      const g = await grant(identity, count);
      await withClient({ ...identity, legacy, proxy, port: server.port, ca: pki.serverCa }, async c => {
        for (const params of [{ name: args.name }, { ...args, target: marker }, { ...args, name: marker },
          ...["target","key","url","connectionId","headers","command"].map(k => ({ ...args, arguments: { [k]: marker } }))]) {
          assert.equal((await c.request("tools/call", params)).error.code, -32602);
        }
        assert.equal((await c.request("tools/call", args, s => s.replace('"arguments":{}',
          '"arguments":{},"arguments":{}'))).error.code, -32600);
        assert.equal((await c.request("resources/list")).error.code, -32601);
        assert.equal((await sessions(g)).length, 0);
        assert.equal(await used(g), 0);
        await pair(c, count);
        assert.equal((await sessions(g)).length, 1);
        assert.equal(await successes(g), 2);
        if (count === 8) {
          // Verify cancellation on the real listener at a known point:
          // a reserved read waiting for a lock on a synthetic node.
          await sql.begin(async tx => {
            await tx`SELECT uid FROM inventory.nodes WHERE uid = ${g.uids[0]} FOR UPDATE`;
            const requestId = c.write("tools/call", args);
            await waitFor(async () => await used(g) === 3);
            c.write("notifications/cancelled", { requestId, reason: marker }, true);
            await delay(200);
          });
          const list = c.write("tools/list");
          let reply = await c.receive();
          if (reply.id !== list) {
            if (!reply.error) unavailable(reply);
            reply = await c.receive();
          }
          assert.equal(reply.id, list);
          success(await c.call(), count);
          assert.equal(await used(g), 4);
          assert.equal(await successes(g), 3);
        }
        if (count === 17) {
          await pause();
          unavailable(await c.call());
          assert.equal(await successes(g), 2);
          await approve(g);
          success(await c.call(), count);
          assert.equal((await sessions(g)).length, 2);
          assert.equal(await successes(g), 3);
        }
        const audit = JSON.stringify(await sql`SELECT * FROM auth.mcp_reads WHERE connection_id = ${g.id}`);
        for (const sensitive of [g.peerHash, g.uids[0], "transport-marker", "dorack_mcp_", "maintenance", marker]) {
          check(!audit.includes(sensitive), "unexpected audit field");
        }
      });
    }
    await faults(pki, proxy, waitFor);
    assert.equal(contacted, 0);
    console.log("ok: B1-B5 Rust stdio, mTLS, six counts, refresh, cancellation, no proxy or credential leakage");
  } finally { trap.close(); }
}
