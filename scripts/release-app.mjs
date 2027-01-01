// Signs a release of Dorack on the computer of whoever owns the key.
//
// With a signed release, the agent next to an installation can update it when
// somebody presses the button. What it runs as root is the update.sh of that
// release, so GitHub alone must not be able to make one. The workflow leaves a
// release as a draft. This builds the images a second time, compares every file
// in them, signs what update.sh is, and publishes. A draft that is published
// without this works as well: Dorack then shows the command, not the button.
//
//   node scripts/release-app.mjs check <version>         compare only, also what is published
//   node scripts/release-app.mjs sign <version> <key>    sign and publish a draft
//
// Do it soon after the release was made. Alpine updates its packages in place,
// and an image can only be compared while they are the same. Where one of them
// has changed since, delete the draft and run the workflow of the tag again.
// "check" takes "--without <package>,<package>" to see whether the rest is the
// same. That is not enough to sign: it could be anything in those packages.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gh, REPO, root, signLine, tool, unpackTag } from "./release-agent.mjs";

const NAME = "dorack-release.txt", IMAGE = "ghcr.io/" + REPO, PLATFORMS = ["linux/amd64", "linux/arm64"];
const say = (...words) => console.log(...words);
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "inherit"] }).trim();
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
export const appLine = (version, script) => `dorack ${version} update.sh=${sha256(script)}`;

/** Everything in a tar file: path → kind, rights, owner, where it links to, and what is in it. */
export function readTar(file, keep = () => false) {
  const input = openSync(file, "r"), found = new Map(), contents = {};
  let at = 0, named = {};
  const read = size => { const part = Buffer.alloc(size); for (let got = 0; got < size;) { const n = readSync(input, part, got, size - got, at + got); if (!n) throw new Error("the image ends too early"); got += n; } at += size; return part; };
  const text = (block, from, size) => block.toString("utf8", from, from + size).replace(/\0.*$/s, "");
  const number = (block, from, size) => block[from] & 128 ? Number(block.readBigUInt64BE(from + size - 8)) : parseInt(text(block, from, size).trim() || "0", 8);
  for (;;) {
    const block = read(512);
    if (block.every(byte => !byte)) break;
    const size = number(block, 124, 12), kind = String.fromCharCode(block[156] || 48), body = read(size);
    at += (512 - size % 512) % 512;
    if (kind === "x") {
      for (let rest = body; rest.length;) {
        const end = Number(rest.toString("utf8", 0, rest.indexOf(32))), [, key, value] = /^\d+ ([^=]+)=([^]*)\n$/.exec(rest.toString("utf8", 0, end));
        if (!Object.hasOwn(named, key)) named[key] = value;
        rest = rest.subarray(end);
      }
      continue;
    }
    if (kind === "L" || kind === "K") { named[kind === "L" ? "path" : "linkpath"] = text(body, 0, size); continue; }
    const prefix = text(block, 345, 155), path = (named.path ?? (prefix ? prefix + "/" : "") + text(block, 0, 100)).replace(/^\.?\/|\/$/g, "");
    if (keep(path)) contents[path] = body;
    const attributes = Object.keys(named).filter(key => /xattr|acl/i.test(key)).sort().map(key => key + "=" + named[key]).join();
    found.set(path, [kind, number(block, 100, 8).toString(8), number(block, 108, 8), number(block, 116, 8), named.linkpath ?? text(block, 157, 100), attributes, size ? sha256(body) : ""].join(" "));
    named = {};
  }
  closeSync(input);
  return { found, contents };
}

const PACKAGES = "lib/apk/db/installed", SHADOW = "etc/shadow";
/** Package → its version and files, from Alpine's own list. */
export function packagesIn(list) {
  const packages = new Map();
  for (const one of list.split("\n\n")) {
    const name = /^P:(.+)$/m.exec(one)?.[1], files = [];
    let folder = "";
    for (const line of one.split("\n")) if (line.startsWith("F:")) folder = line.slice(2); else if (line.startsWith("R:")) files.push(`${folder}/${line.slice(2)}`);
    if (name) packages.set(name, { version: /^V:(.+)$/m.exec(one)?.[1], files });
  }
  return packages;
}
// Written with the time of the build, and read by nobody.
const TIMES = ["app/node_modules/.modules.yaml", "app/node_modules/.pnpm-workspace-state-v1.json", "var/log/apk.log"];

/** What is different between two images. `without` names packages that may be. */
export function compare(ours, theirs, without = []) {
  const [mine, other] = [ours, theirs].map(({ contents }) => packagesIn(contents[PACKAGES].toString()));
  const changed = [...new Set([...mine.keys(), ...other.keys()])].filter(name => mine.get(name)?.version !== other.get(name)?.version);
  const ignored = new Set(TIMES);
  if (changed.length && changed.every(name => without.includes(name))) for (const name of changed) for (const file of [PACKAGES, "lib/apk/db/scripts.tar.gz", ...mine.get(name)?.files ?? []]) ignored.add(file);
  const day = ({ contents }) => contents[SHADOW].toString().replace(/^([^:]*:[^:]*):\d+:/gm, "$1::");
  if (day(ours) === day(theirs)) ignored.add(SHADOW);
  const kindAndRights = entry => entry?.split(" ").slice(0, 4).join(" ");
  const files = [...new Set([...ours.found.keys(), ...theirs.found.keys()])].sort().filter(path => {
    const [a, b] = [ours.found.get(path), theirs.found.get(path)];
    return a !== b && !(ignored.has(path) && kindAndRights(a) === kindAndRights(b));
  });
  return { files, packages: changed.map(name => `${name} ${other.get(name)?.version ?? "-"} → ${mine.get(name)?.version ?? "-"}`), changed };
}

const START = ["Env", "Cmd", "Entrypoint", "User", "WorkingDir", "ExposedPorts", "Volumes", "Healthcheck", "StopSignal", "Shell", "OnBuild"];
// What tools on a host may act on, such as a proxy or an updater. Not what only describes the image.
const labelsOf = labels => Object.entries(labels ?? {}).filter(([key]) => !/^org\.opencontainers\.image\.\w+$/.test(key)).sort();
/** All files of an image, and how it starts. Nothing of it runs. */
function contentsOf(image, platform, file) {
  const id = docker("create", "--platform", platform, "--network", "none", image);
  try {
    docker("export", "--output", file, id);
    const start = JSON.parse(docker("inspect", "--format", "{{json .Config}}", id));
    return { ...readTar(file, path => path === PACKAGES || path === SHADOW), start: JSON.stringify([...START.map(key => start[key] ?? null), labelsOf(start.Labels)]) };
  } finally {
    docker("rm", id);
    rmSync(file, { force: true });
  }
}

async function check(version, without, work) {
  const tag = "v" + version, theirs = join(work, "theirs");
  mkdirSync(theirs);
  gh(["release", "download", tag, "--dir", theirs]);
  const source = unpackTag(tag, work), commit = execFileSync("git", ["-C", root, "rev-parse", tag + "^{commit}"], { encoding: "utf8" }).trim();

  // The files: compose.yaml is the source's with the image in it, and update.sh follows from it.
  const compose = readFileSync(join(theirs, "compose.yaml"), "utf8");
  const image = new RegExp(`^  image: (${IMAGE.replaceAll(".", "\\.")}:${version.replaceAll(".", "\\.")}@(sha256:[0-9a-f]{64}))$`, "m").exec(compose);
  if (!image || compose !== readFileSync(join(source, "compose.yaml"), "utf8").replace(/\$\{DORACK_IMAGE:\?[^}]*\}/, image[1])) throw new Error("compose.yaml on GitHub is not what this source gives");
  const maker = join(source, "packaging/make-update.mjs"), files = ["compose.yaml"];
  let script = null;
  if (existsSync(maker)) {
    script = (await import(pathToFileURL(maker))).makeUpdate(version, compose);
    if (readFileSync(join(theirs, "update.sh"), "utf8") !== script) throw new Error("update.sh on GitHub is not what this source gives");
    files.push("update.sh");
  }
  const extra = readdirSync(theirs).filter(file => !files.includes(file) && file !== NAME);
  if (extra.length) throw new Error(`the release holds more than this source gives: ${extra.join(", ")}`);

  // The images. The name stands for one per processor, and nothing else.
  const { manifests } = JSON.parse(docker("buildx", "imagetools", "inspect", "--raw", `${IMAGE}@${image[2]}`));
  const real = manifests.filter(one => one.annotations?.["vnd.docker.reference.type"] !== "attestation-manifest" || one.platform?.architecture !== "unknown");
  const named = real.map(one => `${one.platform.os}/${one.platform.architecture}`).sort();
  if (named.join() !== PLATFORMS.join()) throw new Error("the release has images for " + named.join(", "));
  say(`Building ${tag} here for ${PLATFORMS.join(" and ")} to compare…`);
  const trouble = [], changed = new Set();
  for (const platform of PLATFORMS) {
    const mine = `dorack-release-check:${platform.split("/")[1]}`, one = real.find(one => `${one.platform.os}/${one.platform.architecture}` === platform);
    try {
      // From the tar file, because Windows knows nothing of the rights of a file.
      tool("docker", ["build", "--quiet", "--platform", platform, "--no-cache-filter", "runtime", "--build-arg", `DORACK_PUBLIC_SOURCE=https://github.com/${REPO}/tree/${commit}`,
        "--build-arg", "DORACK_VERSION=" + version, "--tag", mine, "--load", "-"], { stdio: [openSync(join(work, "source.tar")), "inherit", "inherit"] });
      docker("pull", "--quiet", "--platform", platform, `${IMAGE}@${one.digest}`);
      const ours = contentsOf(mine, platform, join(work, "image.tar")), other = contentsOf(`${IMAGE}@${one.digest}`, platform, join(work, "image.tar"));
      const { files, packages, changed: names } = compare(ours, other, without);
      if (ours.start !== other.start) trouble.push(`${platform} starts in another way: ${other.start}`);
      for (const name of names) changed.add(name);
      if (packages.length) say(`${platform}: Alpine has changed since: ${packages.join(", ")}`);
      if (files.length) trouble.push(`${platform}: ${files.length} of ${ours.found.size} files are different: ${files.slice(0, 20).join(", ")}${files.length > 20 ? ", …" : ""}`);
      else say(`ok: ${platform}, ${ours.found.size} files${packages.length ? ", without those of the packages above" : ""}`);
    } finally {
      spawnSync("docker", ["image", "rm", mine], { stdio: "ignore" });
    }
  }
  if (trouble.length) throw new Error(`the images on GitHub are not what this source gives.\n${trouble.join("\n")}${
    changed.size && !without.length ? `\nAlpine has changed packages since. Delete the draft, run the workflow of ${tag} again, and then this. To see whether anything else is different: check ${version} --without ${[...changed].join(",")}` : ""}`);
  return { tag, source, script };
}

async function run(what, version, ...rest) {
  const at = rest.indexOf("--without"), without = at < 0 ? [] : rest.splice(at, 2)[1]?.split(",") ?? [], [key] = rest;
  if (!["check", "sign"].includes(what) || !/^\d+\.\d+\.\d+$/.test(version ?? "") || what === "sign" && !existsSync(key ?? "")) {
    throw new Error('say "check" and a version, or "sign", a version and where the key is; see the top of this file');
  }
  if (what === "sign" && without.length) throw new Error("an image that was only compared in part is not signed; see the top of this file");
  if (what === "sign" && !JSON.parse(gh(["release", "view", "v" + version, "--json", "isDraft"])).isDraft) throw new Error(`v${version} is published already, and cannot be changed any more`);
  const work = mkdtempSync(join(tmpdir(), "dorack-release-"));
  try {
    const { tag, source, script } = await check(version, without, work);
    if (what === "check") return say(`ok: ${tag} is what its source gives`);
    if (!script) throw new Error(tag + " has no update.sh, so there is nothing to sign");
    gh(["release", "upload", tag, signLine(appLine(version, script), key, readFileSync(join(source, "agent/release.go"), "utf8"), work, NAME)]);
    gh(["release", "edit", tag, "--draft=false", "--latest"]);
    say(`${tag} is signed and published. It cannot be changed any more.`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run(...process.argv.slice(2)).catch(e => {
  console.error("release-app:", e.message);
  process.exitCode = 1;
});
