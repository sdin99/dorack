// The install command in the app and the documentation name one agent release.
// Usage: node scripts/check-agent-version.mjs [version about to be released]
import { readFileSync } from "node:fs";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const files = [
  "site/src/content/docs/docs/agent.md",
  "site/src/content/docs/ko/docs/agent.md",
];
const link = /\/releases\/download\/agent-v([^/\s]+)\//g;
const found = files.flatMap(file => {
  const versions = [...read(file).matchAll(link)].map(match => match[1]);
  if (!versions.length) throw new Error(`${file} has no install address`);
  return versions.map(version => ({ file, version }));
});
const app = "api/src/agents/release.ts", named = /AGENT_VERSION = "([^"]+)"/.exec(read(app))?.[1];
if (!named) throw new Error(`${app} names no version`);
found.unshift({ file: app, version: named });
const expected = process.argv[2] ?? named;
if (!/^\d+\.\d+\.\d+$/.test(expected)) throw new Error(`"${expected}" is not a version like 1.2.3`);
const wrong = found.filter(({ version }) => version !== expected);
for (const { file, version } of wrong) console.error(`${file} installs ${version}, not ${expected}`);
if (wrong.length) process.exit(1);
// Without a key nobody could update from Dorack, and that release would stay.
if (process.argv[2] && !/^var releaseKeys = "[^"]+"/m.test(read("agent/release.go"))) throw new Error("agent/release.go has no key for releases");
console.log(`ok: the app and the documentation install agent ${expected}`);
