// Follows the install, backup and restore steps of the guide:
//   node scripts/test-compose-install.mjs <compose.yaml> [port]
// Runs in its own Compose project and removes it afterwards. Needs Bash.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";

const [file, port = "18399"] = process.argv.slice(2);
if (!file) throw new Error("Usage: node scripts/test-compose-install.mjs <compose.yaml> [port]");

const dir = mkdtempSync(join(tmpdir(), "dorack-install-"));
const env = { ...process.env, COMPOSE_PROJECT_NAME: "dorack-install-test" };
for (const key of Object.keys(env)) if (/^(DORACK_(?!IMAGE)|POSTGRES_)/.test(key)) delete env[key];
const options = { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
const sh = command => execFileSync("bash", ["-euo", "pipefail", "-c", command], options);
const settings = join(dir, ".env"), base = `http://127.0.0.1:${port}`;

let cookie = "";
// The restore replaces the container, so no connection is kept for later.
const fresh = { connection: "close" };

async function api(method, path, body) {
  const response = await fetch(base + path, {
    method, headers: { ...fresh, cookie, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  assert(response.ok, `${method} ${path}: ${response.status}`);
  return response;
}
async function signIn() {
  const values = parseEnv(readFileSync(settings, "utf8"));
  const response = await api("POST", "/api/auth/login",
    { username: values.DORACK_ADMIN_USERNAME, password: values.DORACK_ADMIN_PASSWORD });
  cookie = response.headers.get("set-cookie").split(";")[0];
}
const has = async path => {
  const response = await fetch(base + path, { headers: { ...fresh, cookie } });
  assert([200, 404].includes(response.status), `${path}: ${response.status}`);
  return response.ok;
};

try {
  copyFileSync(file, join(dir, "compose.yaml"));
  const said = spawnSync("bash", ["-c", "docker compose run --rm init >> .env"], options);
  assert.equal(said.status, 0, said.stderr);
  assert.match(said.stderr, /From another computer: https:/);
  const first = readFileSync(settings, "utf8");
  assert(!first.includes("From another computer"), "init wrote its advice into the settings");
  const again = spawnSync("bash", ["-c", "docker compose run --rm init >> .env"], options);
  assert.equal(again.status, 1, "init must refuse to add a second set of secrets");
  assert(readFileSync(settings, "utf8") === first, "init changed existing settings");

  appendFileSync(settings, `DORACK_BIND_PORT=${port}\nDORACK_PROXMOX_USER='a$b'\n`);
  sh("docker compose up -d --wait");
  const [published] = JSON.parse(sh("docker compose config --format json")).services.dorack.ports;
  assert.equal(published.host_ip, "127.0.0.1");
  assert.equal(sh("docker compose exec -T dorack printenv DORACK_PROXMOX_USER").trim(), "a$b");
  assert.match(sh("docker compose logs dorack"), /\[health\] collector on/);
  await signIn();
  await api("POST", "/api/nodes", { id: "kept", name: "kept", type: "host" });
  await api("POST", "/api/runbooks", { title: "Kept", content: "# Kept\n" });

  sh("docker compose exec -T postgres pg_dump -U dorack -Fc dorack > dorack.dump");
  sh("docker compose exec -T dorack tar -C /runbooks -cf - . > runbooks.tar");
  await api("POST", "/api/nodes", { id: "later", name: "later", type: "host" });
  await api("POST", "/api/runbooks", { title: "Later", content: "# Later\n" });

  // A new server: the volumes are gone, the files of the backup are here.
  sh("docker compose down -v");
  sh(`docker compose up -d --wait postgres
docker compose stop dorack
docker compose exec -T postgres dropdb -U dorack --force dorack
docker compose exec -T postgres createdb -U dorack dorack
docker compose exec -T postgres pg_restore -U dorack -d dorack < dorack.dump
docker compose run --rm -T --no-deps dorack sh -c 'find /runbooks -mindepth 1 -delete; tar -C /runbooks -xf -' < runbooks.tar
docker compose up -d --wait`);
  await signIn();
  assert(await has("/api/nodes/kept") && await has("/api/runbooks/kept"), "the backup was not restored");
  assert(!await has("/api/nodes/later") && !await has("/api/runbooks/later"), "newer data survived the restore");
  console.log("ok: installed, protected its secrets, monitored, backed up and restored");
} catch (error) {
  if (error.stderr) console.error(error.stderr);
  console.error(spawnSync("bash", ["-c", "docker compose logs --tail 40 dorack"], options).stdout);
  throw error;
} finally {
  spawnSync("bash", ["-c", "docker compose down -v"], options);
  rmSync(dir, { recursive: true, force: true });
}
