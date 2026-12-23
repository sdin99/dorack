// Installs the built agent on this very machine, connects it to a running
// Dorack, updates it and removes it again. It changes the machine it runs on,
// so it only starts on a throwaway one: a CI runner or a systemd container.
//
//   docker build --build-arg VERSION=0.0.1 --output dist agent
//   sudo CI=true SORACK_ADMIN_PASSWORD=... node scripts/test-agent-install.mjs dist http://127.0.0.1:18301
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [dist, address] = process.argv.slice(2);
const program = "/usr/local/bin/dorack-agent";
const places = [program, "/etc/dorack-agent", "/etc/systemd/system/dorack-agent.service",
  "/etc/systemd/system/dorack-agent-docker.service", "/run/dorack-agent-docker"];
assert.ok(dist && address, "say where the build and Dorack are");
assert.equal(process.env.CI, "true", "this changes the machine it runs on; set CI=true on a throwaway one");
assert.deepEqual(places.filter(existsSync), [], "an agent is installed here already");

function run(command, args, input = "", env = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { env: { ...process.env, ...env } });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("error", fail);
    child.on("close", code => done({ code, output }));
    child.stdin.end(input);
  });
}

let damaged = false;
const files = createServer((request, response) => {
  try {
    const body = readFileSync(join(dist, request.url.replace(/[^\w.-]/g, "")));
    if (damaged) body[body.length - 1] ^= 1;
    response.end(body);
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => files.listen(0, "127.0.0.1", done));
const from = { DORACK_AGENT_FROM: `http://127.0.0.1:${files.address().port}` };
const script = readFileSync(join(dist, "install.sh"), "utf8");
const installer = (...options) => run("sh", ["-s", "--", ...options], script, from);

let cookie = "";
async function api(method, path, body) {
  const response = await fetch(address + path, { method, redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { cookie, ...(body && { "content-type": "application/json" }) }, body: body && JSON.stringify(body) });
  assert.ok(response.ok, `${method} ${path}: ${response.status}`);
  cookie ||= response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  return response.status === 204 ? null : response.json();
}
await api("POST", "/api/auth/login",
  { username: process.env.SORACK_ADMIN_USERNAME ?? "admin", password: process.env.SORACK_ADMIN_PASSWORD });
const id = "install-test-" + randomUUID().slice(0, 8);
const { uid } = await api("POST", "/api/nodes", { id, name: id, type: "vm", meta: {} });
const agent = async () => (await api("GET", `/api/agents/node/${uid}`)).agent;
async function reports(what, holds) {
  let last;
  for (const end = Date.now() + 30_000; Date.now() < end; await sleep(500)) {
    if (holds(last = await agent())) return console.log("ok:", what);
  }
  assert.fail(`${what}: ${JSON.stringify(last)}\n${(await run("journalctl", ["-u", "dorack-agent*", "-n", "40", "--no-pager"])).output}`);
}
const untouched = what => {
  assert.deepEqual(places.filter(existsSync), [], what);
  console.log("ok:", what);
};

try {
  assert.notEqual((await installer("--url", address, "--code", "AAAA-AAAA-AAAA")).code, 0);
  untouched("a wrong code installs nothing");
  const { code } = await api("POST", `/api/agents/node/${uid}/enrollment`);
  damaged = true;
  assert.notEqual((await installer("--url", address, "--code", code)).code, 0);
  damaged = false;
  untouched("a damaged download installs nothing and leaves the code usable");

  const installed = await installer("--url", address, "--code", code);
  assert.equal(installed.code, 0, installed.output);
  await reports("the installed agent reports this host", found => found?.state === "ok" && found.host?.name === hostname());
  const user = await run("systemctl", ["show", "--property=User", "--value", "dorack-agent"]);
  assert.equal(user.output.trim(), "dorack-agent");

  if (existsSync("/var/run/docker.sock")) {
    const on = await run(program, ["docker", "on"]);
    assert.equal(on.code, 0, on.output);
    await reports("Docker is listed after it is turned on", found => found?.docker?.state === "on");
  } else console.log("skipped: there is no Docker here");

  const before = (await agent()).lastSeenAt;
  const updated = await installer();
  assert.equal(updated.code, 0, updated.output);
  await reports("an update keeps the connection", found => found?.state === "ok" && found.lastSeenAt > before);
} finally {
  if (existsSync(program)) console.log((await run(program, ["uninstall"])).output.trim());
  await api("DELETE", "/api/nodes/" + id);
  files.close();
}
untouched("removing the agent leaves nothing behind");
assert.notEqual((await run("id", ["dorack-agent"])).code, 0, "the account is still there");
