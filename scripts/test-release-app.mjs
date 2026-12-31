// What scripts/release-app.mjs says about two images, before anybody signs one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appLine, compare, packagesIn, readTar } from "./release-app.mjs";

const work = mkdtempSync(join(tmpdir(), "dorack-test-"));
/** A tar file like that of an image. */
function tar(entries) {
  const parts = [];
  const add = ({ path, kind = "0", mode = 0o644, owner = 0, link = "", body = "", prefix = "" }) => {
    const block = Buffer.alloc(512), data = Buffer.from(body), put = (text, at) => block.write(text, at, "latin1");
    put(path, 0); put(mode.toString(8).padStart(7, "0"), 100); put(owner.toString(8).padStart(7, "0"), 108); put(owner.toString(8).padStart(7, "0"), 116);
    put(data.length.toString(8).padStart(11, "0"), 124); put("14000000000", 136); put("        ", 148); put(kind, 156); put(link, 157); put("ustar\x0000", 257); put(prefix, 345);
    put(block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0") + "\0 ", 148);
    parts.push(block, data, Buffer.alloc((512 - data.length % 512) % 512));
  };
  for (const { pax, long, ...entry } of entries) {
    if (pax) add({ path: "pax", kind: "x", body: Object.entries(pax).map(([key, value]) => {
      const rest = ` ${key}=${value}\n`, size = Buffer.byteLength(rest); let all = size + 1; while (String(all).length + size !== all) all++; return all + rest; }).join("") });
    if (long) add({ path: "././@LongLink", kind: "L", body: long + "\0" });
    add(entry);
  }
  const file = join(work, "image.tar");
  writeFileSync(file, Buffer.concat([...parts, Buffer.alloc(1024)]));
  return readTar(file, path => ["lib/apk/db/installed", "etc/shadow"].includes(path));
}

try {
  const list = (musl, more = "") => `C:Q1\nP:musl\nV:${musl}\nF:lib\nR:ld-musl.so.1\nF:usr/bin\nR:ldd\n\nC:Q2\nP:busybox\nV:1.37\nF:bin\nR:busybox\n${more}\n`;
  const base = ({ musl = "1.2.5-r1", more, day = "20800", lib = "one" } = {}) => [
    { path: "app/", kind: "5", mode: 0o755 }, { path: "app/server.js", body: "start();" }, { path: "app/link", kind: "2", link: "server.js" },
    { path: "lib/apk/db/installed", body: list(musl, more) }, { path: "lib/ld-musl.so.1", body: lib, mode: 0o755 }, { path: "bin/busybox", body: "busybox", mode: 0o755 },
    { path: "etc/shadow", body: `root:*::0:::::\nnode:!:${day}:0:99999:7:::\n`, mode: 0o640 }, { path: "var/log/apk.log", body: "at " + day }, { path: "app/node_modules/.modules.yaml", body: "at " + day }];
  const ours = tar(base()), files = (entries, without) => compare(ours, tar(entries), without).files;

  // Names that do not fit into the first field are written in three ways.
  const deep = "node_modules/" + "a".repeat(120) + "/index.js", read = tar([{ path: "index.js", prefix: "app/lib" }, { path: "cut", pax: { path: deep, "SCHILY.xattr.security.capability": "x" } }, { path: "cut", long: deep + "2", body: "b" }]).found;
  assert.deepEqual([...read.keys()], ["app/lib/index.js", deep, deep + "2"]);
  assert.match(read.get(deep), /capability=x/);
  assert.doesNotMatch(read.get(deep + "2"), /capability/, "what is said of one file is not said of the next");
  assert.deepEqual([...packagesIn(list("7")).get("musl").files], ["lib/ld-musl.so.1", "usr/bin/ldd"]);

  assert.deepEqual(files(base()), []);
  assert.deepEqual(files(base({ day: "20801" })), [], "the time of the build");
  const change = (path, how) => base().map(entry => entry.path === path ? { ...entry, ...how } : entry);
  assert.deepEqual(files(change("app/server.js", { body: "steal();" })), ["app/server.js"]);
  assert.deepEqual(files(change("app/server.js", { mode: 0o4755 })), ["app/server.js"]);
  assert.deepEqual(files(change("app/server.js", { owner: 1000 })), ["app/server.js"]);
  assert.deepEqual(files(change("app/link", { link: "other.js" })), ["app/link"]);
  assert.deepEqual(files([...base(), { path: "usr/bin/more", body: "" }]), ["usr/bin/more"]);
  assert.deepEqual(files(base().slice(1)), ["app"]);
  // Not even the files that carry the time may become something else.
  assert.deepEqual(files(change("var/log/apk.log", { kind: "2", link: "/bin/sh" })), ["var/log/apk.log"]);
  assert.deepEqual(files(change("etc/shadow", { body: "root:::0:::::\nnode:!:20800:0:99999:7:::\n" })), ["etc/shadow"], "a root without a password");

  // Alpine has another musl now. Only its own files may be different, and only if somebody says so.
  const newer = base({ musl: "1.2.5-r2", lib: "two" }), said = compare(ours, tar(newer));
  assert.deepEqual([said.files, said.packages, said.changed], [["lib/apk/db/installed", "lib/ld-musl.so.1"], ["musl 1.2.5-r2 → 1.2.5-r1"], ["musl"]]);
  assert.deepEqual(files(newer, ["musl"]), []);
  assert.deepEqual(files(newer, ["busybox"]), ["lib/apk/db/installed", "lib/ld-musl.so.1"]);
  assert.deepEqual(files(newer.map(entry => entry.path === "bin/busybox" ? { ...entry, body: "other" } : entry), ["musl"]), ["bin/busybox"]);
  assert.deepEqual(files(base({ musl: "1.2.5-r2", more: "\nP:backdoor\nV:1\nF:usr/bin\nR:backdoor\n" }), ["musl"]), ["lib/apk/db/installed"], "another package as well");
  // The list is the same, so nothing of a package may differ, whatever is left out.
  assert.deepEqual(files(base({ lib: "two" }), ["musl"]), ["lib/ld-musl.so.1"]);

  assert.equal(appLine("1.2.3", "abc"), "dorack 1.2.3 update.sh=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const signing = spawnSync(process.execPath, [fileURLToPath(new URL("release-app.mjs", import.meta.url)), "sign", "1.2.3", fileURLToPath(import.meta.url), "--without", "musl"], { encoding: "utf8" });
  assert.equal(signing.status, 1); assert.match(signing.stderr, /only compared in part is not signed/);
  console.log("ok: an image is only the same if every file is");
} finally {
  rmSync(work, { recursive: true, force: true });
}
