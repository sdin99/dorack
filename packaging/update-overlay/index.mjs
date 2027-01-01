// Keeps one pull request open that brings an overlay to the newest release of
// Dorack. It runs in the GitHub Actions of the repository that a cluster is
// deployed from, so Dorack itself needs no right to change either of them.
//
// Nothing is proposed before three things were looked at: that the release is
// signed, that the registry has its image, and that the overlay still renders.
// There is nothing to install. This file is all that runs.
import { execFile } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// The same as in agent/release.go.
export const KEYS = ["mQ1EwPRPHV/5/CUkC/TbVINdciqjBiDm2y9oVoxGHRE=", "9ykxqnpa4iVpHnXTOwnfI+0Fkn1eBh2G2rVv3GcYYHo="];
const REPO = "sdin99/dorack", IMAGE = "ghcr.io/" + REPO, RELEASES = `https://github.com/${REPO}/releases`;
const GUIDE = "https://dorack.dev/docs/kubernetes/#update-pull-requests";

/** Something that the owner of the repository can do something about. */
export class Stop extends Error {}

const numbers = version => /^\d{1,5}(\.\d{1,5}){2}$/.test(version) ? version.split(".").map(Number) : null;
export function newer(a, b) {
  const [x, y] = [numbers(a), numbers(b)], i = x && y ? x.findIndex((n, i) => n !== y[i]) : -1;
  return i >= 0 && x[i] > y[i];
}

// ── The two values in the overlay ──

const REF = /github\.com[/:]sdin99\/dorack(?:\.git)?\/{1,2}deploy\/([\w/-]+)\?(?:[^\s"'#]*&)?ref=([^&\s"'#,\]}]+)/;
const NAME = /^\s*(?:-\s+)?name:\s*["']?ghcr\.io\/sdin99\/dorack["']?\s*(?:#.*)?$/, PIN = /^\s*(?:-\s+)?(digest|newTag):\s*["']?([^\s"'#]*)/;
const dash = line => /^\s*-\s/.test(line), indent = line => /^\s*(-\s+)?/.exec(line)[0].length, blank = line => !line.trim() || /^\s*#/.test(line);

/** The lines of the list entry that a line is in. */
function entryOf(lines, at) {
  const deep = indent(lines[at]);
  let from = at, to = at + 1;
  while (!dash(lines[from])) {
    if (!from || !blank(lines[from]) && indent(lines[from]) < deep) return [];
    from--;
  }
  while (to < lines.length && (blank(lines[to]) || !dash(lines[to]) && indent(lines[to]) >= deep)) to++;
  return Array.from({ length: to - from }, (_, i) => from + i);
}

/** Where the version is in these files: path → text. */
export function find(files, where = "the repository") {
  const refs = [], names = [];
  for (const [path, text] of files) text.split("\n").forEach((line, at, lines) => {
    if (blank(line)) return;
    const ref = REF.exec(line);
    if (ref) refs.push({ path, at, part: ref[1], ref: ref[2] });
    if (NAME.test(line)) names.push({ path, entry: entryOf(lines, at).filter(i => !blank(lines[i])).map(i => ({ at: i, line: lines[i] })) });
  });
  const bases = refs.filter(one => one.part === "base"), list = found => [...new Set(found.map(one => one.path))].join(", ");
  if (!bases.length) throw new Stop(`No kustomization.yaml in ${where} has github.com/${REPO}//deploy/base?ref=… on a line of its own.`);
  if (bases.length > 1) throw new Stop(`More than one overlay in ${where} uses Dorack: ${list(bases)}. Set "overlay" to the folder of one of them.`);
  if (names.length !== 1) throw new Stop(names.length ? `The image ${IMAGE} is set more than once in ${where}: ${list(names)}.` : `No kustomization.yaml in ${where} sets the image ${IMAGE} under "images", with each value on a line of its own.`);
  const [{ path, entry }] = names, pins = entry.filter(one => PIN.test(one.line)).map(one => ({ path, at: one.at, kind: PIN.exec(one.line)[1] }));
  if (!pins.length || new Set(pins.map(one => one.kind)).size !== pins.length) throw new Stop(`The image in ${path} needs one line with its digest.`);
  if (!bases[0].ref.startsWith("v") || !numbers(bases[0].ref.slice(1))) throw new Stop(`${bases[0].path} uses ref=${bases[0].ref}. It has to be a release, such as v0.24.0.`);
  const newName = entry.map(one => /^\s*(?:-\s+)?newName:\s*["']?([^\s"'#]+)/.exec(one.line)?.[1]).find(Boolean);
  return { from: bases[0].ref.slice(1), refs, pins, folder: path.replace(/\/?[^/]+$/, "") || ".", mirror: newName && newName !== IMAGE ? newName : null };
}

/** Only these values, so that everything else stays as somebody wrote it. */
export function change(files, { from, refs, pins }, version, digest) {
  const after = new Map(), edit = (path, at, change) => {
    const lines = (after.get(path) ?? files.get(path)).split("\n");
    // A comment behind the value often names the version as well.
    lines[at] = change(lines[at]).replace(/\s#[^\n]*$/, note => note.replaceAll(new RegExp(`(?<![\\d.])${from.replaceAll(".", "\\.")}(?![\\d.])`, "g"), version));
    after.set(path, lines.join("\n"));
  };
  for (const { path, at } of refs) edit(path, at, line => line.replace(REF, all => all.replace(/ref=[^&]+$/, "ref=v" + version)));
  const both = pins.length > 1;
  for (const { path, at, kind } of pins) edit(path, at, line => line.replace(/((?:digest|newTag):\s*["']?)[^\s"'#]*/, (_, start) => start + (kind === "digest" ? digest : both ? version : `${version}@${digest}`)));
  return after;
}

// ── The release ──

const LINE = /^(dorack (\d{1,5}\.\d{1,5}\.\d{1,5}) update\.sh=([0-9a-f]{64})) ([A-Za-z0-9+/]{86}==)$/;
const field = bytes => { const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); return Buffer.concat([size, bytes]); };
/** What "ssh-keygen -Y sign" puts its name to. */
const signedText = line => Buffer.concat([Buffer.from("SSHSIG"), ...[Buffer.from("dorack-agent-release"), Buffer.alloc(0), Buffer.from("sha512"), createHash("sha512").update(line).digest()].map(field)]);

/** The digest of the image, if somebody with a key signed that this is the version. update.sh has it inside. */
export function digestOf(version, line, script, keys = KEYS) {
  const [, text, named, sum, signature] = LINE.exec(line.trim()) ?? [];
  const good = text && keys.some(key => verify(null, signedText(text), createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(key, "base64").toString("base64url") } }), Buffer.from(signature, "base64")));
  if (!good || named !== version) throw new Stop(`Dorack ${version} is not signed with a key that is known here. If it is a genuine release, copy the workflow from Dorack again.`);
  if (createHash("sha256").update(script).digest("hex") !== sum) throw new Stop(`The files of Dorack ${version} are not the ones that were signed.`);
  const images = [...script.toString().matchAll(/^ {2}image: ghcr\.io\/sdin99\/dorack:([\d.]+)@(sha256:[0-9a-f]{64})$/gm)];
  if (images.length !== 1 || images[0][1] !== version) throw new Stop(`Dorack ${version} does not name its image.`);
  return images[0][2];
}

// ── What it renders to ──

/** kind/name → the object. */
export const objects = text => new Map(text.split(/^---$/m).filter(one => one.trim()).map(one =>
  [`${/^kind: *(.+)$/m.exec(one)?.[1]}/${/^metadata:\n(?: {2}.*\n)*? {2}name: *(.+)$/m.exec(one)?.[1]}`, one.trim()]));
export function changed(before, after) {
  const [old, now] = [objects(before), objects(after)];
  return [...new Set([...old.keys(), ...now.keys()])].filter(name => old.get(name) !== now.get(name)).map(name => name.replace(/[^\w./:-]/g, ""));
}

function kustomize(folder) {
  // Not the token: what an overlay refers to comes from elsewhere.
  const { PATH, HOME, TMPDIR, SystemRoot } = process.env, options = { env: { PATH, HOME, TMPDIR, SystemRoot }, maxBuffer: 64 << 20, timeout: 180_000 };
  const run = (file, args) => new Promise((done, failed) => execFile(file, args, options, (error, out, said) => error ? failed(Object.assign(error, { said })) : done(out)));
  return run("kubectl", ["kustomize", folder]).catch(error => { if (error.code !== "ENOENT") throw error; return run("kustomize", ["build", folder]); });
}

// ── The pull request ──

export function kustomizations(root, folder) {
  const start = resolve(root, folder), found = new Map();
  if (start !== resolve(root) && !start.startsWith(resolve(root) + sep)) throw new Stop(`"overlay" has to be a folder of this repository.`);
  const look = at => {
    for (const one of readdirSync(at, { withFileTypes: true })) {
      if (one.isDirectory() && ![".git", "node_modules"].includes(one.name)) look(join(at, one.name));
      else if (one.isFile() && /^(kustomization\.ya?ml|Kustomization)$/.test(one.name)) found.set(relative(root, join(at, one.name)).split(sep).join("/"), readFileSync(join(at, one.name), "utf8"));
    }
  };
  try { look(start); } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    throw new Stop(`There is no folder ${folder} here.`);
  }
  if (!found.size) throw new Stop(`There is no kustomization.yaml in ${folder || "this repository"}. Does actions/checkout run before this?`);
  return found;
}

const text = ({ from, version, digest, between, folder, touches, mirror }) => `Updates Dorack from ${from} to ${version}. [What changed](${RELEASES}/tag/v${version})

**Checked before this was opened**

- The release is signed with a key of Dorack.
- The registry has the image \`${digest}\`.
${touches ? `- \`${folder}\` renders. These objects change: ${touches.map(name => `\`${name}\``).join(", ") || "none"}.` : `- \`${folder}\` could not be rendered here, and neither could it before this change. It may need a plugin. Please check it yourself.`}

**When you merge**

- Argo CD or Flux applies it. If you apply by hand, do that afterwards.
- Dorack cannot be reached for a moment.
- If the new version does not start, revert this pull request. Dorack then goes back to ${from}.${between.length ? ` That was only tried from one release to the next, and this skips ${between.join(", ")}.` : ""}
- Data is only backed up if you [turned that on](https://dorack.dev/docs/backup/#back-up-before-each-update).
${mirror ? `- The image comes from \`${mirror}\`. Make sure that it is there before you merge.\n` : ""}
While this is open, a newer release changes it. If you close it, ${version} is not proposed again.
`;

export async function update({ env = process.env, fetch = globalThis.fetch, render = kustomize, keys = KEYS, say = console.log, pause = 3000 } = {}) {
  const { GITHUB_API_URL: at, GITHUB_REPOSITORY: repo, GITHUB_REF_NAME: base, GITHUB_REF_TYPE: type, GITHUB_SHA: commit, GITHUB_WORKSPACE: root, GITHUB_EVENT_NAME: event } = env;
  const folder = (env.INPUT_OVERLAY ?? "").trim().replace(/^\.?\/+|\/+$/g, ""), token = env.INPUT_TOKEN;
  const branch = "dorack/update" + (folder && "-" + folder.replace(/[^\w-]+/g, "-")), title = version => "Update Dorack to " + version, mark = version => "Dorack-Update: " + version;
  if (type !== "branch" || base === branch) throw new Stop("Run this on the branch that is deployed.");

  /** Tried again, because a registry does not always answer the first time. */
  const get = async (what, url, options = {}, limit = 4 << 20) => {
    for (let left = 2; ; left--) {
      let why;
      try {
        const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20_000), ...options });
        const body = Buffer.from(await response.arrayBuffer());
        if (response.ok && body.length <= limit) return body;
        why = response.ok ? "it is too large" : "status " + response.status;
      } catch (error) { why = error.cause?.message ?? error.message; }
      if (!left) throw new Stop(`${what} could not be fetched: ${why}.`);
      await sleep(pause);
    }
  };
  const api = async (method, path, body) => {
    const response = await fetch(`${at}/repos/${repo}${path}`, { method, signal: AbortSignal.timeout(20_000), body: body && JSON.stringify(body),
      headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token, "User-Agent": "dorack-update-overlay", "X-GitHub-Api-Version": "2022-11-28" } });
    if (method === "GET" && response.status === 404) return null;
    const answer = await response.json().catch(() => ({}));
    if (response.ok) return answer;
    if (response.status === 403 && /not permitted to create/.test(answer.message)) throw new Stop(`GitHub does not let Actions create pull requests here. Turn on "Allow GitHub Actions to create and approve pull requests" under Settings → Actions → General, then run this again.`);
    if (response.status === 403) throw new Stop(`GitHub refused: ${answer.message}. The workflow needs "contents: write" and "pull-requests: write".`);
    throw new Error(`${method} ${path}: ${response.status} ${answer.message ?? ""}`);
  };

  // Which one, and is it newer than what is there?
  const files = kustomizations(root, folder), place = find(files, folder || "the repository"), { from } = place;
  const listed = JSON.parse(await get("The list of releases", `https://api.github.com/repos/${REPO}/releases?per_page=100`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "dorack-update-overlay", ...(at === "https://api.github.com" && { Authorization: "Bearer " + token }) } }, 32 << 20));
  const all = listed.filter(one => !one.draft && !one.prerelease && /^v/.test(one.tag_name) && newer(one.tag_name.slice(1), from)).map(one => ({ version: one.tag_name.slice(1), signed: one.assets.some(file => file.name === "dorack-release.txt") }))
    .sort((a, b) => newer(b.version, a.version) ? 1 : -1);
  const version = all.find(one => one.signed)?.version;
  if (!version) return say(all.length ? `Dorack ${all[0].version} is not signed, so it is not proposed. Change the two values yourself: ${RELEASES}/tag/v${all[0].version}` : `Dorack ${from} is the newest release. Found in ${[...new Set([...place.refs, ...place.pins].map(one => one.path))].join(" and ")}.`);

  // Somebody may have decided about it already, also by reverting it.
  const head = encodeURIComponent(repo.split("/")[0] + ":" + branch), pulls = await api("GET", `/pulls?state=all&base=${encodeURIComponent(base)}&head=${head}&sort=created&direction=desc&per_page=50`) ?? [];
  const open = pulls.find(one => one.state === "open"), decided = pulls.find(one => one.state === "closed" && one.title === title(version));
  if (!open && decided && event !== "workflow_dispatch") return say(`Dorack ${version} is not proposed again: ${decided.html_url} was closed or reverted. Run this workflow by hand to open another one.`);

  const release = `${RELEASES}/download/v${version}/`;
  const digest = digestOf(version, (await get("The signature", release + "dorack-release.txt", {}, 1024)).toString(), await get("The release", release + "update.sh", {}, 1 << 20), keys);
  const pass = JSON.parse(await get("The registry", `https://ghcr.io/token?service=ghcr.io&scope=repository:${REPO}:pull`)).token;
  await get(`The image of Dorack ${version}`, `https://ghcr.io/v2/${REPO}/manifests/${digest}`, { headers: { Authorization: "Bearer " + pass, Accept: "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json" } });
  say(`Dorack ${version} is signed, and its image is there: ${digest}`);

  const after = change(files, place, version, digest), write = texts => { for (const [path, body] of texts) writeFileSync(join(root, path), body); };
  const draw = () => render(join(root, place.folder)).catch(() => sleep(pause).then(() => render(join(root, place.folder))));
  const before = await draw().catch(error => { say(`${place.folder} does not render here as it is: ${(error.said || error.message).trim().slice(0, 600)}`); return null; });
  let touches = null;
  if (before !== null) {
    write(after);
    try {
      const now = await draw().catch(error => { throw new Stop(`${place.folder} does not render with Dorack ${version}, so nothing is proposed: ${(error.said || error.message).trim().slice(0, 600)}`); });
      if (!now.includes(digest)) throw new Stop(`${place.folder} does not use the new image after the change, so nothing is proposed.`);
      touches = changed(before, now);
    } finally { write(new Map([...after.keys()].map(path => [path, files.get(path)]))); }
  }

  // What is on the branch may be from somebody else.
  const ahead = await api("GET", `/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}`);
  const own = (ahead?.commits ?? []).every(one => /^Dorack-Update: /m.test(one.commit.message));
  if (!own) return say(`Somebody else changed the branch ${branch}, so it is left alone.${open ? " " + open.html_url : ""}`);
  let same = ahead?.commits.at(-1)?.commit.message.includes(mark(version)) ?? false;
  for (const [path, body] of after) {
    const there = same && await api("GET", `/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(branch)}`);
    same &&= Buffer.from(there?.content ?? "", "base64").toString() === body;
  }
  if (!same) {
    // Made through the API, so GitHub signs the commit.
    const { tree } = await api("GET", "/git/commits/" + commit);
    const made = await api("POST", "/git/trees", { base_tree: tree.sha, tree: [...after].map(([path, content]) => ({ path, mode: "100644", type: "blob", content })) });
    const { sha } = await api("POST", "/git/commits", { message: `${title(version)}\n\n${mark(version)}`, tree: made.sha, parents: [commit] });
    if (ahead) await api("PATCH", "/git/refs/heads/" + branch, { sha, force: true });
    else await api("POST", "/git/refs", { ref: "refs/heads/" + branch, sha });
  } else if (open?.title === title(version)) return say(`Nothing to do: ${open.html_url} is open for Dorack ${version}.`);

  const between = all.map(one => one.version).filter(one => newer(version, one)).reverse();
  const said = { title: title(version), body: text({ from, version, digest, between, folder: place.folder, touches, mirror: place.mirror }) };
  const pull = open ? await api("PATCH", "/pulls/" + open.number, said) : await api("POST", "/pulls", { ...said, head: branch, base });
  say(`${open ? "Changed" : "Opened"} ${pull.html_url} for Dorack ${version}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const summary = line => process.env.GITHUB_STEP_SUMMARY && appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n\n");
  try {
    await update({ say: line => { console.log(line); summary(line); } });
  } catch (error) {
    const line = error instanceof Stop ? `${error.message} ${GUIDE}` : error.stack;
    console.log("::error title=Dorack was not updated::" + line.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A"));
    summary(line);
    process.exitCode = 1;
  }
}
