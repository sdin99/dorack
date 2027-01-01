// Runs the tests that need no browser, each in a process of its own:
//   node scripts/run-tests.mjs rules       after "pnpm build"
//   node scripts/run-tests.mjs database    also needs a disposable PostgreSQL
// Every database test gets a new database on the server in POSTGRES_HOST,
// which must be called "postgres", with the superuser "lab". The names are the
// ones the tests insist on. Never point this at the server of an installation.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, openSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)), api = join(root, "api");

const rules = ["agent-reports", "ai-view", "causes", "check-messages", "compose-setup", "current-health", "custom-software",
  "database-clusters", "disk-alerts", "disks", "events", "history", "jobs", "map-collapse", "map-collapse --self-test",
  "mcp-check", "mcp-protocol", "monitoring-page", "node-icons", "node-icons --self-test", "notify", "outages",
  "platform-tier-and-runson", "platform-tier-and-runson --self-test", "release-app", "renamed-settings", "reports", "service-software",
  "sign-in", "slug", "software-policy", "status-summary", "summary-tls-notice", "update-backup", "update-overlay", "update-script", "usage", "validate", "web-branding",
  "web-branding --self-test"];

// piped: read from standard input inside api/. server: talks to a running Dorack.
const piped = { piped: true, database: "node_retry_test" }, summary = { piped: true, database: "summary_c1_test" };
const database = {
  "agent-queue": piped, "ai-monitoring": piped, "ai-nodes": piped, "disk-alerts-api": piped, "disks-api": piped, "dorack-update": piped,
  "health-api": piped, "history-api": piped, "incidents": piped, "process-retention": piped, "reports-api": piped,
  "access": { ...piped, server: true }, "jobs-api": { ...piped, server: true }, "node-retry": { ...piped, server: true }, "topology-history": { ...piped, server: true },
  "node-archive": { database: "node_archive_test", server: true }, "summary-keys": { database: "summary_keys_test", server: true },
  "edge-integrity": { database: "edge_integrity_test" }, "discovery": { database: "discovery_test" },
  "ai-connections": summary, "ai-tokens": summary, "external-summary": summary,
};

const elsewhere = {
  "agent-dorack": "agent workflow", "agent-install": "agent workflow", "agent-install-windows": "agent workflow", "agent-update": "agent workflow",
  "compose-install": "release workflow", "previous-version": "release workflow", "update": "release workflow", "k8s-shapes": "needs a cluster",
  "summary-direct": "scripts/summary-access.md", "summary-https": "scripts/summary-access.md", "summary-rotation": "scripts/summary-access.md",
  ...Object.fromEntries(["completion", "first-read", "issuer", "permissions", "pickup", "proof", "recovery", "registration", "transport"]
    .map(name => ["mcp-" + name, "scripts/mcp-lab"])),
};

// A test that nobody lists is a test that nobody runs.
const listed = new Set([...rules.map(t => t.split(" ")[0]), ...Object.keys(database), ...Object.keys(elsewhere)]);
const there = readdirSync(join(root, "scripts")).map(f => /^test-(.+)\.mjs$/.exec(f)?.[1]).filter(Boolean);
const odd = [...there.filter(t => !listed.has(t)), ...[...listed].filter(t => !there.includes(t))];
if (odd.length) { console.error("Not in the lists of scripts/run-tests.mjs, or not there any more: " + odd.join(", ")); process.exit(1); }

const run = (args, options = {}) => new Promise(done => {
  const { input, limit = 120_000, ...rest } = options, child = spawn(process.execPath, args, { cwd: root, ...rest, stdio: [input ?? "ignore", "pipe", "pipe"] });
  let text = ""; for (const stream of [child.stdout, child.stderr]) stream.on("data", part => { text += part; });
  const timer = setTimeout(() => { text += "\nstopped after " + limit / 1000 + " seconds"; child.kill("SIGKILL"); }, limit);
  child.on("close", code => { clearTimeout(timer); done({ ok: code === 0, text }); });
});
let failed = 0;
async function report(name, test) {
  const start = Date.now(), { ok, text } = await test();
  console.log((ok ? "ok      " : "FAILED  ") + name + "  " + ((Date.now() - start) / 1000).toFixed(1) + " s");
  if (!ok) { failed++; console.log(text.trimEnd().split("\n").slice(-60).join("\n")); }
}
const script = name => join(root, "scripts", "test-" + name + ".mjs");

async function onDatabase(name, { piped, server, database }) {
  const env = { ...process.env, PGPORT: process.env.POSTGRES_PORT ?? "5432", POSTGRES_DB: database, DORACK_AUTH_SECRET: "test-only-secret-".padEnd(48, "0"), DORACK_COOKIE_SECURE: "false",
    DORACK_HEALTH_ENABLED: "false", DORACK_SUMMARY_API_ENABLED: "false", DORACK_ADMIN_USERNAME: "lab", DORACK_ADMIN_PASSWORD: "test-only-password",
    DORACK_RUNBOOKS_DIR: mkdtempSync(join(tmpdir(), "dorack-test-")), DORACK_STATIC_DIR: join(root, "web/public"), SUMMARY_TEST: "disposable", SUMMARY_KEYS_TEST: "disposable", PORT: "3001" };
  await sql.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`); await sql.unsafe(`CREATE DATABASE "${database}"`);
  const migrated = await run(["dist/db/migrate.js"], { cwd: api, env }); if (!migrated.ok) return migrated;
  let app, log = "";
  if (server) {
    app = spawn(process.execPath, ["dist/server.js"], { cwd: api, env, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [app.stdout, app.stderr]) stream.on("data", part => { log += part; });
    for (let i = 0; ; i++) {
      if (await fetch("http://127.0.0.1:3001/api/health").then(r => r.ok, () => false)) break;
      if (i === 150 || app.exitCode !== null) { app.kill("SIGKILL"); return { ok: false, text: "The server did not start.\n" + log }; }
      await wait(200);
    }
  }
  const result = piped ? await run(["--input-type=module"], { cwd: api, env, input: openSync(script(name)) }) : await run([script(name)], { cwd: api, env });
  if (app) { app.kill("SIGKILL"); if (!result.ok) result.text += "\n--- server ---\n" + log.split("\n").slice(-20).join("\n"); }
  return result;
}

let sql;
if (process.argv[2] === "rules") {
  const queue = [...rules];
  await Promise.all(Array.from({ length: availableParallelism() }, async () => {
    for (let test; test = queue.shift();) { const [name, ...args] = test.split(" "); await report(test, () => run([script(name), ...args])); }
  }));
} else if (process.argv[2] === "database") {
  // tsc leaves the .sql files behind.
  cpSync(join(api, "src/db/migrations"), join(api, "dist/db/migrations"), { recursive: true });
  const postgres = createRequire(join(api, "package.json"))("postgres");
  sql = postgres({ host: process.env.POSTGRES_HOST, port: Number(process.env.POSTGRES_PORT ?? 5432), username: process.env.POSTGRES_USERNAME,
    password: process.env.POSTGRES_PASSWORD, database: "postgres", max: 1, onnotice() {} });
  // One after the other: they share a port and the names of their databases.
  for (const [name, needs] of Object.entries(database)) await report(name, () => onDatabase(name, needs));
  await sql.end();
} else { console.error("Usage: node scripts/run-tests.mjs rules | database"); process.exit(2); }
console.log(failed ? failed + " failed" : "all passed"); process.exitCode = failed ? 1 : 0;
