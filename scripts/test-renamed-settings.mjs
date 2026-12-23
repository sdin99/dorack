// Usage: pnpm build && node scripts/test-renamed-settings.mjs
// An installation that still has SORACK_ settings must stop with their new
// names. Kubernetes adds SORACK_SERVICE_HOST and similar on its own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const target = pathToFileURL(resolve("api/dist/lib/env.js")).href;
function start(extra) {
  const env = { ...process.env, POSTGRES_USERNAME: "test", POSTGRES_PASSWORD: "test",
    DORACK_AUTH_SECRET: "test-secret", DORACK_GIT_TOKEN_KEY: Buffer.alloc(32).toString("base64"), ...extra };
  return spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(target)})`],
    { env, encoding: "utf8" });
}

const old = start({ SORACK_GIT_TOKEN_KEY: "keep-private", SORACK_AUTH_SECRET: "keep-private" });
assert.equal(old.status, 1);
assert.match(old.stderr, /SORACK_AUTH_SECRET -> DORACK_AUTH_SECRET, SORACK_GIT_TOKEN_KEY -> DORACK_GIT_TOKEN_KEY/);
assert(!(old.stdout + old.stderr).includes("keep-private"), "a setting's value was printed");

const injected = start({ SORACK_SERVICE_HOST: "192.0.2.1", SORACK_PORT: "tcp://192.0.2.1:80",
  SORACK_POSTGRES_SERVICE_HOST: "192.0.2.2", SORACK_POSTGRES_PORT_5432_TCP: "tcp://192.0.2.2:5432" });
assert.equal(injected.status, 0, injected.stderr);
console.log("renamed settings: ok");
