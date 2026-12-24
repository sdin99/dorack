// Dedicated, unpublished, disposable Compose project. No caller-supplied targets.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { verify } from "./verify.mjs";
import { proxyAdapter } from "./proxy.mjs";

const product = process.argv[2] ?? "traefik";
if (!["traefik", "nginx", "caddy"].includes(product) || process.argv.length > 3) {
  throw Error("Usage: node run.mjs [traefik|nginx|caddy]");
}
const secret = () => randomBytes(24).toString("hex");
const project = "dorack-proxy-" + secret().slice(0, 12);
const cwd = fileURLToPath(new URL(".", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), project + "-"));
const allow = join(dir, "allow");
const env = { ...process.env, READS_ENABLED: "false", FIXTURES: dir.replaceAll("\\", "/"), ADMIN_PASS: secret(),
  AUTH_SECRET: secret(), DB_PASS: secret() };
const args = ["compose", "--env-file", join(dir, "empty"), "-p", project, "-f", "compose.yaml",
  "-f", product + "/compose.yaml"];
const workers = new Map();
const report = (name, ok) => {
  console.log((ok ? "PASS " : "FAIL ") + name);
  if (!ok) process.exitCode = 1;
};
function exec(command, argv, input) {
  const r = spawnSync(command, argv, { cwd, env, input, encoding: "utf8", timeout: 240_000,
    windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  // Raw subprocess output may contain headers, SQL or other sensitive data.
  if (r.status !== 0) throw Error("command");
  return (argv.includes("logs") || argv.at(-1) === "-v" ? r.stdout + r.stderr : r.stdout).trim();
}
const compose = (...argv) => exec("docker", [...args, ...argv]);
const sql = query => exec("docker", [...args, "exec", "-T", "db", "psql", "-XAtq",
  "-v", "ON_ERROR_STOP=1", "-U", "fixture", "-d", "summary_proxy_test"], query);
function probe(role) {
  const child = spawn("docker", [...args, "exec", "-T", role, "node", "/probe.mjs", role],
    { cwd, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  workers.set(role, child);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.stdin.on("error", () => child.kill());
  return async input => {
    const timeout = setTimeout(() => child.kill(), 25_000);
    try {
      child.stdin.write(JSON.stringify(input) + "\n");
      return JSON.parse((await lines.next()).value);
    } finally { clearTimeout(timeout); }
  };
}

let phase = "temporary certificate";
let started = false, built = false;
try {
  writeFileSync(join(dir, "empty"), "");
  exec(process.env.OPENSSL ?? "openssl", ["req", "-x509", "-newkey", "ec",
    "-pkeyopt", "ec_paramgen_curve:prime256v1", "-noenc", "-days", "1",
    "-subj", "/CN=summary.example.com", "-addext", "subjectAltName=DNS:summary.example.com,DNS:admin.example.com",
    "-addext", "basicConstraints=critical,CA:FALSE", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")]);
  phase = "isolated build";
  const config = JSON.parse(compose("config", "--format", "json"));
  if (Object.values(config.services).some(s => s.ports?.length || s.network_mode) ||
      Object.values(config.networks).some(n => !n.internal)) throw Error("isolation");
  started = true;
  compose("build", "app");
  built = true;
  phase = "compose startup";
  compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "70");
  phase = "proxy initialization";
  const adapter = proxyAdapter(product, compose, allow);
  console.log("HTTP/1.1", config.services.proxy.image, config.services.db.image);
  console.log("app", exec("docker", ["image", "inspect", project + "-app", "--format", "{{.Id}}"]));
  phase = "contract";
  const logs = service => compose("logs", "--no-color", "--no-log-prefix", service);
  await verify({
    report, sql, logs, password: env.ADMIN_PASS, secrets: [env.ADMIN_PASS, env.DB_PASS, env.AUTH_SECRET], probe,
    ...adapter,
    stage: value => { phase = value; },
    stopDisabled: () => compose("stop", "-t", "4", "app"),
    enable: () => {
      env.READS_ENABLED = "true";
      compose("up", "--no-deps", "--no-build", "-d", "--wait", "--wait-timeout", "60", "app");
    },
    stopDb: () => compose("stop", "-t", "8", "db"),
    startDb: () => compose("up", "--no-deps", "-d", "--wait", "db"),
  });
} catch {
  report(phase + " (remaining checks incomplete)", false);
} finally {
  for (const child of workers.values()) child.stdin.end();
  if (started) {
    try {
      compose("down", "-t", "3", "--volumes");
      if (built) exec("docker", ["image", "rm", project + "-app"]);
      report("isolated project removed", true);
    } catch { report("cleanup " + project, false); }
  }
  for (const file of ["empty", "key.pem", "cert.pem", "allow"]) rmSync(join(dir, file), { force: true });
  rmdirSync(dir);
}
