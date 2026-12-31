// Has a running agent update itself, for real and in every way that can go
// wrong. A stand-in for Dorack asks for the releases and also serves them.
//
//   node scripts/test-agent-update.mjs build <folder>      needs Docker; makes a key and releases to try
//   CI=true node scripts/test-agent-update.mjs run <folder>
//
// "run" changes the machine it runs on, so it only starts on a throwaway one,
// as root or administrator: a CI runner, a VM, or a systemd container.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { releaseLine, sshSigned } from "./release-agent.mjs";

const PORT = 18398, what = process.argv[2], folder = process.argv[3] && resolve(process.argv[3]);
assert.ok(folder && ["build", "run"].includes(what), "say build or run, and a folder");
const versions = {
  "0.4.0": "", "0.5.0": "", "0.8.0": "",
  "0.6.0": 'if version != "" {\n\t\treturn errors.New("broken on purpose")\n\t}',
  "0.7.0": 'if version != "" {\n\t\t<-ctx.Done()\n\t\treturn nil\n\t}', // it runs, but nobody hears from it
};

if (what === "build") {
  mkdirSync(folder, { recursive: true });
  assert.deepEqual(readdirSync(folder), [], "the folder must be empty");
  const key = () => generateKeyPairSync("ed25519");
  const owner = key(), stranger = key();
  const raw = owner.publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64");
  const flags = version => `-s -w -X main.version=${version} -X main.releaseKeys=${raw} -X main.releases=http://127.0.0.1:${PORT}`;
  const steps = Object.entries(versions).map(([version, trouble]) => {
    const source = join(folder, "source-" + version), out = join(folder, version);
    cpSync(fileURLToPath(new URL("../agent", import.meta.url)), source, { recursive: true });
    const edit = (file, from, to) => {
      const text = readFileSync(join(source, file), "utf8").replaceAll("\r\n", "\n");
      assert.equal(text.split(from).length, 2, `${file} has changed: ${from}`);
      writeFileSync(join(source, file), text.replace(from, () => to));
    };
    // The same rules, with less waiting.
    edit("update.go", "updateEvery = time.Minute", "updateEvery = time.Second");
    edit("update.go", "proofWait   = 2 * time.Minute", "proofWait   = 10 * time.Second");
    edit("client.go", "reportEvery = 5 * time.Second", "reportEvery = time.Second");
    edit("processes.go", "processesEvery = time.Minute", "processesEvery = 3 * time.Second");
    if (trouble) edit("main.go", "func serve(ctx context.Context) error {", "func serve(ctx context.Context) error {\n\t" + trouble);
    if (trouble.includes("errors")) edit("main.go", '\t"encoding/json"\n', '\t"encoding/json"\n\t"errors"\n');
    mkdirSync(out);
    return ["linux/amd64", "linux/arm64", "windows/amd64"].map(platform => {
      const [os, arch] = platform.split("/"), file = `dorack-agent-${os}-${arch}${os === "windows" ? ".exe" : ""}`;
      return `(cd source-${version} && GOOS=${os} GOARCH=${arch} go build -trimpath -buildvcs=false -ldflags "${flags(version)}" -o ../${version}/${file} .)`;
    });
  }).flat();
  // One container for all of them, so they are compiled once.
  const image = /golang:\S+/.exec(readFileSync(new URL("../agent/Dockerfile", import.meta.url), "utf8"))[0];
  execFileSync("docker", ["run", "--rm", "-v", `${folder}:/work`, "-w", "/work", "-e", "CGO_ENABLED=0", image, "sh", "-ec", steps.join("\n")], { stdio: "inherit" });
  for (const version of Object.keys(versions)) {
    const out = join(folder, version);
    const line = releaseLine(version, out), by = who => line + " " + sign(null, sshSigned(line), who.privateKey).toString("base64") + "\n";
    writeFileSync(join(out, "dorack-agent-release.txt"), by(owner));
    writeFileSync(join(out, "stranger.txt"), by(stranger));
  }
  console.log("ok: releases to try are in", folder);
  process.exit();
}

assert.equal(process.env.CI, "true", "this changes the machine it runs on; set CI=true on a throwaway one");
const windows = process.platform === "win32", home = windows ? join(process.env.ProgramFiles, "dorack-agent") : "/usr/local/lib/dorack-agent";
const program = windows ? join(home, "dorack-agent.exe") : "/usr/local/bin/dorack-agent";
const file = windows ? "dorack-agent-windows-amd64.exe" : "dorack-agent-linux-" + { x64: "amd64", arm64: "arm64", arm: "arm" }[process.arch];
const attempts = join(windows ? home : "/var/lib/dorack-agent-update", "attempts.json");
const places = windows ? [home] : [home, program, "/etc/dorack-agent", "/var/lib/dorack-agent-update", "/run/dorack-agent-update.sock",
  ...["", "-update"].map(name => `/etc/systemd/system/dorack-agent${name}.service`), "/etc/systemd/system/dorack-agent-update.socket"];
assert.deepEqual(places.filter(existsSync), [], "an agent is installed here already");
const run = (command, args) => new Promise((done, fail) => {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  child.on("error", fail).on("close", code => done({ code, output }));
});
const good = async (command, ...args) => { const { code, output } = await run(command, args); assert.equal(code, 0, `${command} ${args.join(" ")}: ${output}`); return output; };

// What Dorack asks for, and which file GitHub gives instead of the right one.
let order, tried, given = {}, number = randomUUID(), key, last = {}, fetched = [];
const id = randomUUID();
const standIn = createServer(async (request, response) => {
  const answer = (status, body) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const body = Buffer.concat(await request.toArray());
  const signed = purpose => verify(null, Buffer.concat([Buffer.from(purpose + "\n"), body]), key, Buffer.from(request.headers["x-dorack-signature"] ?? "", "base64"));
  if (request.url === "/api/agent/enroll") {
    key = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(JSON.parse(body).publicKey, "base64").toString("base64url") } });
    return signed("dorack-agent-enroll") ? answer(200, { agentId: id, next: number }) : answer(401, { error: "unauthorized" });
  }
  if (request.url === "/api/agent/report") {
    const used = request.headers["x-dorack-number"] ?? "";
    if (!signed(`dorack-agent-report\n${id}\n${used}`)) return answer(401, { error: "unauthorized" });
    if (used !== number) return answer(409, { error: "stale", next: number });
    const report = JSON.parse(body);
    last = { ...last, ...report, stopping: report.stopping, at: Date.now() };
    number = randomUUID();
    // Like Dorack: ask until it was understood, then wait for what comes of it.
    if (order && report.update?.version === order && report.update.result === "trying") [order, tried] = [undefined, true];
    return answer(200, { next: number, ...(order && { update: order }) });
  }
  const [, version, name] = /^\/agent-v([\d.]+)\/([\w.-]+)$/.exec(request.url) ?? [];
  fetched.push(request.url);
  const path = join(folder, ...(given[name] ?? [version ?? "", name ?? ""]));
  if (!version || !existsSync(path)) return response.writeHead(404).end();
  response.end(readFileSync(path));
});
await new Promise((done, fail) => standIn.once("error", fail).listen(PORT, "127.0.0.1", done));

async function until(what, holds, seconds = 60) {
  const since = Date.now();
  for (; Date.now() < since + seconds * 1000; await sleep(100)) if (last.at > since && holds(last)) return console.log("ok:", what, `(${((Date.now() - since) / 1000).toFixed(1)} s)`);
  const log = windows ? await run("powershell", ["-NoProfile", "-Command", "Get-WinEvent -ProviderName dorack-agent -MaxEvents 30 | Format-List TimeCreated, Message"])
    : await run("journalctl", ["-u", "dorack-agent*", "-n", "60", "--no-pager"]);
  assert.fail(`${what}: ${JSON.stringify(last)}\n${log.output}`);
}
async function ask(version, what, holds, seconds) {
  [order, tried] = [version, false];
  await until(what, r => tried && r.update?.result !== "trying" && holds(r), seconds);
}
const updater = () => good("sc.exe", "qc", "dorack-agent-update");
const refused = (version, result, runs) => r => r.version === runs && r.update?.version === version && r.update.result === result;

try {
  await good(join(folder, "0.4.0", file), "install", "--url", `http://127.0.0.1:${PORT}`, "--code", "AAAA-AAAA-AAAA", "--processes", "--updates");
  await until("the agent says that it may be updated", r => r.version === "0.4.0" && r.update?.state === "on");

  given = { "dorack-agent-release.txt": ["0.5.0", "stranger.txt"] };
  await ask("0.5.0", "a release that somebody else signed is refused", refused("0.5.0", "signature", "0.4.0"));
  given = { [file]: ["0.8.0", file] };
  await ask("0.5.0", "a file that was not signed is refused", refused("0.5.0", "signature", "0.4.0"));
  given = { "dorack-agent-release.txt": ["0.4.0", "dorack-agent-release.txt"], [file]: ["0.4.0", file] };
  await ask("0.5.0", "an old release under a new number is refused", refused("0.5.0", "signature", "0.4.0"));
  given = {};
  await ask("0.9.0", "a release that is not there changes nothing", refused("0.9.0", "download", "0.4.0"));
  await ask("0.5.0", "a newer release is installed", r => r.version === "0.5.0" && r.update?.state === "on");
  assert.deepEqual(readFileSync(program), readFileSync(join(folder, "0.5.0", file)));

  fetched = [];
  order = "0.4.0";
  await sleep(3000);
  order = undefined;
  assert.deepEqual([last.version, fetched], ["0.5.0", []]);
  console.log("ok: a request for an older version is ignored");

  await ask("0.6.0", "one that does not start is taken back", refused("0.6.0", "stopped", "0.5.0"));
  await ask("0.6.0", "and not tried again the same day", refused("0.6.0", "failed_before", "0.5.0"));
  if (windows) {
    // What may be done to the service that has all the rights, and by whom.
    const list = (await good("sc.exe", "sdshow", "dorack-agent-update")).trim(), rules = [...list.matchAll(/\(A;;(\w+);;;([\w-]+)\)/g)];
    assert.match(list, /^D:/);
    assert.deepEqual(rules.map(([, , who]) => who.slice(0, 9)).sort(), ["BA", "IU", "S-1-5-80-", "SY"]);
    for (const [, rights, who] of rules) if (!["BA", "SY"].includes(who)) {
      const may = rights.match(/../g), start = may.includes("RP");
      assert.deepEqual([start, may.filter(right => ["DC", "WP", "DT", "SD", "WD", "WO"].includes(right))], [who.startsWith("S-1-5-80-"), []], list);
    }
    assert.match(await updater(), /DEMAND_START[^]*dorack-agent-proven\.exe" apply-update[^]*LocalSystem/);
    console.log("ok: the agent may start the service for updates, and nobody else may do anything with it");
    // The power goes out while a new version is being watched.
    const wanted = readFileSync(join(folder, "0.7.0", file)), read = path => { try { return readFileSync(path); } catch { return Buffer.alloc(0); } };
    order = "0.7.0";
    for (const end = Date.now() + 30_000; !(/"version":"0\.7\.0","result":"trying"/.test(read(attempts)) && read(program).equals(wanted)); await sleep(50)) {
      assert.ok(Date.now() < end, "the update does not begin: " + read(attempts));
    }
    order = undefined;
    assert.match(await updater(), /AUTO_START/); // so that Windows starts it again
    await good("taskkill", "/F", "/PID", /PID +: (\d+)/.exec(await good("sc.exe", "queryex", "dorack-agent-update"))[1]);
    await sleep(1000);
    await good("sc.exe", "start", "dorack-agent-update");
    await until("an update that was interrupted is taken back at the next start", refused("0.7.0", "error", "0.5.0"));
  }
  await ask("0.7.0", "one that never reports is taken back", refused("0.7.0", "silent", "0.5.0"), 90);
  assert.deepEqual(readFileSync(program), readFileSync(join(folder, "0.5.0", file)));

  if (!windows) {
    await good("useradd", "--system", "somebody");
    const knock = (user, text) => run("runuser", ["-u", user, "--", process.execPath, "-e",
      `const c = require("net").connect("/run/dorack-agent-update.sock").on("error", e => { console.log(e.code); }); c.on("close", () => process.exit()); c.end(${JSON.stringify(text)})`]);
    assert.match((await knock("somebody", "x\n")).output, /EACCES/);
    console.log("ok: no other account can connect");
    const old = readFileSync(join(folder, "0.4.0", "dorack-agent-release.txt"), "utf8");
    for (const text of ["", "\n", "x".repeat(100_000), "dorack-agent 0.8.0; reboot\n", old, old + "x"]) await knock("dorack-agent", text);
    await until("the agent's own account cannot make it install anything else", r => r.version === "0.5.0");
    const write = await run("runuser", ["-u", "dorack-agent", "--", "sh", "-c", `echo x > ${home}/bin/dorack-agent || echo x > /var/lib/dorack-agent-update/attempts.json || systemctl restart dorack-agent --no-ask-password`]);
    assert.notEqual(write.code, 0);
    console.log("ok: nor write the program, nor restart the service");
    // The power goes out while a new version is being watched.
    order = "0.8.0";
    given = { "dorack-agent-release.txt": ["0.8.0", "dorack-agent-release.txt"] };
    execFileSync("sh", ["-c", "rm -f " + attempts]);
    // It is written down before the program is replaced. Before that nothing would have to be finished.
    const wanted = readFileSync(join(folder, "0.8.0", file));
    for (const end = Date.now() + 30_000; !existsSync(attempts) || !readFileSync(program).equals(wanted); await sleep(20)) assert.ok(Date.now() < end, "the update does not begin");
    await good("systemctl", "kill", "--signal=KILL", "dorack-agent-update.service");
    order = undefined;
    assert.match(readFileSync(attempts, "utf8"), /"trying"/);
    await good("systemctl", "restart", "dorack-agent-update.service");
    await until("an update that was interrupted is finished at the next start",
      r => r.version === "0.8.0" && /"updated"/.test(readFileSync(attempts, "utf8")));
  } else await ask("0.8.0", "the next release is installed", r => r.version === "0.8.0");

  await until("the busiest programs are listed", r => r.processes?.state === "on" && r.processes.top?.length > 0, 90);
  if (!windows) {
    const { top } = last.processes;
    assert.ok(top.every(p => p.name && p.count > 0 && p.memory >= 0) && !JSON.stringify(top).includes(folder), JSON.stringify(top));
  }

  await good(program, "updates", "off");
  await until("updates can be turned off here", r => r.update?.state === "off");
  fetched = [];
  order = "0.9.0";
  await sleep(3000);
  order = undefined;
  assert.deepEqual(fetched, []);
  await good(program, "processes", "off");
  if (windows) await good("sc.exe", "stop", "dorack-agent");
  else await good("systemctl", "stop", "dorack-agent");
  for (let wait = 0; !last.stopping && wait < 50; wait++) await sleep(100);
  assert.equal(last.stopping, "agent");
  console.log("ok: the last report says that only the agent was stopped");
} finally {
  // On Windows install.ps1 deletes the program afterwards. It cannot do that itself.
  if (existsSync(program)) console.log((await run(windows ? join(folder, "0.4.0", file) : program, ["uninstall"])).output.trim());
  standIn.close();
}
if (windows) {
  for (const name of ["dorack-agent", "dorack-agent-update"]) assert.match((await run("sc.exe", ["query", name])).output, /1060/, name + " is still there");
  assert.deepEqual(readdirSync(home), ["dorack-agent.exe"]);
  rmSync(home, { recursive: true, maxRetries: 10, retryDelay: 500 });
} else assert.deepEqual(places.filter(existsSync), []);
console.log("ok: removing the agent leaves nothing behind");
