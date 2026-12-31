// Every route with every role, and what an admin can do with the others. It is
// run by scripts/run-tests.mjs next to a running server, in api/.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

assert.equal(process.env.POSTGRES_DB, "node_retry_test");
const root = pathToFileURL(process.cwd() + "/dist/").href, load = file => import(root + file);
const { ROLES, ROUTES, routeName } = await load("lib/access.js");
const { db } = await load("db/index.js"), { sql } = await import(pathToFileURL(process.cwd() + "/node_modules/drizzle-orm/index.js").href);
const rows = query => db.execute(query).then(found => [...found]);
const base = "http://127.0.0.1:3001", password = process.env.DORACK_ADMIN_PASSWORD, owner = process.env.DORACK_ADMIN_USERNAME;
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";

/** Somebody at a browser. */
function person(agent = CHROME) {
  const me = { cookie: "", async call(method, path, body, headers) {
    const stop = new AbortController(), res = await fetch(base + "/api" + path, { method, signal: stop.signal, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { cookie: me.cookie, "User-Agent": agent, ...(body !== undefined && { "Content-Type": "application/json" }), ...(path.startsWith("/summary-keys") && { "x-dorack-ui": "summary-keys", origin: base }), ...headers } });
    const set = res.headers.get("set-cookie"); if (set) me.cookie = set.split(";")[0];
    if (res.headers.get("content-type")?.startsWith("text/event-stream")) { me.stream = { res, stop }; return { status: res.status, body: null }; }
    const text = await res.text(); let parsed = text; try { parsed = JSON.parse(text); } catch { /* a file */ }
    return { status: res.status, body: parsed };
  } };
  return me;
}
async function expect(who, method, path, body, status = 200, error) {
  const answer = await who.call(method, path, body);
  assert.equal(answer.status, status, `${method} ${path}: ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`);
  if (error) assert.equal(answer.body.error, error, method + " " + path);
  return answer.body;
}
const admin = person();
await expect(admin, "POST", "/auth/login", { username: owner, password });
async function join(username, role, agent) {
  const made = await expect(admin, "POST", "/users", { username, role, ...(role === "admin" && { password }) }, 201), who = person(agent);
  Object.assign(who, { id: made.id, username, password: username + "-password" });
  assert.deepEqual(await expect(who, "POST", "/auth/invite", { token: made.token }), { username, first: true });
  assert.deepEqual(await expect(who, "POST", "/auth/invite/accept", { token: made.token, password: who.password }), { signIn: false });
  return who;
}
const signIn = async (who, status = 200, error) => expect(who, "POST", "/auth/login", { username: who.username, password: who.password }, status, error);

// ── Each route has a role ──
const server = readFileSync("dist/server.js", "utf8"), gate = server.indexOf("requireAuth, requireRole");
assert(gate > 0);
const files = new Map([...server.matchAll(/import \{ (\w+) \} from "\.\/(routes\/[\w-]+\.js)"/g)].map(([, name, file]) => [name, file]));
const mounted = [...server.slice(gate).matchAll(/app\.route\("(\/api\/[\w-]+)", (\w+)\)/g)];
assert(mounted.length > 14, "the routes of server.ts are not found any more");
assert.deepEqual([...server.slice(0, gate).matchAll(/app\.route\("([^"]+)"/g)].map(([, path]) => path), ["/api/auth", "/api/agent"], "what is open to everybody");
const real = new Map();
for (const [, prefix, name] of mounted) for (const { method, path } of (await load(files.get(name)))[name].routes) {
  if (method === "ALL") continue;
  real.set(routeName({ method, path: prefix + (path === "/" ? "" : path) }), { method, path: (prefix + (path === "/" ? "" : path)).slice(4) });
}
const named = ROLES.flatMap(role => ROUTES[role]);
assert.equal(new Set(named).size, named.length, "named twice");
assert.deepEqual([...real.keys()].filter(route => !named.includes(route)), [], "routes without a role in api/src/lib/access.ts");
assert.deepEqual(named.filter(route => !real.has(route)), [], "roles for routes that are gone");
console.log("ok: " + real.size + " routes have a role");

// ── And only that role and those above it reach it ──
const viewer = await join("viewer.one", "viewer", PHONE), editor = await join("editor.one", "editor");
const filled = path => path.replace(/:(\w+)(\{[^/]*\})?/g, (_, name, pattern) => !pattern ? (name === "action" ? "none" : "nothing-here")
  : [randomUUID(), "1", "a".repeat(64), "servers", "csv", "nothing-here"].find(one => new RegExp("^(?:" + pattern.slice(1, -1) + ")$").test(one)) ?? assert.fail("no example for " + path));
const least = new Map(ROLES.flatMap((role, i) => ROUTES[role].map(route => [route, i])));
for (const [i, who] of [viewer, editor].entries()) for (const [route, { method, path }] of real) {
  const { status, body } = await who.call(method, filled(path), method === "GET" ? undefined : {});
  who.stream?.stop.abort(); delete who.stream;
  if (least.get(route) > i) assert(status === 403 && body.error === "role", `${who.username} ${route}: ${status}`);
  else assert(status < 500 && status !== 401 && body?.error !== "role", `${who.username} ${route}: ${status}`);
}
// What nobody named, what is written in another way and what does not exist.
for (const path of ["/nothing", "/keys", "/users/", "/Users", "/nodes/archive/purge/", "/ai/pause", "//users", "/nodes/..%2fusers", "/runbooks/x/../../users"]) for (const method of ["GET", "POST"]) {
  const { status } = await editor.call(method, path, method === "GET" ? undefined : {});
  assert(status === 403 || status === 404, `editor ${method} ${path}: ${status}`);
}
for (const method of ["PUT", "HEAD", "OPTIONS"]) assert([403, 404, 204, 200].includes((await viewer.call(method, "/users")).status));
assert.notEqual((await viewer.call("HEAD", "/users")).status, 200, "a HEAD answers like the GET");
assert.equal((await person().call("GET", "/nodes")).status, 401);
console.log("ok: each role reaches what it is named for, and nothing else");

// ── Nothing secret in what a viewer gets ──
const [place] = await rows(sql`SELECT count(*)::int AS n FROM auth.users`); assert.equal(place.n, 3);
assert.deepEqual((await expect(viewer, "GET", "/auth/me")).user, { id: viewer.id, username: "viewer.one", role: "viewer" });

// The login in the address of a repository is one as well.
const gitAddress = "https://127.0.0.1:9/books.git", repository = async (who, path) => { const said = await expect(who, "GET", "/git/" + path); assert(!/secret-(one|two)/.test(JSON.stringify(said))); return said; };
await expect(admin, "PATCH", "/git/config", { enabled: true, remote: gitAddress.replace("//", "//name:secret-one@") });
let books = await repository(admin, "config"); assert.deepEqual([books.remote, books.username, books.tokenSet], [gitAddress, "name", true]);
assert.equal((await repository(editor, "status")).remote, gitAddress);
const [{ remote: address, token: sealed }] = await rows(sql`SELECT remote, token FROM docs.git_config`); assert.equal(address, gitAddress); assert(sealed && !sealed.includes("secret"));
const older = gitAddress.replace("//", "//name:secret-two@"); await db.execute(sql`UPDATE docs.git_config SET remote = ${older}`); // by an older version
books = await repository(admin, "config"); assert.equal(books.remote, gitAddress);
await expect(admin, "PATCH", "/git/config", { remote: books.remote, branch: "main" });
assert.equal((await rows(sql`SELECT remote FROM docs.git_config`))[0].remote, older, "saving something else keeps the login");
await expect(admin, "PATCH", "/git/config", { enabled: false, remote: null, token: "", username: "" });

// ── What an editor writes runs nothing ──
const book = await expect(editor, "POST", "/runbooks", { title: "Plan of the rack" }, 201), form = new FormData();
form.set("file", new File(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], "plan.svg", { type: "image/svg+xml" }));
const { url } = await fetch(base + `/api/runbooks/${book.id}/attachments`, { method: "POST", headers: { cookie: editor.cookie }, body: form }).then(res => res.json());
const policyOf = async path => (await fetch(base + path, { headers: { cookie: viewer.cookie } })).headers.get("content-security-policy");
assert.match(await policyOf(url), /default-src 'none';.*; sandbox/);
for (const path of ["/", "/api/health", "/api/nodes"]) assert.match(await policyOf(path), /script-src 'self';.*object-src 'none'/);
const { pagePolicy, filePolicy } = await load("lib/page-policy.js");
assert.match(pagePolicy("<script>1</script><script src='x'></script>"), /script-src 'self' 'sha256-a4ayc\/80\/OGda4BO\/1o\/V0etpOqiLx1JwB5S3beHW0s=';/);
assert(!filePolicy("application/pdf").includes("sandbox"));
await expect(editor, "DELETE", "/runbooks/" + book.id, undefined, 204);

// ── A token of this server goes nowhere an editor says ──
const node = { id: "pve-one", name: "PVE one", type: "host", meta: { manual: { ip: "192.0.2.10" } } }, probe = { type: "proxmox", node: "pve" };
const other = { type: "ping" };
await expect(editor, "POST", "/nodes", { ...node, meta: { ...node.meta, probe } }, 403, "admin_only");
await expect(editor, "POST", "/nodes", node, 201);
await expect(editor, "PATCH", "/nodes/pve-one", { meta: { probe } }, 403, "admin_only");
await expect(editor, "POST", "/nodes/pve-one/probe/test", probe, 403, "admin_only");
await expect(admin, "PATCH", "/nodes/pve-one", { meta: { probe } });
await expect(editor, "PATCH", "/nodes/pve-one", { meta: { manual: { ip: "192.0.2.66" } } }, 403, "admin_only");
await expect(editor, "PATCH", "/nodes/pve-one", { meta: { probe: { ...probe, host: "192.0.2.66" } } }, 403, "admin_only");
await expect(editor, "PATCH", "/nodes/pve-one", { meta: { probe: { ...probe, node: "pve/storage?" } } }, 403, "admin_only");
await expect(editor, "PATCH", "/nodes/batch", undefined, 400);
await expect(editor, "PATCH", "/nodes/pve-one", { name: "PVE 1", tags: ["lab"] });
await expect(editor, "PATCH", "/nodes/pve-one", { position: { x: 1, y: 2 } });
await expect(editor, "PATCH", "/nodes/pve-one", { meta: { probe: other } });
await expect(admin, "PATCH", "/nodes/pve-one", { meta: { manual: { ip: "192.0.2.11" } } });
// Names in a check become parts of a path.
Object.assign(process.env, { DORACK_PROXMOX_USER: "x@pam!x", DORACK_PROXMOX_TOKEN: "x" });
const asked = async (file, name, probe) => (await (await load("health/adapters/" + file))[name].probe(probe, { node: { name: "one", meta: { manual: { ip: "192.0.2.10" } } }, signal: AbortSignal.timeout(50), timeoutMs: 50 })).message;
for (const odd of ["../../access", "pve/storage", "pve?x=", "a%2Fb", "."]) {
  assert.match(await asked("proxmox.js", "proxmoxAdapter", { type: "proxmox", node: odd }), /needs a node/);
  for (const probe of [{ namespace: odd }, { namespace: "a", service: odd }, { namespace: "a", cronjob: odd }, { namespace: "a", cnpg: odd }]) assert.match(await asked("k8s.js", "k8sAdapter", { type: "k8s", ...probe }), /needs a namespace/);
}
assert.doesNotMatch(await asked("proxmox.js", "proxmoxAdapter", { type: "proxmox", node: "pve-1.lab" }), /needs a node/);
console.log("ok: only an admin says where a token goes");

// ── The record ──
const activity = async (query = "") => (await expect(admin, "GET", "/users/activity" + query)).rows;
const said = (await activity("?group=node")).map(row => [row.who, row.action, row.target, row.detail?.fields?.join()]);
assert.deepEqual(said, [[owner, "node.edit", "PVE 1", "address"], ["editor.one", "node.edit", "PVE 1", "check"], ["editor.one", "node.edit", "PVE one", "name,tags"],
  [owner, "node.edit", "PVE one", "check"], ["editor.one", "node.add", "PVE one", undefined]]);
const all = JSON.stringify(await activity());
for (const secret of ["192.0.2", password, viewer.password]) assert(!all.includes(secret), "a value in the record");
assert.deepEqual((await activity("?group=user")).map(row => [row.action, row.target, row.detail?.role]), [["user.add", "editor.one", "editor"], ["user.add", "viewer.one", "viewer"]]);
assert.deepEqual((await activity("?user=" + viewer.id)).map(row => row.action), ["account.joined"]);
await expect(admin, "GET", "/users/activity?group=nothing", undefined, 400);
await expect(admin, "GET", "/users/activity?user=nobody", undefined, 400);

// ── Links ──
const users = async () => Object.fromEntries((await expect(admin, "GET", "/users")).users.map(user => [user.username, user]));
for (const name of ["", " ", "with space", "a/b", "<b>", ".x", "a".repeat(65), 5, null]) await expect(admin, "POST", "/users", { username: name, role: "viewer" }, 400, "username");
await expect(admin, "POST", "/users", { username: "민호", role: "owner" }, 400, "invalid");
await expect(admin, "POST", "/users", { username: "Viewer.One", role: "viewer" }, 409, "taken");
await expect(admin, "POST", "/users", { username: "second", role: "admin" }, 403, "password");
await expect(admin, "POST", "/users", { username: "second", role: "admin", password: "wrong" }, 403, "password");
const made = await expect(admin, "POST", "/users", { username: "민호", role: "editor" }, 201);
let listed = await users();
assert.deepEqual([listed["민호"].ready, listed["민호"].linkUntil !== null, listed["viewer.one"].ready, listed["viewer.one"].linkUntil, listed["viewer.one"].devices], [false, true, true, null, 1]);
assert(!JSON.stringify(listed).match(/hash|token/i), "no secret in the list");
const stored = JSON.stringify(await rows(sql`SELECT * FROM auth.invites`)); assert(!stored.includes(made.token));
const minho = Object.assign(person(), { username: "민호", password: "long enough", id: made.id });
await signIn(minho, 401);
const again = await expect(admin, "POST", `/users/${made.id}/link`, {});
await expect(minho, "POST", "/auth/invite", { token: made.token }, 404, "expired");
await expect(minho, "POST", "/auth/invite/accept", { token: again.token, password: "short" }, 400);
const [won, lost] = (await Promise.all([1, 2].map(() => person().call("POST", "/auth/invite/accept", { token: again.token, password: minho.password })))).sort((a, b) => a.status - b.status);
assert.deepEqual([won.status, lost.status], [200, 404], "a link works once");
await signIn(minho);
const late = await expect(admin, "POST", `/users/${made.id}/link`, {});
await db.execute(sql`UPDATE auth.invites SET expires_at = now() - interval '1 second'`);
await expect(person(), "POST", "/auth/invite", { token: late.token }, 404, "expired");
await expect(person(), "POST", "/auth/invite/accept", { token: late.token, password: "long enough" }, 404, "expired");
await expect(minho, "GET", "/auth/me");
const reset = await expect(admin, "POST", `/users/${made.id}/link`, {}), newer = Object.assign(person(PHONE), { username: "민호", password: "another one" });
assert.equal((await expect(newer, "POST", "/auth/invite", { token: reset.token })).first, false);
await expect(newer, "POST", "/auth/invite/accept", { token: reset.token, password: newer.password });
await expect(minho, "GET", "/auth/me", undefined, 401);
await signIn(minho, 401);
Object.assign(minho, { password: newer.password }); await signIn(minho);

// ── Where somebody is signed in ──
const devices = await expect(minho, "GET", "/auth/sessions");
assert.deepEqual(devices.map(one => [one.device, one.here]), [["Chrome · Windows", true], ["Safari · iPhone", false]]);
await expect(viewer, "DELETE", "/auth/sessions/" + devices[1].id); await expect(newer, "GET", "/auth/me"); // not theirs
await expect(minho, "DELETE", "/auth/sessions/" + devices[1].id); await expect(newer, "GET", "/auth/me", undefined, 401);
await signIn(newer); await expect(newer, "DELETE", "/auth/sessions/others"); await expect(minho, "GET", "/auth/me", undefined, 401); await expect(newer, "GET", "/auth/me");
await expect(admin, "POST", `/users/${made.id}/sign-out`, {}); await expect(newer, "GET", "/auth/me", undefined, 401);
console.log("ok: links and devices");

// ── Other roles, at once ──
const ended = who => new Promise((done, no) => { const timer = setTimeout(() => no(Error("the stream stays open")), 5000);
  (async () => { try { for await (const _ of who.stream.res.body) { /* until it ends */ } } catch { /* cut off */ } clearTimeout(timer); done(); })(); });
await signIn(minho); await expect(minho, "GET", "/events"); let over = ended(minho);
await expect(admin, "PATCH", "/users/" + made.id, { role: "viewer" }); await over;
await expect(minho, "POST", "/nodes", { id: "x", name: "x", type: "host" }, 403, "role");
await expect(admin, "PATCH", "/users/" + made.id, { role: "admin" }, 403, "password");
const early = await expect(admin, "POST", `/users/${made.id}/link`, {}); // took no password
await expect(admin, "PATCH", "/users/" + made.id, { role: "admin", password });
await expect(person(), "POST", "/auth/invite/accept", { token: early.token, password: "somebody else" }, 404, "expired");
await expect(minho, "GET", "/users");
const me = (await expect(admin, "GET", "/users")).me;
for (const body of [{ role: "viewer" }, { suspended: true }]) await expect(admin, "PATCH", "/users/" + me, { ...body, password }, 409, "self");
for (const action of ["delete", "link", "two-factor-off", "sign-out"]) await expect(admin, "POST", `/users/${me}/${action}`, { password }, 409, "self");
// Two admins at each other: one of them stays.
const both = await Promise.all([admin.call("PATCH", "/users/" + made.id, { suspended: true }), minho.call("PATCH", "/users/" + me, { suspended: true })]);
const [left] = await rows(sql`SELECT count(*)::int AS n FROM auth.users WHERE role = 'admin' AND suspended_at IS NULL`);
assert.equal(left.n, 1, "one admin is left: " + both.map(one => one.status));
await db.execute(sql`UPDATE auth.users SET suspended_at = NULL, password_hash = coalesce(member_hash, password_hash), member_hash = NULL WHERE role = 'admin'`);
await expect(admin, "POST", "/auth/login", { username: owner, password }); await signIn(minho);

// ── What an admin made stops with them ──
const grant = async issuer => (await rows(sql`INSERT INTO auth.summary_keys (issuer_id, name, scope, policy_version, node_uids, preview_until, key_hash, issued_at, expires_at)
  SELECT ${issuer}, 'one', 'status.summary.read', 1, ARRAY[uid], now(), ${randomUUID()}, now(), now() + interval '1 day' FROM inventory.nodes WHERE id = 'pve-one' RETURNING id`))[0].id;
const key = await grant(made.id), mine = await grant(me);
listed = await users(); assert.deepEqual([listed["민호"].grants, listed[owner].grants], [1, 1]);
const keys = async () => Object.fromEntries((await expect(admin, "GET", "/summary-keys")).map(row => [row.id, row]));
assert.deepEqual([(await keys())[key].mine, (await keys())[key].maker, (await keys())[mine].mine], [false, "민호", true]);
await expect(minho, "GET", "/events"); over = ended(minho);
// An AI app asks at that moment: it holds what it was given, and then looks at the maker.
const asking = db.transaction(async tx => { await tx.execute(sql`SELECT 1 FROM auth.summary_keys WHERE id = ${key} FOR UPDATE`); await new Promise(go => setTimeout(go, 400));
  await tx.execute(sql`SELECT 1 FROM auth.users WHERE id = ${made.id} FOR SHARE`); });
await new Promise(go => setTimeout(go, 100));
await Promise.all([asking, expect(admin, "PATCH", "/users/" + made.id, { role: "editor" })]); await over;
await expect(minho, "GET", "/auth/me", undefined, 401);
assert((await keys())[key].suspendedAt && !(await keys())[mine].suspendedAt, "the key of somebody who is no admin any more");
await expect(admin, "DELETE", "/summary-keys/" + key); assert((await keys())[key].revokedAt);
await signIn(minho); await expect(minho, "GET", "/summary-keys", undefined, 403, "role");

// ── Suspended, and back ──
await expect(admin, "PATCH", "/users/" + made.id, { suspended: true });
await expect(minho, "GET", "/auth/me", undefined, 401);
await signIn(minho, 403, "suspended");
const { createSession, sessionLives } = await load("lib/session.js"); assert.equal(await createSession(made.id), null, "no session while suspended");
await expect(minho, "POST", "/auth/login", { username: "민호", password: "not this one" }, 401);
await expect(admin, "POST", `/users/${made.id}/link`, {}, 409, "suspended");
await expect(admin, "PATCH", "/users/" + made.id, { suspended: false }); await signIn(minho);
assert.equal(await createSession(made.id, undefined, { passwordHash: "!", memberHash: "the one before" }), null, "a password that was changed while signing in");
const [{ id: live }] = await expect(minho, "GET", "/auth/sessions"); assert.deepEqual([await sessionLives(live), await sessionLives(randomUUID())], [true, false]);
console.log("ok: roles, admins and what they made");

// ── An older version finds admins and nobody else ──
const old = await rows(sql`SELECT username, password_hash LIKE '!%' AS shut FROM auth.users ORDER BY username`);
assert.deepEqual(old.filter(row => !row.shut).map(row => row.username), [owner]);
const { createHash } = await import("node:crypto"), before = who => createHash("sha256").update(who.cookie.split("=")[1] + process.env.DORACK_AUTH_SECRET).digest("hex");
for (const [who, known] of [[admin, 1], [minho, 0], [viewer, 0]]) assert.equal((await rows(sql`SELECT 1 FROM auth.sessions WHERE token_hash = ${before(who)}`)).length, known);

// ── Gone ──
await expect(admin, "POST", `/users/${made.id}/delete`, {}, 403, "password");
await expect(admin, "POST", `/users/${made.id}/delete`, { password });
await expect(minho, "GET", "/auth/me", undefined, 401); await signIn(minho, 401);
await expect(admin, "POST", `/users/${made.id}/delete`, { password }, 404, "missing");
const gone = await activity("?user=" + made.id); assert(gone.length && gone.every(row => row.who === "민호"));
assert((await expect(admin, "GET", "/users/activity")).people.some(one => one.name === "민호"), "the record still knows them");
await db.execute(sql`UPDATE auth.activity SET at = now() - interval '13 months' WHERE user_id = ${made.id}`);
await (await load("lib/activity.js")).pruneActivity(); assert.equal((await activity("?user=" + made.id)).length, 0);

// ── The command of the server ──
const { spawnSync } = await import("node:child_process");
const command = (...args) => { const { stdout, stderr } = spawnSync(process.execPath, ["dist/cli/account.js", ...args], { encoding: "utf8" }); return stdout + stderr; };
assert.match(command("reset-password", "nobody"), /viewer\.one \(viewer\)/);
viewer.password = /New password for viewer\.one: (\S+)/.exec(command("reset-password", "viewer.one"))[1];
await expect(viewer, "GET", "/auth/me", undefined, 401); await signIn(viewer);
assert.equal((await expect(viewer, "GET", "/auth/me")).user.role, "viewer");
console.log("ok: suspended, deleted, forgotten after a year");
process.exit(0);
