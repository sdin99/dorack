// What update.sh needs to know before a release is made. The updates themselves
// are tried by test-update.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { makeUpdate } from "../packaging/make-update.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const source = read("compose.yaml"), script = read("packaging/update.sh");
const plain = createHash("sha256").update(source.replace(/^ {2}image: \$\{DORACK_IMAGE.*$/m, "  image: @")).digest("hex");
const known = /^KNOWN="([0-9a-f\n]+)"$/m.exec(script)[1].split("\n");
assert(known.every(sum => /^[0-9a-f]{64}$/.test(sum)));
assert.equal(known.at(-1), plain, `compose.yaml is not what it was. Add this line to the end of KNOWN in packaging/update.sh, and keep those of the releases:\n${plain}`);

const compose = source.replace(/\$\{DORACK_IMAGE[^}]*\}/, "ghcr.io/sdin99/dorack:1.2.3@sha256:" + "ab".repeat(32)), made = makeUpdate("1.2.3", compose, script);
assert(!/@(VERSION|COMPOSE)@/.test(made) && made.includes("\nVERSION=1.2.3\n") && made.includes("/download/v1.2.3/update.sh"));
// Whatever is in the file, the shell takes it as it is.
const end = "\nEND OF COMPOSE.YAML\n", from = made.indexOf("<<'END OF COMPOSE.YAML'\n") + 24;
assert.equal(made.slice(from, made.indexOf(end) + 1), compose);
assert(!compose.includes(end));
assert.throws(() => makeUpdate("1.2.4", compose, script), /does not name the image/);
assert.throws(() => makeUpdate("", compose, script), /which version/);
assert.throws(() => makeUpdate("1.2.3", source, script), /does not name the image/);
console.log("update.sh: ok");
