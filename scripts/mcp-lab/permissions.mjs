// The runtime image has compiled modules under /app/dist. Run test sources
// on stdin there so relative imports resolve against this exact build.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.env.SUMMARY_TEST, "disposable");
assert.equal(process.env.POSTGRES_HOST, "postgres");
assert.equal(process.env.POSTGRES_DB, "summary_c1_test");
process.env.SORACK_ADMIN_PASSWORD = randomBytes(24).toString("hex");
process.env.SORACK_AUTH_SECRET = randomBytes(32).toString("hex");
process.env.SORACK_GIT_TOKEN_KEY = randomBytes(32).toString("base64");

if (["registration","proof","issuer"].includes(process.argv[2])) {
  const child = spawn(process.execPath, ["test-mcp-" + process.argv[2] + ".mjs"], { stdio: "inherit" });
  const [code] = await once(child, "exit");
  process.exit(code ?? 1);
}

async function run(name) {
  const source = readFileSync("/test-input/test-" + name + ".mjs", "utf8")
    .replaceAll("../api/dist/", "./dist/");
  const child = spawn(process.execPath, ["--input-type=module"], { stdio: ["pipe", "inherit", "inherit"] });
  child.stdin.end(source);
  const [code] = await once(child, "exit");
  assert.equal(code, 0, name);
}
if (process.argv[2] === "remote") {
  await run("mcp-protocol");
  await run("ai-connections");
  process.exit(0);
}
await run("status-summary");
const app = spawn(process.execPath, ["dist/server.js"], { stdio: "ignore" });
try {
  let ready = false;
  for (let i = 0; i < 150 && app.exitCode === null; ++i) {
    try { ready = (await fetch("http://127.0.0.1:3001/api/health")).ok; } catch {}
    if (ready) break;
    await delay(100);
  }
  assert(ready);
  await run("summary-keys");
} finally {
  if (app.exitCode === null) {
    app.kill();
    await once(app, "exit");
  }
}
await run("external-summary");
if (process.argv[2] === "all") await run("mcp-permissions");
