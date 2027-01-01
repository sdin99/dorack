// Are the Node.js and PostgreSQL we ship still free of known security fixes?
//
// The dependency scan reads lock files, and Node.js is in none of them. For
// two months the image had a version with an exploited flaw (CVE-2026-111497)
// while every check was green.
//
//   node scripts/check-base-versions.mjs [--image <ref>] [--self-test]
//
// --image also asks the Node.js inside that image, because a digest can name
// another version than the tag in front of it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const NODE = "https://nodejs.org/dist/index.json";
const POSTGRES = "https://www.postgresql.org/versions.json";
const parts = version => version.replace(/^v/, "").split(".").map(Number);

// Node.js marks its security releases, so a newer one without fixes is fine.
export function nodeFault(version, releases) {
  const [major, minor, patch] = parts(version);
  if (![major, minor, patch].every(Number.isInteger)) return `node ${version}: name the full version, such as 22.24.0`;
  const line = releases.filter(r => parts(r.version)[0] === major);
  if (!line.some(r => r.version === "v" + version)) return `node ${version}: not in the list of releases`;
  const missed = line.filter(r => {
    const [, m, p] = parts(r.version);
    return r.security && (m > minor || (m === minor && p > patch));
  });
  return missed.length ? `node ${version}: security fixes since then, the latest in ${missed[0].version.slice(1)} (${missed[0].date})` : null;
}

// PostgreSQL does not mark them. Its minor releases only ever bring fixes.
export function postgresFault(version, releases) {
  const [major, minor] = parts(version);
  if (!Number.isInteger(minor)) return `postgres ${version}: name the full version, such as 17.12`;
  const line = releases.find(r => r.major === String(major));
  if (!line) return `postgres ${version}: not in the list of releases`;
  if (!line.supported) return `postgres ${version}: no longer gets fixes`;
  return minor < Number(line.latestMinor) ? `postgres ${version}: ${major}.${line.latestMinor} is out (${line.relDate})` : null;
}

// Every image line has to be understood. One that is not must not pass unseen.
export function versionsIn(file, text) {
  const found = [...text.matchAll(/^\s*(?:FROM(?:\s+--platform=\S+)?|-?\s*image:)\s+(node|postgres):([^\s@]+)/gm)].map(m => ({ file, name: m[1], version: m[2].replace(/-.*$/, "") }));
  if (!found.length) throw new Error(`${file}: no node or postgres image found`);
  return found;
}

function selfTest() {
  const node = [["v22.24.0", true], ["v22.23.4", true], ["v22.23.3", false], ["v22.23.2", true], ["v24.1.0", true]]
    .map(([version, security]) => ({ version, security, date: "2026-01-01" }));
  const postgres = [{ major: "17", latestMinor: "12", relDate: "2026-11-12", supported: true }, { major: "13", latestMinor: "23", supported: false }];
  const cases = [
    [nodeFault("22.24.0", node), null], [nodeFault("22.23.3", node), /22\.24\.0/], [nodeFault("22.23.2", node.slice(2)), null],
    [nodeFault("22", node), /full version/], [nodeFault("22.99.0", node), /not in the list/],
    [postgresFault("17.12", postgres), null], [postgresFault("17.11", postgres), /17\.12 is out/], [postgresFault("17", postgres), /full version/],
    [postgresFault("13.23", postgres), /no longer/], [postgresFault("9.6", postgres), /not in the list/],
    [versionsIn("x", "FROM --platform=$BUILDPLATFORM node:22.24.0-alpine@sha256:aa AS build\nFROM node:22.23.4-alpine\n    image: postgres:17.12-alpine@sha256:bb\n")
      .map(v => v.name + v.version).join(), /^node22\.24\.0,node22\.23\.4,postgres17\.12$/],
  ];
  cases.forEach(([got, want], i) => {
    if (want === null ? got !== null : !want.test(got ?? "")) throw new Error(`self-test ${i + 1}: ${got}`);
  });
  console.log(`ok: ${cases.length} cases judged as they should be`);
}

async function list(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}. This is not a pass.`);
  return res.json();
}

if (process.argv.includes("--self-test")) selfTest();
else {
  const root = new URL("../", import.meta.url);
  const used = ["Dockerfile", "compose.yaml", "deploy/postgres/statefulset.yaml", "deploy/backup/kustomization.yaml"].flatMap(file => versionsIn(file, readFileSync(new URL(file, root), "utf8")));
  const at = process.argv.indexOf("--image");
  if (at > 0) {
    const image = process.argv[at + 1];
    used.push({ file: image, name: "node", version: execFileSync("docker", ["run", "--rm", "--network", "none", "--entrypoint", "node", image, "-p", "process.versions.node"], { encoding: "utf8" }).trim() });
  }
  const [node, postgres] = await Promise.all([list(NODE), list(POSTGRES)]);
  let faults = 0;
  for (const { file, name, version } of used) {
    const fault = name === "node" ? nodeFault(version, node) : postgresFault(version, postgres);
    if (fault) faults++;
    console.log(fault ? `::error::${file}: ${fault}` : `ok: ${file}: ${name} ${version}`);
  }
  if (faults) process.exitCode = 1;
}
