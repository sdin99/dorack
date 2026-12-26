// Installs the built agent on this very Windows machine as a service, updates
// it and removes it again. It changes the machine it runs on, so it only starts
// on a throwaway one, as administrator.
//
// Dorack runs on Linux, so a stand-in takes the reports and checks them the way
// Dorack does. test-agent-install.mjs covers the real one.
//
//   $env:CI = 'true'; node scripts/test-agent-install-windows.mjs dist [program that does not stay up]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [dist, broken] = process.argv.slice(2);
assert.ok(dist, "say where the build is");
assert.equal(process.platform, "win32");
assert.equal(process.env.CI, "true", "this changes the machine it runs on; set CI=true on a throwaway one");
const folder = join(process.env.ProgramFiles, "dorack-agent"), program = join(folder, "dorack-agent.exe");

function run(command, args, env = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("error", fail);
    child.on("close", code => done({ code, output }));
  });
}
const powershell = (text, shell = "powershell", env) => run(shell, ["-NoProfile", "-NonInteractive", "-Command", text], env);
async function ask(text) {
  const { code, output } = await powershell(`$ErrorActionPreference = 'Stop'; ${text} | ConvertTo-Json -Compress`);
  assert.equal(code, 0, output);
  return output.trim() ? JSON.parse(output) : null;
}
const service = () => ask("Get-CimInstance Win32_Service -Filter \"Name='dorack-agent'\" | Select-Object State, StartMode, StartName, PathName, ProcessId");
const found = async () => [existsSync(folder) && folder, await service() && "service",
  await ask("Test-Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\dorack-agent-update'") && "update service",
  await ask("Test-Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\EventLog\\Application\\dorack-agent'") && "event log"].filter(Boolean);
async function untouched(what) {
  assert.deepEqual(await found(), [], what);
  console.log("ok:", what);
}

let damaged = false, serving = null, key, last;
const agentId = randomUUID(), code = "K7QF-29MX-T4RD";
let number = randomUUID();
const signed = (request, purpose, body) => verify(null, Buffer.concat([Buffer.from(purpose + "\n"), body]), key,
  Buffer.from(request.headers["x-dorack-signature"] ?? "", "base64"));
const standIn = createServer(async (request, response) => {
  const answer = (status, body) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const body = Buffer.concat(await request.toArray());
  if (request.url === "/api/agent/enroll") {
    const sent = JSON.parse(body);
    if (sent.code !== code) return answer(410, { error: "code_unknown" });
    key = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(sent.publicKey, "base64").toString("base64url") } });
    return signed(request, "dorack-agent-enroll", body) ? answer(200, { agentId, next: number }) : answer(401, { error: "unauthorized" });
  }
  if (request.url === "/api/agent/report") {
    const used = request.headers["x-dorack-number"] ?? "";
    if (request.headers["x-dorack-agent"] !== agentId || !signed(request, `dorack-agent-report\n${agentId}\n${used}`, body)) {
      return answer(401, { error: "unauthorized" });
    }
    if (used !== number) return answer(409, { error: "stale", next: number });
    // Details and Docker are only sent when they are new.
    last = { host: last?.host, docker: last?.docker, ...JSON.parse(body), at: Date.now() };
    number = randomUUID();
    return answer(200, { next: number });
  }
  // The files of the release, as GitHub sends them.
  try {
    const name = request.url.replace(/[^\w.-]/g, "");
    let file = readFileSync(serving && name.endsWith(".exe") ? serving : join(dist, name));
    if (damaged && name.endsWith(".exe")) file[file.length - 1] ^= 1;
    if (serving && name.endsWith(".ps1")) {
      const sum = createHash("sha256").update(readFileSync(serving)).digest("hex");
      file = Buffer.from(file.toString().replace(/(\$sha256 = ')[^']*/, "$1" + sum));
    }
    response.writeHead(200, { "content-type": "application/octet-stream" }).end(file);
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => standIn.listen(0, "127.0.0.1", done));
const address = `http://127.0.0.1:${standIn.address().port}`;
// The form of the command that Dorack shows.
const installer = (options = "", shell) => powershell(`& ([scriptblock]::Create((irm ${address}/install.ps1))) ${options}`,
  shell, { DORACK_AGENT_FROM: address });
const connect = code => installer(`-Url '${address}' -Code ${code}`);

async function reports(what, holds = () => true) {
  const since = Date.now();
  for (; Date.now() < since + 30_000; await sleep(250)) {
    if (last?.at > since && holds(last)) return console.log("ok:", what);
  }
  const log = await powershell("Get-WinEvent -ProviderName dorack-agent -MaxEvents 20 | Format-List TimeCreated, Message");
  assert.fail(`${what}: ${JSON.stringify(last)}\n${JSON.stringify(await service())}\n${log.output}`);
}

assert.deepEqual(await found(), [], "an agent is installed here already");
try {
  const wrong = await connect("AAAA-AAAA-AAAA");
  assert.notEqual(wrong.code, 0);
  assert.match(wrong.output, /does not know this code/);
  await untouched("a wrong code installs nothing");
  damaged = true;
  const bad = await connect(code);
  damaged = false;
  assert.notEqual(bad.code, 0);
  assert.match(bad.output, /not the expected file/);
  await untouched("a damaged download installs nothing");

  const installed = await connect(code);
  assert.equal(installed.code, 0, installed.output);
  await reports("the service reports this host", r => r.host?.name.toLowerCase() === hostname().toLowerCase() && /^Windows \S/.test(r.host.os) &&
    /^10\.0\.\d+\.\d+$/.test(r.host.kernel) && r.host.addresses?.length > 0 && r.docker?.state === "none" &&
    r.metrics.memoryTotal > 0 && r.metrics.diskTotal > 0 && r.metrics.uptimeSeconds > 0 && r.metrics.cpuPercent >= 0);
  console.log(JSON.stringify({ ...last.host, addresses: last.host.addresses.length, metrics: last.metrics }));

  const running = await service();
  assert.deepEqual([running.State, running.StartMode, running.StartName], ["Running", "Auto", "NT SERVICE\\dorack-agent"]);
  assert.equal(running.PathName, `"${program}" run`);
  const privileges = (await run("sc.exe", ["qprivs", "dorack-agent"])).output.match(/Se\w+Privilege/g);
  assert.deepEqual(privileges, ["SeChangeNotifyPrivilege"]);
  // Only administrators and the system may write; the service may read.
  const write = 0x000d0156; // write, append, delete, change permissions or owner
  for (const path of [folder, program, join(folder, "agent.json")]) {
    const rights = await ask(`@((Get-Acl -LiteralPath '${path}').Access | ForEach-Object {
      [pscustomobject]@{ sid = $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value; rights = [int]$_.FileSystemRights } })`);
    const others = [rights].flat().filter(({ sid }) => !["S-1-5-18", "S-1-5-32-544"].includes(sid));
    assert.ok(others.length > 0 && others.every(({ sid, rights }) => sid.startsWith("S-1-5-80-") && !(rights & write)),
      path + ": " + JSON.stringify(rights));
  }
  console.log("ok: the service has its own account, and nobody else can read the key");
  const log = await powershell("(Get-WinEvent -ProviderName dorack-agent -MaxEvents 5).Message");
  assert.match(log.output, /reports arrive/);
  assert.doesNotMatch(log.output, /description .* cannot be found/i);

  const first = last.instance;
  await run("taskkill", ["/F", "/PID", String(running.ProcessId)]);
  await reports("Windows starts it again after a crash", r => r.instance !== first);

  const newer = await powershell("exit 0", "pwsh").then(() => "pwsh", () => "powershell");
  const updated = await installer("", newer);
  assert.equal(updated.code, 0, updated.output);
  await reports(`an update from ${newer} keeps the connection`);
  if (broken) {
    const good = readFileSync(program);
    serving = broken;
    const failed = await installer();
    serving = null;
    assert.notEqual(failed.code, 0);
    assert.match(failed.output, /the previous version runs again/);
    assert.ok(good.equals(readFileSync(program)), "another program is in place");
    await reports("an update that does not stay up brings the previous version back");
  }
  assert.ok(!existsSync(program + ".previous"));
} finally {
  if ((await found()).length) {
    const removed = await installer("-Uninstall");
    console.log(removed.output.trim());
    if (removed.code !== 0) process.exitCode = 1;
  }
  standIn.close();
}
await untouched("removing the agent leaves nothing behind");
