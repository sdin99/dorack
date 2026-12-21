// Run from the checkout with Node 22+ and Docker Compose v2. No daemon needed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";

const home = mkdtempSync(join(tmpdir(), "dorack-setup-"));
const file = join(home, ".dorack", "compose.env");
const env = { ...process.env, HOME: home, USERPROFILE: home };
for (const key of Object.keys(env)) {
  if (/^(SORACK_|POSTGRES_|COMPOSE_)/i.test(key)) delete env[key];
}
const init = () => spawnSync(process.execPath, ["scripts/init-compose.mjs"], { env, encoding: "utf8" });
const proxy = {
  SORACK_SUMMARY_HOST: "mcp.example.com",
  SORACK_MCP_UI_ORIGIN: "https://admin.example.com",
  SORACK_SUMMARY_TRUSTED_PROXY_IP: "192.0.2.10",
};
function config(enabled, values) {
  const files = ["-f", "compose.test.yaml"];
  if (enabled) files.push("-f", "compose.mcp.yaml");
  const result = spawnSync("docker", ["compose", "--env-file", file, ...files, "config", "--format", "json"],
    { env: { ...env, ...values }, encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}
try {
  const template = parseEnv(readFileSync(".env.example", "utf8"));
  for (const key of ["POSTGRES_PASSWORD", "SORACK_ADMIN_PASSWORD", "SORACK_AUTH_SECRET"]) {
    assert.equal(template[key], "", "never ship a working password or signing secret");
  }
  // Never run this test against the operator's real home directory.
  const probe = spawnSync(process.execPath, ["-p", "require('node:os').homedir()"], { env, encoding: "utf8" });
  assert.equal(probe.stdout.trim(), home);
  const first = init();
  assert.equal(first.status, 0);
  const raw = readFileSync(file, "utf8");
  const values = parseEnv(raw);
  const secrets = ["POSTGRES_PASSWORD","SORACK_ADMIN_PASSWORD","SORACK_AUTH_SECRET","SORACK_GIT_TOKEN_KEY"]
    .map(key => values[key]);
  assert.equal(new Set(secrets).size, 4);
  assert.equal(Buffer.from(values.SORACK_GIT_TOKEN_KEY, "base64").length, 32);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0);
  const second = init();
  assert.notEqual(second.status, 0);
  assert(readFileSync(file, "utf8") === raw, "existing settings changed");
  for (const secret of secrets) {
    assert(secret.length >= 32);
    assert(![first, second].some(r => (r.stdout + r.stderr).includes(secret)));
  }

  const services = enabled => {
    const result = config(enabled, proxy);
    assert.equal(result.status, 0, "Compose configuration failed");
    return JSON.parse(result.stdout).services;
  };
  const initial = services(false);
  const opted = services(true);
  const base = initial.sorack, mcp = opted.sorack;
  assert(!Object.keys(base.environment).some(k => /^SORACK_(SUMMARY|MCP)_/.test(k)));
  assert.equal(base.environment.SORACK_COOKIE_SECURE, "false");
  assert.equal(mcp.environment.SORACK_COOKIE_SECURE, "true");
  assert.equal(mcp.environment.SORACK_SUMMARY_API_ENABLED, "true");
  assert.equal(mcp.environment.SORACK_SUMMARY_TRANSPORT, "proxy");
  assert.equal(mcp.ports.length, 1);
  assert.equal(mcp.ports[0].host_ip, "127.0.0.1");
  assert.deepEqual(mcp.ports, base.ports);
  assert.deepEqual(mcp.volumes, base.volumes);
  assert.deepEqual(opted.postgres.volumes, initial.postgres.volumes);
  assert(!opted.postgres.ports?.length);
  for (const [key, value] of Object.entries(proxy)) {
    assert.equal(mcp.environment[key], value);
    const missing = config(true, { ...proxy, [key]: "" });
    assert(missing.status !== 0 && missing.stderr.includes(key));
  }
  console.log("ok: private first boot, protected secrets, explicit MCP settings and unchanged ports and volumes");
} finally {
  rmSync(home, { recursive: true, force: true });
}
