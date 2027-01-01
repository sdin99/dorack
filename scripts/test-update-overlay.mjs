// The action that proposes an update to the repository a cluster is deployed
// from (packaging/update-overlay). GitHub, the registry and the key are stand-ins.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { change, changed, digestOf, find, KEYS, kustomizations, newer, Stop, update } from "../packaging/update-overlay/index.mjs";
import { sshSigned } from "./release-agent.mjs";
import { makeUpdate } from "../packaging/make-update.mjs";

const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
assert.equal(/releaseKeys = "([^"]+)"/.exec(source("agent/release.go"))[1], KEYS.join(","), "the agent and the action trust different keys");
assert.ok(newer("0.10.0", "0.9.9") && !newer("0.9.0", "0.9.0") && !newer("main", "0.1.0"));

const OLD = "sha256:" + "a".repeat(64), digest = version => "sha256:" + createHash("sha256").update(version).digest("hex"), NEW = digest("0.25.0");
const overlay = `apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: dorack
resources:
  # github.com/sdin99/dorack//deploy/base?ref=v0.1.0 was the first one
  - github.com/sdin99/dorack//deploy/base?ref=v0.24.0
  - ingress.yaml
images:
  - name: ghcr.io/sdin99/dorack
    digest: ${OLD}
  - name: postgres
    digest: ${OLD}
`;

// ── The two values, however somebody wrote them ──
{
  const to = (text, more = {}) => { const files = new Map([["app/kustomization.yaml", text], ...Object.entries(more)]), place = find(files); return [change(files, place, "0.25.0", NEW), place]; };
  /** What is different: line → the new line. */
  const lines = (before, after) => Object.fromEntries(after.split("\n").flatMap((line, i) => line === before.split("\n")[i] ? [] : [[i + 1, line]]));
  const only = (text, wanted) => { const after = to(text)[0].get("app/kustomization.yaml"); assert.equal(after.split("\n").length, text.split("\n").length); assert.deepEqual(lines(text, after), wanted); };

  only(overlay, { 6: "  - github.com/sdin99/dorack//deploy/base?ref=v0.25.0", 10: "    digest: " + NEW });
  only(overlay.replaceAll("\n", "\r\n"), { 6: "  - github.com/sdin99/dorack//deploy/base?ref=v0.25.0\r", 10: "    digest: " + NEW + "\r" });
  for (const url of ["https://github.com/sdin99/dorack//deploy/base?ref=", "https://github.com/sdin99/dorack.git//deploy/base?timeout=90s&ref=", "git@github.com:sdin99/dorack.git//deploy/base?ref=", "github.com/sdin99/dorack/deploy/base?ref="])
    only(overlay.replace("github.com/sdin99/dorack//deploy/base?ref=v0.24.0", `"${url}v0.24.0"`), { 6: `  - "${url}v0.25.0"`, 10: "    digest: " + NEW });
  only(overlay.replace("ref=v0.24.0", "ref=v0.24.0&submodules=0"), { 6: "  - github.com/sdin99/dorack//deploy/base?ref=v0.25.0&submodules=0", 10: "    digest: " + NEW });
  only(overlay.replace("digest: " + OLD, `newTag: "0.24.0@${OLD}" # 0.24.0, not 10.24.0`), { 6: "  - github.com/sdin99/dorack//deploy/base?ref=v0.25.0", 10: `    newTag: "0.25.0@${NEW}" # 0.25.0, not 10.24.0` });
  only(overlay.replace("digest: " + OLD, `digest: ${OLD}\n    newTag: 0.24.0`), { 6: "  - github.com/sdin99/dorack//deploy/base?ref=v0.25.0", 10: "    digest: " + NEW, 11: "    newTag: 0.25.0" });
  // The name need not come first, and there may be an empty line or a comment in between.
  only(overlay.replace(`  - name: ghcr.io/sdin99/dorack\n    digest: ${OLD}`, `- digest: ${OLD}\n\n  # the app\n  name: "ghcr.io/sdin99/dorack"`), { 6: "  - github.com/sdin99/dorack//deploy/base?ref=v0.25.0", 9: "- digest: " + NEW });
  only(overlay.replace("resources:", "components:\n  - github.com/sdin99/dorack//deploy/backup?ref=v0.24.0\nresources:"),
    { 5: "  - github.com/sdin99/dorack//deploy/backup?ref=v0.25.0", 8: "  - github.com/sdin99/dorack//deploy/base?ref=v0.25.0", 12: "    digest: " + NEW });
  assert.equal(to(overlay.replace("    digest", "    newName: registry.example.com/dorack\n    digest"))[1].mirror, "registry.example.com/dorack");
  assert.equal(to(overlay)[1].mirror, null);
  // The base in one folder, and the image in another.
  const [split, place] = to(overlay.replace(/images:[^]*/, ""), { "app/home/kustomization.yaml": `resources: [..]\nimages:\n- name: ghcr.io/sdin99/dorack\n  digest: ${OLD}\n` });
  assert.deepEqual([[...split.keys()], place.folder], [["app/kustomization.yaml", "app/home/kustomization.yaml"], "app/home"]);

  const no = (text, why, more) => assert.throws(() => to(text, more), error => error instanceof Stop && why.test(error.message), String(why));
  no("resources: [ingress.yaml]\n", /No kustomization\.yaml in the repository has/);
  no(overlay, /More than one overlay .*app\/kustomization\.yaml, other\/kustomization\.yaml/, { "other/kustomization.yaml": overlay });
  no(overlay.replace("ref=v0.24.0", "ref=main"), /has to be a release/);
  no(overlay.replace(/ {2}- name: ghcr[^]*?a{64}/, `  - { name: ghcr.io/sdin99/dorack, digest: ${OLD} }`), /on a line of its own/);
  no(overlay.replace(/( {2}- name: ghcr[^]*?a{64}\n)/, "$1$1"), /more than once/);
  no(overlay.replace(/(ghcr\.io\/sdin99\/dorack\n) {4}digest: a?.*\n/, "$1"), /needs one line with its digest/);
}

// ── Who signed it ──
const { publicKey, privateKey } = generateKeyPairSync("ed25519"), keys = [Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url").toString("base64")];
function release(version, by = privateKey) {
  const script = makeUpdate(version, source("compose.yaml").replace(/\$\{DORACK_IMAGE:\?[^}]*\}/, `ghcr.io/sdin99/dorack:${version}@${digest(version)}`));
  const line = `dorack ${version} update.sh=${createHash("sha256").update(script).digest("hex")}`;
  return { "update.sh": script, "dorack-release.txt": `${line} ${sign(null, sshSigned(line), by).toString("base64")}\n` };
}
{
  const real = release("0.25.0"), stranger = release("0.25.0", generateKeyPairSync("ed25519").privateKey), read = (files, version = "0.25.0", known = keys) => digestOf(version, files["dorack-release.txt"], Buffer.from(files["update.sh"]), known);
  assert.equal(read(real), NEW);
  for (const [files, version, known] of [[stranger], [real, "0.26.0"], [real, "0.25.0", KEYS], [{ ...real, "dorack-release.txt": real["dorack-release.txt"].replace("0.25.0", "0.26.0") }, "0.26.0"], [{ ...real, "dorack-release.txt": "" }]])
    assert.throws(() => read(files, version, known), /not signed with a key/);
  assert.throws(() => read({ ...real, "update.sh": real["update.sh"].replace(NEW, OLD) }), /not the ones that were signed/);
}

// ── What an update changes in the cluster ──
{
  const one = (kind, name, more = "") => `apiVersion: v1\nkind: ${kind}\nmetadata:\n  labels:\n    name: other\n  name: ${name}\n  namespace: dorack\n${more}`;
  assert.deepEqual(changed([one("Service", "dorack"), one("Deployment", "dorack", "image: a\n")].join("---\n"), [one("Service", "dorack"), one("Deployment", "dorack", "image: b\n"), one("Role", "new")].join("---\n")), ["Deployment/dorack", "Role/new"]);
}

// ── The whole way, with a stand-in for GitHub ──
const root = mkdtempSync(join(tmpdir(), "dorack-overlay-")), path = "apps/dorack/kustomization.yaml";
/** A repository, as far as the action looks at it. */
class GitHub {
  releases = ["0.23.0", "0.24.0", "0.25.0"]; unsigned = []; branches = {}; pulls = []; main = overlay; allowed = true; broken = 0; missing = []; said = []; commits = 0; event = "schedule"; asked = [];
  constructor(files = { [path]: overlay }) {
    rmSync(root, { recursive: true, force: true });
    for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); }
  }
  merge(text) { this.main = text; writeFileSync(join(root, path), text); }
  fetch = async (address, { method = "GET", body, headers = {} } = {}) => {
    const url = new URL(address), sent = body && JSON.parse(body), json = (value, status = 200) => Response.json(value, { status });
    this.asked.push(method + " " + url.pathname);
    if (url.hostname !== "api.github.com") assert.doesNotMatch(JSON.stringify(headers), /the-token/, "only GitHub's API gets the token");
    if (url.pathname === "/repos/sdin99/dorack/releases") return json([{ tag_name: "agent-v9.0.0", assets: [] }, { tag_name: "v0.99.0", draft: true, assets: [] }, { tag_name: "v0.98.0", prerelease: true, assets: [] },
      ...this.releases.map(version => ({ tag_name: "v" + version, draft: false, prerelease: false, assets: this.unsigned.includes(version) ? [] : [{ name: "dorack-release.txt" }] }))]);
    const file = /^\/sdin99\/dorack\/releases\/download\/v([\d.]+)\/(.+)$/.exec(url.pathname);
    if (file) return new Response(release(file[1])[file[2]]);
    if (url.hostname === "ghcr.io") {
      if (url.pathname === "/token") return json({ token: "pass" });
      if (this.broken-- > 0 || this.missing.some(version => url.pathname.endsWith(digest(version)))) return json({}, 404);
      return json({});
    }
    assert.match(url.pathname, /^\/repos\/example\/cluster\//); assert.equal(headers.Authorization, "Bearer the-token");
    const rest = url.pathname.slice("/repos/example/cluster".length), branch = decodeURIComponent(rest).split(/refs\/heads\/|\.\.\./)[1];
    if (rest === "/pulls" && method === "GET") return json(this.pulls.filter(one => url.searchParams.get("head") === "example:" + one.head).reverse());
    if (rest === "/pulls") {
      if (!this.allowed) return json({ message: "GitHub Actions is not permitted to create or approve pull requests." }, 403);
      assert.equal(sent.base, "main");
      const one = { ...sent, number: this.pulls.length + 1, state: "open", html_url: "https://github.com/example/cluster/pull/" + (this.pulls.length + 1) };
      this.pulls.push(one);
      return json(one, 201);
    }
    if (rest.startsWith("/pulls/")) return json(Object.assign(this.pulls[rest.slice(7) - 1], sent));
    if (rest.startsWith("/compare/")) return this.branches[branch] ? json({ commits: this.branches[branch].map(({ message }) => ({ commit: { message } })) }) : json({}, 404);
    if (rest.startsWith("/contents/")) return json({ content: Buffer.from(this.branches[url.searchParams.get("ref")].at(-1).files[decodeURIComponent(rest.slice(10))]).toString("base64") });
    if (rest === "/git/commits/base-commit") return json({ tree: { sha: "base-tree" } });
    if (rest === "/git/trees") { assert.equal(sent.base_tree, "base-tree"); this.tree = Object.fromEntries(sent.tree.map(one => [one.path, one.content])); return json({ sha: "tree" }, 201); }
    if (rest === "/git/commits") { assert.deepEqual(sent.parents, ["base-commit"]); this.made = { message: sent.message, files: this.tree }; this.commits++; return json({ sha: "made" }, 201); }
    if (rest === "/git/refs") { this.branches[sent.ref.slice(11)] = [this.made]; return json({}, 201); }
    if (rest.startsWith("/git/refs/heads/")) { assert.equal(sent.force, true); assert.ok(this.branches[branch]); this.branches[branch] = [this.made]; return json({}); }
    assert.fail(method + " " + address);
  };
  render = async folder => {
    const text = readFileSync(join(folder, "kustomization.yaml"), "utf8");
    if (this.plugin || this.odd && text.includes(NEW)) throw Object.assign(new Error("failed"), { said: "accumulating resources: no such field" });
    return `kind: Deployment\nmetadata:\n  name: dorack\nimage: ${/sha256:\w+/.exec(text)[0]}\n---\nkind: Secret\nmetadata:\n  name: dorack-app\ndata:\n  password: do-not-show\n`;
  };
  async run(inputs = {}) {
    this.said = [];
    const before = readFileSync(join(root, path), "utf8");
    try {
      await update({ fetch: this.fetch, render: this.render, keys, pause: 1, say: line => this.said.push(line), env: { GITHUB_API_URL: "https://api.github.com", GITHUB_REPOSITORY: "example/cluster", GITHUB_REF_NAME: "main", GITHUB_REF_TYPE: "branch",
        GITHUB_SHA: "base-commit", GITHUB_WORKSPACE: root, GITHUB_EVENT_NAME: this.event, INPUT_TOKEN: "the-token", ...inputs } });
    } finally { assert.equal(readFileSync(join(root, path), "utf8"), before, "the files are as they were"); }
    return this.said.at(-1);
  }
  stops(why, inputs) { return assert.rejects(this.run(inputs), error => error instanceof Stop && why.test(error.message), String(why)); }
}

{
  const hub = new GitHub(), branch = "dorack/update";
  assert.match(await hub.run(), /^Opened .*pull\/1 for Dorack 0\.25\.0/);
  const [pull] = hub.pulls;
  assert.deepEqual([pull.title, pull.head, hub.branches[branch][0].message], ["Update Dorack to 0.25.0", branch, "Update Dorack to 0.25.0\n\nDorack-Update: 0.25.0"]);
  assert.equal(hub.branches[branch][0].files[path], overlay.replace("v0.24.0", "v0.25.0").replace(OLD, NEW));
  assert.match(pull.body, /from 0\.24\.0 to 0\.25\.0[^]*`apps\/dorack` renders\. These objects change: `Deployment\/dorack`\.\n/);
  assert.doesNotMatch(pull.body, /do-not-show|skips|comes from/);
  assert.match(await hub.run(), /^Nothing to do: .*pull\/1/);
  assert.equal(hub.commits, 1, "the same is not pushed again");

  // Something else in the file changed meanwhile, so it would not merge.
  hub.merge(overlay.replace("ingress.yaml", "route.yaml"));
  assert.match(await hub.run(), /^Changed .*pull\/1/);
  assert.match(hub.branches[branch][0].files[path], /route\.yaml/);
  // A newer release takes the place of the one that waits.
  hub.releases.push("0.26.0", "0.27.0"); hub.unsigned = ["0.27.0"];
  assert.match(await hub.run(), /^Changed .*pull\/1 for Dorack 0\.26\.0/);
  assert.deepEqual([hub.pulls.length, pull.title], [1, "Update Dorack to 0.26.0"]);
  assert.match(pull.body, /this skips 0\.25\.0\./);

  // Somebody works on the branch.
  hub.branches[branch].push({ message: "Give it more memory", files: {} });
  hub.releases.push("0.28.0");
  assert.match(await hub.run(), /Somebody else changed the branch/);
  assert.equal(pull.title, "Update Dorack to 0.26.0");
  hub.branches[branch].pop();

  // Closed without merging, then opened by hand.
  assert.match(await hub.run(), /0\.28\.0/);
  pull.state = "closed";
  assert.match(await hub.run(), /not proposed again: .*pull\/1/);
  hub.event = "workflow_dispatch";
  assert.match(await hub.run(), /^Opened .*pull\/2 for Dorack 0\.28\.0/);
  // Merged, and then nothing is left to do.
  hub.event = "schedule"; hub.pulls[1].state = "closed"; hub.pulls[1].merged_at = "2027-01-01T00:00:00Z";
  const merged = hub.branches[branch][0].files[path], before = hub.main;
  hub.merge(merged);
  assert.match(await hub.run(), /^Dorack 0\.28\.0 is the newest release\. Found in apps\/dorack\/kustomization\.yaml\.$/);
  // The new version did not start, and somebody reverted it.
  hub.merge(before);
  assert.match(await hub.run(), /not proposed again: .*pull\/2/);
  hub.releases.push("0.28.1");
  assert.match(await hub.run(), /^Opened .*pull\/3 for Dorack 0\.28\.1/);
}
{ // Nothing newer that is signed
  const hub = new GitHub(); hub.unsigned = ["0.25.0"];
  assert.match(await hub.run(), /0\.25\.0 is not signed, so it is not proposed/);
  hub.releases = ["0.24.0"];
  assert.match(await hub.run(), /0\.24\.0 is the newest release/);
  assert.deepEqual(hub.pulls, []);
}
{ // GitHub does not allow it yet. What is on the branch then is not made twice.
  const hub = new GitHub(); hub.allowed = false;
  await hub.stops(/Turn on "Allow GitHub Actions to create and approve pull requests"/);
  hub.allowed = true;
  assert.match(await hub.run(), /^Opened/);
  assert.equal(hub.commits, 1);
}
{ // The registry
  const hub = new GitHub(); hub.broken = 2;
  assert.match(await hub.run(), /^Opened/);
  const other = new GitHub(); other.missing = ["0.25.0"];
  await other.stops(/The image of Dorack 0\.25\.0 could not be fetched: status 404/);
  assert.ok(!other.pulls.length && !other.commits);
}
{ // It does not render
  const hub = new GitHub(); hub.odd = true;
  await hub.stops(/does not render with Dorack 0\.25\.0, so nothing is proposed: accumulating/);
  assert.ok(!hub.pulls.length && !hub.commits);
  const plugin = new GitHub(); plugin.plugin = true;
  assert.match(await plugin.run(), /^Opened/);
  assert.match(plugin.pulls[0].body, /could not be rendered here, and neither could it before/);
}
{ // Which folder
  const hub = new GitHub({ [path]: overlay, "apps/other/kustomization.yaml": overlay });
  await hub.stops(/More than one overlay/);
  assert.match(await hub.run({ INPUT_OVERLAY: "./apps/dorack/" }), /^Opened/);
  assert.equal(hub.pulls[0].head, "dorack/update-apps-dorack");
  await hub.stops(/no folder nowhere/, { INPUT_OVERLAY: "nowhere" });
  await hub.stops(/a folder of this repository/, { INPUT_OVERLAY: "apps/../../elsewhere" });
  await hub.stops(/the branch that is deployed/, { GITHUB_REF_TYPE: "tag" });
  rmSync(join(root, "apps/other"), { recursive: true });
  assert.deepEqual([...kustomizations(root, "").keys()], [path]);
}
rmSync(root, { recursive: true, force: true });
console.log("the action for overlays: ok");
