// The install command in the app and the documentation name one agent release.
// Usage: node scripts/check-agent-version.mjs [version about to be released]
import { readFileSync } from "node:fs";

const files = [
  "web/src/features/lab/agent.ts",
  "site/src/content/docs/docs/agent.md",
  "site/src/content/docs/ko/docs/agent.md",
];
const link = /\/releases\/download\/agent-v([^/\s]+)\/install\.sh/g;
const found = files.flatMap(file => {
  const text = readFileSync(new URL("../" + file, import.meta.url), "utf8");
  const versions = [...text.matchAll(link)].map(match => match[1]);
  if (!versions.length) throw new Error(`${file} has no install address`);
  return versions.map(version => ({ file, version }));
});
const expected = process.argv[2] ?? found[0].version;
if (!/^\d+\.\d+\.\d+$/.test(expected)) throw new Error(`"${expected}" is not a version like 1.2.3`);
const wrong = found.filter(({ version }) => version !== expected);
for (const { file, version } of wrong) console.error(`${file} installs ${version}, not ${expected}`);
if (wrong.length) process.exit(1);
console.log(`ok: the app and the documentation install agent ${expected}`);
