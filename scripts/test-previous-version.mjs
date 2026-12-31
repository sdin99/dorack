// After an update the version before has to work as well, on the database that
// the new one has changed. On Kubernetes that is the way back when an update
// goes wrong: only the version is put back, not the data. Needs Docker.
//
//   node scripts/test-previous-version.mjs <image before> <image after>
//
// If a release cannot keep this, its notes have to say so.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const [before, after] = process.argv.slice(2);
assert.ok(before && after, "say which image was there before, and which one comes after");
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8"), name = "dorack-previous-" + process.pid, POSTGRES = /image: (postgres:\S+)/.exec(source("compose.yaml"))[1];
const values = { POSTGRES_HOST: "postgres", POSTGRES_DB: "dorack", POSTGRES_USERNAME: "dorack", POSTGRES_PASSWORD: "test-only", DORACK_AUTH_SECRET: randomBytes(32).toString("base64"),
  DORACK_GIT_TOKEN_KEY: randomBytes(32).toString("base64"), DORACK_ADMIN_PASSWORD: "test-only-password", DORACK_COOKIE_SECURE: "false" };

/** Dorack as this image, on the same database and runbooks as the other. */
async function start(image) {
  docker("run", "-d", "--name", name + "-app", "--network", name, "-p", "127.0.0.1::3001", "-v", name + ":/runbooks", ...Object.entries(values).flatMap(([key, value]) => ["-e", key + "=" + value]), image);
  const base = "http://" + docker("port", name + "-app", "3001/tcp").split("\n")[0];
  for (const end = Date.now() + 90_000; !await fetch(base + "/api/health").then(answer => answer.ok, () => false); await sleep(300)) assert.ok(Date.now() < end, image + " does not start");
  let cookie;
  const ask = async (method, path, body) => {
    const answer = await fetch(base + path, { method, signal: AbortSignal.timeout(20_000), body: body && JSON.stringify(body), headers: { origin: base, ...(body && { "content-type": "application/json" }), ...(cookie && { cookie }) } });
    cookie ??= answer.headers.getSetCookie()[0]?.split(";")[0];
    // The one with the events never ends.
    if (answer.headers.get("content-type")?.startsWith("text/event-stream")) return answer.body.cancel().then(() => ({ status: answer.status }));
    return { status: answer.status, body: await answer.json().catch(() => null) };
  };
  const good = async (...args) => { const { status, body } = await ask(...args); assert.ok(status < 300, `${args[0]} ${args[1]}: ${status} ${JSON.stringify(body)}`); return body; };
  await good("POST", "/api/auth/login", { username: "admin", password: values.DORACK_ADMIN_PASSWORD });
  return { ask, good };
}
const makes = async ({ good }, id) => {
  await good("POST", "/api/nodes", { id, name: id, label: id, type: "host" });
  await good("PATCH", "/api/nodes/" + id, { name: id + " changed" });
  await good("POST", "/api/runbooks", { id, title: id, content: "# " + id, body: "# " + id });
};
const migrations = () => Number(docker("exec", name + "-postgres", "psql", "-U", "dorack", "-Atc", "select count(*) from drizzle.__drizzle_migrations"));

try {
  docker("network", "create", name);
  docker("run", "-d", "--name", name + "-postgres", "--network", name, "--network-alias", "postgres", "--tmpfs", "/var/lib/postgresql/data", "-e", "POSTGRES_USER=dorack", "-e", "POSTGRES_PASSWORD=" + values.POSTGRES_PASSWORD, POSTGRES);
  for (const end = Date.now() + 60_000; ; await sleep(300)) {
    try { docker("exec", name + "-postgres", "pg_isready", "-h", "127.0.0.1", "-U", "dorack"); break; } catch (error) { if (Date.now() > end) throw error; }
  }
  const counts = [];
  for (const [image, id] of [[before, "from-before"], [after, "from-after"]]) {
    await makes(await start(image), id);
    counts.push(migrations());
    docker("rm", "-f", name + "-app");
  }
  assert.ok(counts[1] >= counts[0], "the second image is the older one");

  // Back again. A page that the version before does not have yet is fine.
  const old = await start(before);
  const pages = [...source("api/src/lib/access.ts").matchAll(/"GET ([^":]+)"/g)].map(([, page]) => page), seen = { ok: 0 };
  for (const page of pages) {
    const { status, body } = await old.ask("GET", page);
    assert.ok(status < 500, `${page}: ${status} ${JSON.stringify(body)}`);
    if (status < 300) seen.ok++;
  }
  assert.ok(seen.ok > pages.length / 2, `only ${seen.ok} of ${pages.length} pages answer`);
  await makes(old, "back-again");
  const { nodes } = await old.good("GET", "/api/inventory");
  for (const id of ["from-before", "from-after", "back-again"]) {
    assert.ok(nodes.some(node => node.id === id), id + " is gone");
    await old.good("GET", "/api/runbooks/" + id);
    await old.good("DELETE", "/api/nodes/" + id);
  }
  const log = docker("logs", name + "-app");
  assert.doesNotMatch(log, /column .* does not exist|violates .* constraint/);
  assert.equal(migrations(), counts[1]);
  console.log(`ok: the version before works with ${counts[1]} migrations, where it knows ${counts[0]} (${seen.ok} pages)`);
} catch (error) {
  try { console.error(docker("logs", "--tail", "40", name + "-app")); } catch { /* it is not there */ }
  throw error;
} finally {
  for (const args of [["rm", "-f", "-v", name + "-app"], ["rm", "-f", "-v", name + "-postgres"], ["volume", "rm", name], ["network", "rm", name]]) try { docker(...args); } catch { /* not there */ }
}
