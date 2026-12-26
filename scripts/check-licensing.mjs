// Run at the repo root. --built also checks the exact browser downloads after pnpm build.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

const read = path => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const json = path => JSON.parse(read(path));
const digest = path => createHash("sha256").update(read(path)).digest("hex");

// Canonical FSF and ASF texts and the prior project notice.
assert.equal(digest("LICENSE"), "0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0");
assert.equal(digest("LICENSES/Apache-2.0.txt"), "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30");
assert.equal(digest("LICENSES/MIT.txt"), "f110846d378695b991f0bfdbdc147a776cd52d5818cc2753f4ee033406a3ede4");
for (const root of [".", "api", "web", "site", "e2e", "scripts/mcp-lab/typescript"]) {
  assert.equal(json(root + "/package.json").license, "AGPL-3.0-only", root);
}
for (const lab of ["api-lab", "mcp-lab"]) {
  assert.match(read("scripts/" + lab + "/rust/Cargo.toml"), /^license = "AGPL-3\.0-only"$/m);
}
const adapter = read("web/public/dorack-pc.mjs");
assert.match(adapter, /^#!\/usr\/bin\/env node\n\/\/ SPDX-License-Identifier: Apache-2\.0\n/);
assert(adapter.includes(read("LICENSES/Apache-2.0.txt")), "PC download needs the entire Apache license");
const label = "org.opencontainers.image.licenses=AGPL-3.0-only AND Apache-2.0";
assert(read("Dockerfile").replaceAll('"', "").includes(label));
assert(read(".github/workflows/release.yml").includes(label));
assert.deepEqual(json("api/src/distribution.json"), { version: "", publicSource: "" }, "Keep site-specific metadata out of git");
if (process.argv.includes("--built")) {
  const dir = "web/dist/assets";
  const matches = readdirSync(dir).filter(f => /^AGPL-3\.0-only-.*\.txt$/.test(f));
  assert.equal(matches.length, 1, "Missing or ambiguous license download");
  assert.equal(read(dir + "/" + matches[0]), read("LICENSE"));
  assert.equal(read("web/dist/dorack-pc.mjs"), adapter);
  assert.equal(json("api/dist/distribution.json").publicSource, "");
}
console.log("ok: component licensing, notices, image labels and PC adapter");
