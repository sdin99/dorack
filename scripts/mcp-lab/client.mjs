// Shared Windows stdio client. Run only in the isolated build directory.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, statSync, unlinkSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--bench"),
  "Expected no arguments or --bench");
const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const tool = read("tool.json"), fixtures = read("fixtures.json");
assert.equal(fixtures[0].label, "success");
assert.equal(fixtures.at(-1).label, "recovery");
const expected = { ok: 4, warn: 1, err: 1, unknown: 1, unmonitored: 1, maintenance: 0 };
const modern = "2026-07-28", legacy = "2025-11-25";
const versionKey = "io.modelcontextprotocol/protocolVersion";
const clientInfo = { name: "lab", version: "1" };
const meta = {
  [versionKey]: modern, "io.modelcontextprotocol/clientInfo": clientInfo,
  "io.modelcontextprotocol/clientCapabilities": {},
};
const call = { name: "get_status_summary", arguments: {} };
const root = import.meta.dirname;
const files = {
  "dorack-mock.exe": join(root, "rust/target/release/dorack-mock.exe"),
  "node.exe": process.execPath,
  "mock.cjs": join(root, "typescript/mock.cjs"),
  "mock.cjs.LEGAL.txt": join(root, "typescript/mock.cjs.LEGAL.txt"),
};
const folders = { rust: mkdtempSync(join(root, "native-")), typescript: mkdtempSync(join(root, "node-")) };
const local = name => join(name === "dorack-mock.exe" ? folders.rust : folders.typescript, name);
const names = ["rust", "typescript"];

async function bounded(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Timed out at " + label)), 5000);
    })]);
  } finally { clearTimeout(timer); }
}

function start(name, mode = "", old = false) {
  const profile = folders[name];
  const native = name === "rust";
  const child = spawn(local(native ? "dorack-mock.exe" : "node.exe"), native ? [] : [local("mock.cjs")], {
    cwd: profile, windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, USERPROFILE: profile, HOME: profile, DORACK_MOCK: mode, PATH: "" },
  });
  let stderr = false, id = 0;
  child.stderr.on("data", () => { stderr = true; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ended = new Promise(resolve => child.once("close", resolve));
  function send(method, params = {}, edit = s => s) {
    const request = { jsonrpc: "2.0", id: ++id, method, params: old ? params : { _meta: meta, ...params } };
    child.stdin.write(edit(JSON.stringify(request)) + "\n");
    return id;
  }
  function notify(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params: old ? params : { _meta: meta, ...params } }) + "\n");
  }
  async function receive() {
    const { value, done } = await bounded(lines.next(), name + " response " + id);
    assert(!done, name + " closed during request " + id);
    assert(!value.includes("DO_NOT_RETURN"), "Unexpected data in stdout");
    const msg = JSON.parse(value);
    assert.equal(msg.jsonrpc, "2.0");
    assert(Object.hasOwn(msg, "error") !== Object.hasOwn(msg, "result"));
    return msg;
  }
  async function request(method, params, edit, allowNull = false) {
    const sent = send(method, params, edit);
    const msg = await receive();
    if (!allowNull || msg.id !== null) assert.equal(msg.id, sent);
    return msg;
  }
  async function connect() {
    const { result } = old
      ? await request("initialize", { protocolVersion: legacy, clientInfo, capabilities: {} })
      : await request("server/discover");
    assert.deepEqual(result.capabilities, { tools: {} });
    if (old) {
      assert.equal(result.protocolVersion, legacy);
      notify("notifications/initialized");
    } else assert(result.supportedVersions.includes(modern));
    return result.supportedVersions;
  }
  async function close() {
    child.stdin.end();
    assert.equal(await bounded(ended, name + " exit"), 0);
    assert.equal((await lines.next()).done, true, "Unexpected or late stdout");
    assert(!stderr, "Unexpected stderr");
  }
  return { child, connect, send, receive, request, notify, close };
}

async function using(name, mode, old, fn) {
  const c = start(name, mode, old);
  try { await fn(c); await c.close(); }
  finally { if (c.child.exitCode === null) c.child.kill(); }
}

function success({ result }) {
  assert(result && !result.isError);
  assert.deepEqual(result.structuredContent, expected);
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0].type, "text");
  assert.deepEqual(JSON.parse(result.content[0].text), expected);
}
function unavailable({ result }) {
  assert.equal(result?.isError, true);
  assert(!Object.hasOwn(result, "structuredContent"));
  assert.deepEqual(result.content, [{ type: "text", text: "Unavailable" }]);
}
async function test(name, old) {
  await using(name, "suite", old, async c => {
    if (old) {
      const params = { clientInfo, capabilities: {}, protocolVersion: "2099-01-01" };
      assert.equal((await c.request("initialize", params)).error?.code, -32022);
      assert.equal((await c.request("initialize", { protocolVersion: legacy })).error?.code, -32602);
      assert.equal((await c.request("tools/call", call)).error?.code, -32022);
    }
    const versions = await c.connect();
    if (!old) console.log(name, "advertised", versions);
    const { result } = await c.request("tools/list");
    assert.deepEqual(result.tools, [tool]);
    for (const method of ["resources/list", "prompts/list", "sampling/createMessage", "DO_NOT_RETURN"]) {
      assert.equal((await c.request(method)).error?.code, -32601);
    }
    const bad = [{ name: call.name }, { ...call, name: "DO_NOT_RETURN" }, { ...call, target: "DO_NOT_RETURN" }];
    for (const args of [null, [], "DO_NOT_RETURN", ...["connectionId", "target", "key", "headers", "path",
      "range", "url", "command", "extra"].map(k => ({ [k]: "DO_NOT_RETURN" }))]) bad.push({ ...call, arguments: args });
    for (const params of bad) assert.equal((await c.request("tools/call", params)).error?.code, -32602);
    const duplicate = s => s.replace('"arguments":{}', '"argum\\u0065nts":{"key":"DO_NOT_RETURN"},"arguments":{}');
    assert.equal((await c.request("tools/call", call, duplicate, true)).error?.code, -32600);
    const wrong = { ...call, _meta: { ...meta, [versionKey]: "2099-01-01" } };
    const { error } = await c.request("tools/call", wrong);
    assert.equal(error.code, -32022);
    assert.equal(error.data.requested, "2099-01-01");
    assert.deepEqual(error.data.supported, [modern, legacy]);
    if (!old) assert.equal((await c.request("tools/call", { ...call, _meta: undefined })).error?.code, -32022);
    for (const { label } of fixtures) {
      const params = old ? call : { ...call, _meta: { ...meta, connectionId: "DO_NOT_RETURN" } };
      const msg = await c.request("tools/call", params);
      try { (label === "success" || label === "recovery" ? success : unavailable)(msg); }
      catch (err) { throw Error(name + " fixture " + label, { cause: err }); }
    }
  });
  await using(name, "slow", old, async c => {
    await c.connect();
    const requestId = c.send("tools/call", call);
    await sleep(25);
    c.notify("notifications/cancelled", { requestId, reason: "DO_NOT_RETURN" });
    await sleep(350);
    const listId = c.send("tools/list");
    let msg = await c.receive();
    if (msg.id === requestId) {
      if (!msg.error) unavailable(msg);
      else assert(!JSON.stringify(msg.error).includes("unmonitored"));
      msg = await c.receive();
    }
    assert.equal(msg.id, listId);
    assert.deepEqual(msg.result.tools, [tool]);
  });
  await using(name, "slow", old, async c => {
    await c.connect();
    c.send("tools/call", call);
    await sleep(25); // close stdin while the mock upstream is still waiting
  });
  await using(name, "", old, async c => {
    await c.connect();
    c.send("tools/call", call, s => s.padEnd(16385));
    assert.equal(await bounded(new Promise(resolve => c.child.once("exit", resolve)), "frame limit"), 0);
  });
}

function stats(values) {
  const a = values.slice().sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return {
    n: a.length,
    median: (a[mid] + a[a.length - 1 - mid]) / 2,
    p95: a[Math.ceil(a.length * 0.95) - 1],
  };
}

function memory(clients) {
  const pids = names.map(n => clients[n].child.pid);
  assert(pids.every(Number.isInteger));
  const command = "Get-Process -Id " + pids.join(",") +
    " | Select-Object Id,WorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress";
  const shell = join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  return JSON.parse(execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", command],
    { encoding: "utf8", windowsHide: true, timeout: 10000 }));
}

async function benchmark() {
  const measurements = Object.fromEntries(names.map(n => [n,
    { firstMs: [], repeatMs: [], workingSetBytes: [], privateBytes: [] }]));
  const order = i => i % 2 ? names.slice().reverse() : names;
  for (let i = 0; i < 30; i++) {
    for (const name of order(i)) {
      const before = performance.now();
      await using(name, "", false, async c => {
        await c.connect();
        const response = await c.request("tools/call", call);
        measurements[name].firstMs.push(performance.now() - before);
        success(response);
      });
    }
  }

  await using("rust", "", false, async rust => using("typescript", "", false, async typescript => {
    const clients = { rust, typescript };
    for (const c of Object.values(clients)) await c.connect();
    for (let i = -10; i < 200; i++) {
      for (const name of order(i)) {
        const before = performance.now();
        const response = await clients[name].request("tools/call", call);
        if (i >= 0) measurements[name].repeatMs.push(performance.now() - before);
        success(response);
      }
    }
    for (let i = 0; i < 5; i++) {
      await sleep(500);
      const processes = memory(clients);
      for (const name of names) {
        const proc = processes.find(p => p.Id === clients[name].child.pid);
        measurements[name].workingSetBytes.push(proc.WorkingSet64);
        measurements[name].privateBytes.push(proc.PrivateMemorySize64);
      }
    }
  }));
  const bytes = Object.fromEntries(Object.keys(files).map(f => [f, statSync(local(f)).size]));
  const report = { node: process.version, arch: process.arch, bytes };
  for (const name of names) {
    report[name] = Object.fromEntries(Object.entries(measurements[name]).map(([k, values]) => [k, stats(values)]));
  }
  console.log(JSON.stringify(report, null, 2));
}

try {
  for (const [file, source] of Object.entries(files)) copyFileSync(source, local(file));
  for (const name of names) {
    for (const old of [false, true]) {
      await test(name, old);
      console.log(name, old ? legacy : modern, fixtures.length, "fixtures passed");
    }
  }
  // Replace the portable files while stopped and verify startup again.
  for (const [file, source] of Object.entries(files)) copyFileSync(source, local(file));
  for (const name of names) await using(name, "", false, async c => {
    await c.connect();
    success(await c.request("tools/call", call));
  });
  if (process.argv.includes("--bench")) await benchmark();
} finally {
  for (const file of Object.keys(files)) {
    try { unlinkSync(local(file)); } catch (err) { if (err.code !== "ENOENT") throw err; }
  }
  for (const folder of Object.values(folders)) rmdirSync(folder);
}
