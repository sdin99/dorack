// Has the agent update a real Dorack on the same host, and lets that go wrong.
// A stand-in for the page asks for the releases and also serves them.
//
//   node scripts/test-agent-dorack.mjs build <folder> <compose.yaml before> <compose.yaml after>
//   CI=true node scripts/test-agent-dorack.mjs run <folder>
//
// "build" needs Docker, and makes a key, an agent and releases to try. "run"
// changes the machine it runs on, so it only starts on a throwaway one with
// systemd and Docker, as root. Both files name an image of a release.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { chownSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { makeUpdate } from "../packaging/make-update.mjs";
import { sshSigned } from "./release-agent.mjs";
import { appLine } from "./release-app.mjs";

const PORT = 18397, [what, place, before, after] = process.argv.slice(2), folder = place && resolve(place);
assert.ok(folder && (what === "run" || what === "build" && after), "see the top of this file");
const versionIn = text => /^ {2}image: ghcr\.io\/sdin99\/dorack:([\d.]+)@/m.exec(text)[1];
const file = "dorack-agent-linux-" + { x64: "amd64", arm64: "arm64" }[process.arch];

if (what === "build") {
  mkdirSync(folder, { recursive: true });
  assert.deepEqual(readdirSync(folder), [], "the folder must be empty");
  const [old, next] = [before, after].map(file => readFileSync(file, "utf8").replaceAll("\r\n", "\n")), will = versionIn(next);
  writeFileSync(join(folder, "compose.yaml"), old);
  const key = () => generateKeyPairSync("ed25519"), owner = key(), stranger = key();
  const raw = owner.publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64");

  // Each has the image of the real one, under another number.
  const named = (version, text = next) => text.replace(`/dorack:${will}@`, `/dorack:${version}@`);
  const broken = next.replace(/"fetch\('http:\/\/127\.0\.0\.1:3001\/api\/health'\).*"/, '"process.exit(1)"');
  assert.notEqual(broken, next);
  for (const [version, text] of Object.entries({ [will]: next, "0.0.1": named("0.0.1"), "8.0.0": named("8.0.0", broken), "9.0.0": named("9.0.0") })) {
    const script = makeUpdate(version, text).replace("DORACK_UPDATE_WAIT:-300", "DORACK_UPDATE_WAIT:-25"), line = appLine(version, script), out = join(folder, "v" + version);
    mkdirSync(out);
    writeFileSync(join(out, "update.sh"), script);
    const by = who => line + " " + sign(null, sshSigned(line), who.privateKey).toString("base64") + "\n";
    writeFileSync(join(out, "dorack-release.txt"), by(owner));
    writeFileSync(join(out, "stranger.txt"), by(stranger));
  }

  const source = join(folder, "source");
  cpSync(fileURLToPath(new URL("../agent", import.meta.url)), source, { recursive: true });
  for (const [name, from, to] of [["update.go", "updateEvery = time.Minute", "updateEvery = time.Second"], ["client.go", "reportEvery = 5 * time.Second", "reportEvery = time.Second"]]) {
    const text = readFileSync(join(source, name), "utf8").replaceAll("\r\n", "\n");
    assert.equal(text.split(from).length, 2, `${name} has changed: ${from}`);
    writeFileSync(join(source, name), text.replace(from, () => to));
  }
  const image = /golang:\S+/.exec(readFileSync(join(source, "Dockerfile"), "utf8"))[0];
  const flags = `-s -w -X main.version=0.6.0 -X main.releaseKeys=${raw} -X main.releases=http://127.0.0.1:${PORT}`;
  execFileSync("docker", ["run", "--rm", "-v", `${folder}:/work`, ...process.env.GO_CACHE ? ["-v", process.env.GO_CACHE] : [], "-w", "/work/source", "-e", "CGO_ENABLED=0", "-e", "GOARCH=" + file.split("-").pop(), image,
    "go", "build", "-trimpath", "-buildvcs=false", "-ldflags", flags, "-o", "../" + file, "."], { stdio: "inherit" });
  console.log("ok: releases to try are in", folder);
  process.exit();
}

assert.equal(process.env.CI, "true", "this changes the machine it runs on; set CI=true on a throwaway one");
const program = "/usr/local/bin/dorack-agent", state = "/var/lib/dorack-agent-update-dorack", service = "dorack-agent-update-dorack";
const places = [program, "/etc/dorack-agent", state, "/run/dorack-agent-update-dorack.sock", ...["service", "socket"].map(kind => `/etc/systemd/system/${service}.${kind}`)];
assert.deepEqual(places.filter(existsSync), [], "an agent is installed here already");
const run = (command, args, options) => new Promise((done, fail) => {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  child.on("error", fail).on("close", code => done({ code, output }));
});
const good = async (command, ...args) => { const { code, output } = await run(command, args); assert.equal(code, 0, `${command} ${args.join(" ")}: ${output}`); return output; };
const ok = (...words) => console.log("ok:", ...words);

const old = readFileSync(join(folder, "compose.yaml"), "utf8"), was = versionIn(old), will = readdirSync(folder).filter(name => /^v\d/.test(name)).map(name => name.slice(1)).find(v => !["0.0.1", "8.0.0", "9.0.0"].includes(v));
let order, tried, given = {}, number = randomUUID(), key, last = {}, steps = [], fetched = [];
const id = randomUUID();
const standIn = createServer(async (request, response) => {
  const answer = (status, body) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const body = Buffer.concat(await request.toArray());
  if (request.url === "/api/agent/enroll") {
    key = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(JSON.parse(body).publicKey, "base64").toString("base64url") } });
    return answer(200, { agentId: id, next: number });
  }
  if (request.url === "/api/agent/report") {
    const used = request.headers["x-dorack-number"] ?? "";
    if (!verify(null, Buffer.concat([Buffer.from(`dorack-agent-report\n${id}\n${used}\n`), body]), key, Buffer.from(request.headers["x-dorack-signature"] ?? "", "base64"))) return answer(401, { error: "unauthorized" });
    if (used !== number) return answer(409, { error: "stale", next: number });
    const report = JSON.parse(body);
    last = { ...last, ...report, at: Date.now() };
    if (report.dorack?.step && steps.at(-1) !== report.dorack.step) steps.push(report.dorack.step);
    number = randomUUID();
    if (order && report.dorack?.version === order && report.dorack.result === "trying") [order, tried] = [undefined, true];
    return answer(200, { next: number, ...(order && { dorack: order }) });
  }
  const [, version, name] = /^\/v([\d.]+)\/([\w.-]+)$/.exec(request.url) ?? [];
  fetched.push(request.url);
  const path = join(folder, ...(given[name] ?? ["v" + version, name ?? ""]));
  if (!version || !existsSync(path)) return response.writeHead(404).end();
  response.end(readFileSync(path));
});
await new Promise((done, fail) => standIn.once("error", fail).listen(PORT, "127.0.0.1", done));

async function until(what, holds, seconds = 60) {
  const since = Date.now();
  for (; Date.now() < since + seconds * 1000; await sleep(100)) if (last.at > since && holds(last)) return ok(what, `(${((Date.now() - since) / 1000).toFixed(1)} s)`);
  assert.fail(`${what}: ${JSON.stringify(last.dorack)}\n${(await run("journalctl", ["-u", "dorack-agent*", "-n", "80", "--no-pager"])).output}`);
}
async function ask(version, what, result, seconds) {
  [order, tried, steps] = [version, false, []];
  await until(what, r => tried && r.dorack?.version === version && r.dorack.result === result, seconds);
}

await run("useradd", ["--create-home", "somebody"]);
// The usual places: one in the home of somebody, one outside.
const home = "/home/somebody/dorack", other = "/srv/dorack-other";
const compose = (at, ...args) => run("docker", ["compose", ...args], { cwd: at });
const must = async (at, ...args) => { const { code, output } = await compose(at, ...args); assert.equal(code, 0, `docker compose ${args.join(" ")}: ${output}`); return output.trim(); };
const runs = async at => { const [id] = (await must(at, "ps", "-q", "dorack")).split("\n"); return (await good("docker", "inspect", "--format", "{{.Config.Image}} {{.State.Health.Status}}", id)).trim().replace(/@\S+/, ""); };
async function install(at, port, own) {
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "compose.yaml"), old);
  // Another project than the usual one, should there be a Dorack already.
  writeFileSync(join(at, ".env"), `COMPOSE_PROJECT_NAME=dorack-agent-test-${port}\nDORACK_BIND_PORT=${port}\n`, { mode: 0o600 });
  const settings = await run("sh", ["-c", "docker compose run --rm init 2>/dev/null >> .env"], { cwd: at });
  assert.equal(settings.code, 0, "no settings were made");
  if (own) for (const name of ["", "compose.yaml", ".env"]) chownSync(join(at, name), ...own);
  await must(at, "up", "-d", "--wait");
}

try {
  await good(join(folder, file), "install", "--url", `http://127.0.0.1:${PORT}`, "--code", "AAAA-AAAA-AAAA");
  await until("the agent says that Dorack may not be updated", r => r.dorack?.state === "off" && !r.dorack.id);
  const none = await run(program, ["dorack", "on"]);
  assert.equal(none.code, 1); assert.match(none.output, /no Dorack was found/); assert(!existsSync(state));
  ok("without a Dorack here nothing is set up");

  const { uid, gid } = statSync("/home/somebody");
  await Promise.all([install(home, 18441, [uid, gid]), install(other, 18442)]);
  const several = await run(program, ["dorack", "on"]);
  assert.equal(several.code, 1); assert.match(several.output, /Say which one[^]*\/srv\/dorack-other/);
  assert.doesNotMatch(await good(program, "dorack", "on", other), /Note: .* can change files/);
  assert.match(await good(program, "dorack", "on", home), /Dorack in \/home\/somebody\/dorack can now be updated[^]*Note: somebody can change files/);
  const own = await must(home, "exec", "-T", "postgres", "psql", "-U", "dorack", "-d", "dorack", "-Atc", "SELECT system_identifier FROM pg_control_system()");
  await until("the agent says which Dorack may be updated", r => r.dorack?.state === "on" && r.dorack.id === own);

  given = { "dorack-release.txt": ["v" + will, "stranger.txt"] };
  await ask(will, "a release that somebody else signed is refused", "signature");
  given = { "update.sh": ["v9.0.0", "update.sh"] };
  await ask(will, "a script that was not signed is refused", "signature");
  given = { "dorack-release.txt": ["v0.0.1", "dorack-release.txt"], "update.sh": ["v0.0.1", "update.sh"] };
  await ask(will, "an old release under a new number is refused", "signature");
  given = {};
  await ask("0.0.1", "an older release is refused", "older");
  await ask("7.0.0", "a release that is not there changes nothing", "download");
  assert.equal(await runs(home), `ghcr.io/sdin99/dorack:${was} healthy`);
  assert(!existsSync(join(home, "backups")), "it began with something");

  // Whoever has the account of the agent can do no more than ask for a release.
  const socket = "/run/dorack-agent-update-dorack.sock";
  const knock = (user, text) => run("runuser", ["-u", user, "--", process.execPath, "-e",
    `const c = require("net").connect("${socket}").on("error", e => { console.log(e.code); }); c.on("close", () => process.exit()); c.end(${JSON.stringify(text)})`]);
  assert.match((await knock("somebody", "x\n")).output, /EACCES/);
  const line = readFileSync(join(folder, "v" + will, "dorack-release.txt"), "utf8");
  for (const text of ["", "\n", "x".repeat(100_000), "dorack 9.0.0 update.sh=; reboot\n", line + "touch /root/taken\n"]) await knock("dorack-agent", text);
  await sleep(2500);
  assert(!existsSync("/root/taken")); assert.equal(await runs(home), `ghcr.io/sdin99/dorack:${was} healthy`);
  assert.notEqual((await run("runuser", ["-u", "dorack-agent", "--", "sh", "-c", `echo x > ${state}/update.sh || echo x > ${state}/attempts.json || cat ${home}/.env`])).code, 0);
  ok("no other account can ask, and the agent's own cannot run anything else");

  await ask("8.0.0", "a version that does not start is taken back", "stopped", 120);
  assert.equal(await runs(home), `ghcr.io/sdin99/dorack:${was} healthy`);
  // A step that is over before the next report is never seen. The third waits for a version that does not start.
  assert(steps.includes(3) && steps.every((step, i) => step >= 1 && step <= 4 && step > (steps[i - 1] ?? 0)), "steps: " + steps);
  await ask("8.0.0", "and not tried again the same day", "failed_before");

  const rights = statSync(join(home, "compose.yaml")).mode;
  await ask(will, "a newer release is installed", "updated", 120);
  assert.equal(await runs(home), `ghcr.io/sdin99/dorack:${will} healthy`);
  const [backup] = readdirSync(join(home, "backups")).filter(name => name.endsWith("-v" + was)).reverse();
  for (const name of ["compose.yaml", ".env", "backups", "backups/" + backup, `backups/${backup}/dorack.dump`]) assert.equal(statSync(join(home, name)).uid, uid, name + " belongs to somebody else now");
  assert.equal(statSync(join(home, "compose.yaml")).mode, rights);
  ok("what is in the folder still belongs to its owner");

  // The power goes out while the new one starts.
  [order, tried, steps] = ["9.0.0", false, []];
  for (const end = Date.now() + 60_000; !steps.includes(3); await sleep(20)) assert(Date.now() < end, "the update does not begin");
  for (const args of [["dorack", "off"], ["dorack", "on", home], ["uninstall"]]) {
    const refused = await run(program, args);
    assert.equal(refused.code, 1, args.join(" ")); assert.match(refused.output, /is being updated now/);
  }
  await good("systemctl", "kill", "--signal=KILL", service + ".service");
  assert.equal(JSON.parse(readFileSync(state + "/attempts.json")).result, "trying");
  await until("an update that was interrupted is finished", r => r.dorack.version === "9.0.0" && r.dorack.result === "updated", 90);
  assert.equal(await runs(home), "ghcr.io/sdin99/dorack:9.0.0 healthy");

  assert.match(await good(program, "dorack", "on", other), /srv/);
  await ask(will, "one outside of a home is updated as well", "updated", 120);
  assert.equal(await runs(other), `ghcr.io/sdin99/dorack:${will} healthy`);

  // An earlier one could not even be put back, and somebody was told to do that by hand.
  const attempts = JSON.parse(readFileSync(state + "/attempts.json")), [kept] = readdirSync(join(other, "backups")).filter(name => !name.startsWith("."));
  writeFileSync(state + "/attempts.json", JSON.stringify({ ...attempts, result: "lost" }));
  writeFileSync(join(other, "backups/.updating"), `failed backups/${kept}\n`);
  await must(other, "stop", "dorack");
  await ask("9.0.0", "until that is done nothing else is tried", "error", 50);
  const active = async () => (await run("systemctl", ["is-active", service + ".service"])).output.trim();
  await sleep(1000); assert.equal(await active(), "inactive", "it starts over and over");
  await must(other, "up", "-d", "--wait");
  await ask("9.0.0", "and then it is updated as before", "updated", 120);
  assert.equal(await runs(other), "ghcr.io/sdin99/dorack:9.0.0 healthy");

  await good(program, "dorack", "off");
  await until("it can be turned off here", r => r.dorack?.state === "off");
  assert.deepEqual([state, socket, ...["service", "socket"].map(kind => `/etc/systemd/system/${service}.${kind}`)].filter(existsSync), []);
  fetched = [];
  order = "9.1.0";
  await sleep(3000);
  assert.deepEqual(fetched, []);
  order = undefined;
  await good(program, "dorack", "on", other); // so that there is something to remove
} finally {
  if (existsSync(program)) console.log((await run(program, ["uninstall"])).output.trim());
  await Promise.all([home, other].filter(existsSync).map(at => compose(at, "down", "-v")));
  standIn.close();
}
assert.deepEqual(places.filter(existsSync), []);
ok("removing the agent leaves nothing behind");
