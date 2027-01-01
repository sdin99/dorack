// Makes the update.sh of a release, with its compose.yaml inside:
//   node packaging/make-update.mjs <version> <compose.yaml> <new file>
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function makeUpdate(version, compose, script = readFileSync(new URL("update.sh", import.meta.url), "utf8")) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("say which version");
  if (!new RegExp(`^  image: ghcr\\.io/sdin99/dorack:${version.replaceAll(".", "\\.")}@sha256:[0-9a-f]{64}$`, "m").test(compose)) throw new Error("this compose.yaml does not name the image of " + version);
  return script.replaceAll("@VERSION@", version).replace("@COMPOSE@\n", () => compose.trimEnd() + "\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version, compose, file] = process.argv.slice(2);
  writeFileSync(file, makeUpdate(version, readFileSync(compose, "utf8")));
}
