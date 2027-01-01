// Signs a release of the agent on the computer of whoever owns the key.
//
// Connected hosts install a newer agent by themselves when Dorack asks for it,
// so GitHub alone must not be able to make one. The workflow builds and tests a
// release and leaves it as a draft. This builds it a second time, compares the
// files, signs what they are, and publishes. ssh-keygen keeps the key under a
// passphrase and asks for it; this script never sees either.
//
//   node scripts/release-agent.mjs key <new file>          make a key, once
//   node scripts/release-agent.mjs sign <version> <key>    sign and publish a draft
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "dorack-agent-release";
export const REPO = "sdin99/dorack", root = fileURLToPath(new URL("..", import.meta.url));

const field = bytes => { const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); return Buffer.concat([size, bytes]); };
/** What ssh-keygen signs for a message. agent/release.go builds the same. */
export const sshSigned = message => Buffer.concat([Buffer.from("SSHSIG"), field(Buffer.from(NAME)), field(Buffer.alloc(0)),
  field(Buffer.from("sha512")), field(createHash("sha512").update(message).digest())]);
/** The line that says what a release consists of, before it is signed. */
export const releaseLine = (version, folder) => ["dorack-agent " + version, ...readdirSync(folder).sort().flatMap(file => {
  const platform = /^dorack-agent-([a-z]+-[a-z0-9]+)(\.exe)?$/.exec(file)?.[1];
  return platform ? [platform + "=" + createHash("sha256").update(readFileSync(join(folder, file))).digest("hex")] : [];
})].join(" ");

/** The signature itself, and the key it was made with, out of what ssh-keygen writes. */
export function openSignature(text) {
  let rest = Buffer.from(text.replace(/-----[^-]+-----|\s/g, ""), "base64").subarray(10);
  const next = () => { const end = 4 + rest.readUInt32BE(0), part = rest.subarray(4, end); rest = rest.subarray(end); return part; };
  const [key, name] = [next(), next()];
  next(); next();
  const signature = next();
  const inside = blob => {
    rest = blob;
    if (next().toString() !== "ssh-ed25519") throw new Error("the key must be an ed25519 key");
    return next();
  };
  if (name.toString() !== NAME) throw new Error("the signature is for something else");
  return { key: inside(key), signature: inside(signature) };
}
export const publicKey = raw => createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") } });

const say = (...words) => console.log(...words);
export const gh = args => execFileSync("gh", [...args, "--repo", REPO], { encoding: "utf8" });
// The one in Git for Windows leaves a new key readable for others, and Windows'
// own then refuses to use it.
const keygen = process.platform === "win32" ? join(process.env.SystemRoot, "System32", "OpenSSH", "ssh-keygen.exe") : "ssh-keygen";
export const tool = (command, args, options) => {
  const { status, error } = spawnSync(command, args, { stdio: "inherit", ...options });
  if (error || status !== 0) throw new Error(`${command} ${args[0]} failed${error ? ": " + error.message : ""}`);
};

function makeKey(file) {
  if (!file || existsSync(file) || existsSync(file + ".pub")) throw new Error("name a file that does not exist yet");
  say("Type a passphrase, twice. It is not shown, and an empty one is not accepted. If it is lost, so is the key.");
  tool(keygen, ["-q", "-t", "ed25519", "-a", "200", "-C", NAME, "-f", file]);
  if (spawnSync(keygen, ["-y", "-P", "", "-f", file]).status === 0) {
    // Not left lying around, where it would be taken for one that can be used.
    for (const made of [file, file + ".pub"]) rmSync(made);
    throw new Error("no key was made, because the passphrase was empty. Run this again and type one");
  }
  const raw = Buffer.from(readFileSync(file + ".pub", "utf8").split(" ")[1], "base64").subarray(-32).toString("base64");
  say(`\nPut this into releaseKeys in agent/release.go:\n\n  ${raw}\n\nKeep ${file} on this computer, out of every synced folder and repository.`);
}

/** Unpacks what a tag holds into a folder, once it is sure where the tag comes from. The tar file stays next to it. */
export function unpackTag(tag, work, ...paths) {
  if (spawnSync("git", ["-C", root, "fetch", "--quiet", "origin", "tag", tag, "--no-tags"], { stdio: "inherit" }).status !== 0) {
    throw new Error(`${tag} could not be fetched. If it exists here already, the one on GitHub is a different one: do not sign it before you know why`);
  }
  // GitHub is what the key protects against, so its word for the source is not enough. A
  // merge that was made there will do if it holds exactly what was merged from here.
  const git = (...args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8" }), tree = commit => git("rev-parse", "--verify", "--quiet", commit + "^{tree}").stdout;
  const here = commit => git("merge-base", "--is-ancestor", commit, "HEAD").status === 0;
  if (!here(tag) && !(tree(tag + "^2") === tree(tag) && here(tag + "^2"))) {
    throw new Error(`${tag} is not part of the branch that is checked out here. Do not sign it before you know where it comes from`);
  }
  const source = join(work, "source");
  mkdirSync(source);
  tool("git", ["-C", root, "-c", "core.autocrlf=false", "-c", "tar.umask=0022", "archive", "--output", join(work, "source.tar"), tag, ...paths]);
  tool("tar", ["-xf", "source.tar", "-C", "source"], { cwd: work });
  return source;
}

/** Signs a line and writes both into a file. `knows` is the source of the program that will check it. */
export function signLine(line, key, knows, work, file) {
  const message = join(work, "message");
  writeFileSync(message, line);
  tool(keygen, ["-q", "-Y", "sign", "-f", key, "-n", NAME, message]);
  const { key: by, signature } = openSignature(readFileSync(message + ".sig", "utf8"));
  if (!knows.includes(by.toString("base64"))) throw new Error("this agent does not know that key");
  if (!verify(null, sshSigned(line), publicKey(by), signature)) throw new Error("the signature does not hold");
  writeFileSync(join(work, file), line + " " + signature.toString("base64") + "\n");
  return join(work, file);
}

function sign(version, key) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "") || !existsSync(key ?? "")) throw new Error("say which version, and where the key is");
  const tag = "agent-v" + version, work = mkdtempSync(join(tmpdir(), NAME + "-"));
  try {
    if (!JSON.parse(gh(["release", "view", tag, "--json", "isDraft"])).isDraft) throw new Error(tag + " is published already");
    const theirs = join(work, "theirs"), ours = join(work, "ours");
    mkdirSync(theirs);
    gh(["release", "download", tag, "--dir", theirs]);
    const source = unpackTag(tag, work, "agent", "LICENSE");
    say(`Building ${tag} here to compare…`);
    tool("docker", ["build", "--quiet", "--build-arg", "VERSION=" + version, "--output", ours, join(source, "agent")]);
    copyFileSync(join(source, "LICENSE"), join(ours, "LICENSE"));
    const built = readdirSync(ours), extra = readdirSync(theirs).filter(file => !built.includes(file));
    if (extra.length) throw new Error(`the draft holds more than this source gives: ${extra.join(", ")}`);
    for (const file of built) {
      if (!existsSync(join(theirs, file)) || !readFileSync(join(theirs, file)).equals(readFileSync(join(ours, file)))) {
        throw new Error(`${file} on GitHub is not what this source gives. Do not publish it, and find out why`);
      }
    }
    say(`ok: all ${built.length} files are the same as those on GitHub`);

    gh(["release", "upload", tag, signLine(releaseLine(version, ours), key, readFileSync(join(source, "agent/release.go"), "utf8"), work, NAME + ".txt")]);
    gh(["release", "edit", tag, "--draft=false", "--latest=false"]);
    say(`${tag} is signed and published. It cannot be changed any more.`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [what, ...args] = process.argv.slice(2);
  try {
    if (what === "key") makeKey(...args);
    else if (what === "sign") sign(...args);
    else throw new Error('say "key" or "sign"; see the top of this file');
  } catch (e) {
    console.error("release-agent:", e.message);
    process.exitCode = 1;
  }
}
