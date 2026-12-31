// Updates real installations with update.sh, and lets some of them go wrong:
//   node scripts/test-update.mjs <compose.yaml before> <compose.yaml after> [port]
// Both name an image of a release. Each case has a Compose project of its own
// that is removed afterwards. Needs a POSIX shell.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { makeUpdate } from "../packaging/make-update.mjs";

const [before, after, port = "18420"] = process.argv.slice(2);
if (!after) throw new Error("Usage: node scripts/test-update.mjs <compose.yaml before> <compose.yaml after> [port]");
const [old, next] = [before, after].map(file => readFileSync(file, "utf8"));
const imageOf = text => /^ {2}image: (ghcr\.io\/sdin99\/dorack:[\d.]+@.+)$/m.exec(text)[1], versionOf = text => /:([\d.]+)@/.exec(imageOf(text))[1];
const [was, will] = [versionOf(old), versionOf(next)];
const SHELL = process.env.UPDATE_SHELL ?? "sh";

/** One installation. Only what the case needs is in it, so that all can run at once. */
class Install {
  constructor(name, at) {
    this.dir = mkdtempSync(join(tmpdir(), "dorack-update-"));
    this.env = { ...process.env, COMPOSE_PROJECT_NAME: "dorack-update-test-" + name, DORACK_UPDATE_WAIT: "90" };
    for (const key of Object.keys(this.env)) if (/^(DORACK_(?!UPDATE_WAIT)|POSTGRES_)/.test(key)) delete this.env[key];
    this.port = Number(port) + at; this.base = `http://127.0.0.1:${this.port}`; this.cookie = ""; this.before = "";
  }
  /** One command does something else at one moment, until there is another one. */
  instead(command, when, act = "exit 1") {
    rmSync(join(this.dir, "bin"), { recursive: true, force: true });
    this.before = command && 'PATH="$PWD/bin:$PATH" ';
    if (!command) return;
    mkdirSync(join(this.dir, "bin"));
    writeFileSync(join(this.dir, "bin", command), `#!/bin/sh\ncase "$*" in ${when}) ${act} ;; esac\nPATH=\${PATH#*:}\nexec ${command} "$@"\n`, { mode: 0o755 });
  }
  run(command, input = "ignore") {
    return new Promise(done => {
      const child = spawn(SHELL, ["-c", command], { cwd: this.dir, env: this.env, stdio: [input, "pipe", "pipe"] });
      let text = ""; for (const stream of [child.stdout, child.stderr]) stream.on("data", part => { text += part; });
      child.on("close", code => done({ code, text }));
    });
  }
  async sh(command) { const { code, text } = await this.run(command); assert.equal(code, 0, command + "\n" + text); return text; }
  sql(query) { return this.sh(`docker compose exec -T postgres psql -U dorack -d dorack -Atc "${query}"`).then(text => text.trim()); }
  write(name, text) { writeFileSync(join(this.dir, name), text); }
  read(name) { return readFileSync(join(this.dir, name), "utf8"); }
  backups() { return existsSync(join(this.dir, "backups")) ? readdirSync(join(this.dir, "backups")).filter(name => !name.startsWith(".")).sort() : []; }
  async api(method, path, body) {
    const response = await fetch(this.base + path, { method, headers: { connection: "close", cookie: this.cookie, "content-type": "application/json" }, body: body && JSON.stringify(body) });
    assert(response.ok, `${method} ${path}: ${response.status}`);
    return response;
  }
  async signIn() {
    const values = parseEnv(this.read(".env"));
    this.cookie = (await this.api("POST", "/api/auth/login", { username: values.DORACK_ADMIN_USERNAME, password: values.DORACK_ADMIN_PASSWORD })).headers.get("set-cookie").split(";")[0];
  }
  async start() {
    this.write("compose.yaml", old);
    await this.sh("docker compose run --rm init >> .env 2>/dev/null");
    appendFileSync(join(this.dir, ".env"), `DORACK_BIND_PORT=${this.port}\n`);
    await this.sh("docker compose up -d --wait");
    await this.signIn();
    await this.api("POST", "/api/nodes", { id: "kept", name: "거실 NAS", type: "host" });
    await this.api("POST", "/api/runbooks", { title: "Kept", content: "# Kept\n" });
    this.migrations = await this.sql("select count(*) from drizzle.__drizzle_migrations");
  }
  update(text = next, version = will) { this.write("update.sh", makeUpdate(version, text)); return this.run(this.before + SHELL + " update.sh"); }
  /** Back with the backup of the script and the commands of the guide. */
  byHand(folder) {
    return this.sh(`cp backups/${folder}/* . && docker compose up -d --wait postgres && docker compose stop dorack
docker compose exec -T postgres dropdb -U dorack --force --if-exists dorack && docker compose exec -T postgres createdb -U dorack dorack
docker compose exec -T postgres pg_restore -U dorack -d dorack < dorack.dump
docker compose run --rm -T --no-deps dorack sh -c 'find /runbooks -mindepth 1 -delete; tar -C /runbooks -xf -' < runbooks.tar
docker compose up -d --wait`);
  }
  /** What was there is there, the session from before included. */
  async kept(version) {
    for (const path of ["/api/nodes/kept", "/api/runbooks/kept"]) await this.api("GET", path);
    assert.equal(versionOf(this.read("compose.yaml")), version);
    assert.equal((await this.sh("docker inspect --format '{{.Config.Image}}' $(docker compose ps -q dorack)")).trim(), imageOf(version === was ? old : next));
    assert(!existsSync(join(this.dir, "backups/.updating")), "it still says that an update is running");
  }
  async remove() { await this.run("docker compose down -v"); rmSync(this.dir, { recursive: true, force: true }); }
}

/** The new version starts, changes the database, and never becomes healthy. */
const broken = next.replace(/"fetch\('http:\/\/127\.0\.0\.1:3001\/api\/health'\).*"/, '"process.exit(1)"');
assert.notEqual(broken, next);
/** This one ends at once, again and again. */
const crashes = next.replace("    restart: unless-stopped\n", '    restart: unless-stopped\n    command: ["node", "-e", "process.exit(1)"]\n');
assert.notEqual(crashes, next);

const cases = {
  async works(it) {
    it.write("compose.override.yaml", "services:\n  dorack:\n    environment:\n      DORACK_MINE: kept\n");
    await it.sh("docker compose up -d --wait");
    for (const day of [1, 2, 3]) await it.sh(`mkdir -p backups/2026010${day}-000000-v0.0.${day} && touch backups/2026010${day}-000000-v0.0.${day}/compose.yaml`);
    await it.sh("mkdir backups/mine");
    const { code, text } = await it.update();
    assert.equal(code, 0, text);
    for (const step of ["[1/4]", "[2/4]", "[3/4]", "[4/4] " + will + " works"]) assert(text.includes(step), text);
    await it.kept(will);
    assert.equal((await it.sh("docker compose exec -T dorack printenv DORACK_MINE")).trim(), "kept", "the changes of the user are gone");
    const names = it.backups();
    assert.equal(names.length, 4); assert(names.includes("mine") && !names.includes("20260101-000000-v0.0.1"), "it keeps three backups of its own: " + names);
    const folder = names.find(name => name.endsWith("-v" + was));
    assert.deepEqual(readdirSync(join(it.dir, "backups", folder)).sort(), ["compose.yaml", "dorack.dump", "runbooks.tar"]);
    const again = await it.run(SHELL + " update.sh");
    assert.equal(again.code, 0); assert.match(again.text, /is installed already/);
    await it.byHand(folder);
    await it.kept(was);
  },
  async "never healthy"(it) {
    it.env.DORACK_UPDATE_WAIT = "20";
    const { code, text } = await it.update(broken);
    assert.equal(code, 3, text); assert.match(text, /nothing was lost/);
    await it.kept(was);
    assert.equal(await it.sql("select count(*) from drizzle.__drizzle_migrations"), it.migrations, "the database is not the one from before");
    assert.match(it.read(`backups/${it.backups()[0]}/dorack.log`), /listening on/);
  },
  async "ends at once"(it) {
    const start = Date.now(), { code, text } = await it.update(crashes);
    assert.equal(code, 3, text);
    assert(Date.now() - start < 80_000, "it waited for something that cannot get better");
    await it.kept(was);
  },
  // From then on it is up to somebody, and what they do is not undone.
  async "cannot be put back"(it) {
    it.env.DORACK_UPDATE_WAIT = "15";
    it.instead("docker", "*pg_restore*");
    const lost = await it.update(broken);
    assert.equal(lost.code, 4, lost.text); assert.match(lost.text, /could not be put back/);
    const [folder] = it.backups();
    assert(it.read(`backups/${folder}/update.log`).length > 0, "nothing says why");
    // An agent looks again whenever the server starts.
    it.instead("");
    Object.assign(it.env, { DORACK_UPDATE_WAIT: "90", DORACK_UPDATE_FINISH: "1" });
    const again = await it.update();
    assert.equal(again.code, 4, again.text);
    await it.byHand(folder);
    await it.api("POST", "/api/nodes", { id: "later", name: "Later", type: "host" });
    const over = await it.update();
    assert.equal(over.code, 3, over.text);
    await it.kept(was); await it.api("GET", "/api/nodes/later");
    delete it.env.DORACK_UPDATE_FINISH;
    const after = await it.update();
    assert.equal(after.code, 0, after.text);
    await it.kept(will); await it.api("GET", "/api/nodes/later");
  },
  // The power goes out at the worst moments. Afterwards somebody runs it again.
  async "interrupted before the backup"(it) {
    await it.sh("mkdir -p backups/20260101-000000-v0.0.1 && docker compose stop dorack");
    it.write("backups/.updating", "stopped backups/20260101-000000-v0.0.1\n");
    const stopped = await it.update();
    assert.equal(stopped.code, 0, stopped.text); assert.match(stopped.text, /was interrupted/);
    await it.kept(will);
    assert.equal(it.backups().length, 1, "half a backup was kept");
  },
  async "interrupted while putting back"(it) {
    assert.equal((await it.update()).code, 0);
    // The database is gone already.
    const folder = "backups/" + it.backups()[0];
    await it.sh("docker compose stop dorack && docker compose exec -T postgres dropdb -U dorack --force dorack");
    it.write("backups/.updating", `returning ${folder}\n`);
    // An agent only wants it to be over. Somebody who runs it again wants the new version.
    it.env.DORACK_UPDATE_FINISH = "1";
    const over = await it.update();
    assert.equal(over.code, 3, over.text);
    await it.kept(was);
    const nothing = await it.update();
    assert.equal(nothing.code, 1, nothing.text); assert.match(nothing.text, /was interrupted/);
    await it.sh("docker compose stop dorack");
    it.write("backups/.updating", `returning ${folder}\n`);
    delete it.env.DORACK_UPDATE_FINISH;
    const returning = await it.update();
    assert.equal(returning.code, 0, returning.text);
    await it.kept(will);
  },
  async "interrupted before the start"(it) {
    assert.equal((await it.update()).code, 0);
    it.write("backups/.updating", `replaced backups/${it.backups()[0]}\n`);
    await it.sh("docker compose stop dorack");
    const replaced = await it.update();
    assert.equal(replaced.code, 0, replaced.text); assert.match(replaced.text, /is installed already/);
    await it.kept(will);
    // Somebody had it running again long ago. The backup is older than what is there.
    await it.api("POST", "/api/nodes", { id: "later", name: "Later", type: "host" });
    it.write("backups/.updating", `returning backups/${it.backups()[0]}\n`);
    const running = await it.update();
    assert.equal(running.code, 0, running.text);
    await it.kept(will); await it.api("GET", "/api/nodes/later");
    // Nothing but a backup is ever removed because that file says so.
    for (const name of ["/", "backups/../mine", "backups/20260101-000000-v0.0.1/../../mine", "mine", ""]) {
      it.write("backups/.updating", `stopped ${name}\n`);
      const odd = await it.update();
      assert.equal(odd.code, 1, odd.text); assert.match(odd.text, /does not name a backup/);
    }
    rmSync(join(it.dir, "backups/.updating"));
  },
  async refuses(it) {
    const refused = async (words, act = () => it.update(), ends = 1) => { const { code, text } = await act(); assert.equal(code, ends, text); assert.match(text, words); await it.kept(was); assert.equal(it.backups().length, 0); };
    it.write("compose.yaml", old.replace("127.0.0.1}", "0.0.0.0}"));
    await refused(/changed by hand/, undefined, 5);
    it.write("compose.yaml", old);
    await refused(/new major version of PostgreSQL/, () => it.update(next.replace(/postgres:17\./, "postgres:18.")), 8);
    await refused(/newer than/, () => it.update(next.replace(`dorack:${will}@`, "dorack:0.0.1@"), "0.0.1"));
    it.write("compose.yaml", old.replace(`dorack:${was}@`, "dorack:0.0.2@"));
    { const { code, text } = await it.update(); assert.equal(code, 1); assert.match(text, /compose\.yaml names 0\.0\.2, but/); }
    it.write("compose.yaml", old);
    // Somebody's own image would stay, and the update would only look like one.
    await it.sh(`docker tag ${imageOf(old).replace(/:[\d.]+@/, "@")} dorack-update-test:own`);
    it.write("compose.override.yaml", "services:\n  dorack:\n    image: dorack-update-test:own\n");
    await it.sh("docker compose up -d --wait");
    { const { code, text } = await it.update(); assert.equal(code, 1); assert.match(text, /runs from dorack-update-test:own/); }
    rmSync(join(it.dir, "compose.override.yaml"));
    await it.sh("docker compose up -d --wait && docker image rm dorack-update-test:own");
    it.write("more.yaml", "services:\n  dorack:\n    environment:\n      DORACK_MINE: kept\n");
    await it.sh("docker compose -f compose.yaml -f more.yaml up -d --wait");
    await refused(/COMPOSE_FILE=.*compose\.yaml.*more\.yaml/);
    await it.sh("docker compose up -d --wait");
    // The disk is full after the backup.
    it.instead("mv", "*compose.yaml");
    await refused(/Nothing was changed, and .* runs again/);
    // The database belongs to Dorack, and this script to root.
    it.instead("docker", "*pg_database_size*", "echo 'PATH[$(touch taken)]'; exit 0");
    await refused(/database does not answer/);
    assert(!existsSync(join(it.dir, "taken")), "what the database says was run");
    it.instead("");
    const missing = next.replace(/(sdin99\/dorack:[\d.]+@sha256:)[0-9a-f]{64}/, "$1" + "0".repeat(64));
    it.instead("docker", "pull*", "echo >>pulls");
    await refused(/could not be downloaded/, () => it.update(missing), 6);
    assert.equal(it.read("pulls"), "\n\n\n", "it asks a registry three times");
    it.instead("");
    // A folder with the same files that Dorack does not run from, as with Portainer.
    const other = new Install("refuses", 90);
    for (const name of ["compose.yaml", ".env"]) other.write(name, it.read(name));
    const { code, text } = await other.update();
    rmSync(other.dir, { recursive: true, force: true });
    assert.equal(code, 1); assert.match(text, /was started from/);
    if (process.platform === "linux") {
      // Two at once: the second leaves everything alone.
      const holder = it.run("mkdir -p backups && flock backups/.lock sleep 6"); await new Promise(done => setTimeout(done, 1500));
      await refused(/another update is running/); await holder;
    }
  },
};

const only = process.env.UPDATE_CASES?.split(",");
const results = await Promise.all(Object.entries(cases).filter(([name]) => !only || only.includes(name)).map(async ([name, test], i) => {
  const it = new Install(name.replaceAll(" ", "-"), i), from = Date.now();
  try { await it.start(); await test(it); console.log(`ok      ${name}  ${((Date.now() - from) / 1000).toFixed(0)} s`); return true; }
  catch (error) { console.log(`FAILED  ${name}\n${error.stack}\n${(await it.run("docker compose ps -a; docker compose logs --tail 20 dorack")).text}`); return false; }
  finally { await it.remove(); }
}));
process.exitCode = results.every(Boolean) ? 0 : 1;
