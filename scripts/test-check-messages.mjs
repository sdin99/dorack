// What a check reports is written for a log. These are the words a person
// reads instead, in every language the app has.
//
//   node scripts/test-check-messages.mjs
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkMessage } from "../web/src/lib/check-message.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = path => readFileSync(resolve(root, path), "utf8");
globalThis.document = { documentElement: { lang: "en" } };
const problems = [];
const say = lang => {
  const texts = JSON.parse(read(`web/src/i18n/locales/${lang}/common.json`));
  return (key, values = {}) => {
    const text = key.split(".").reduce((at, part) => at?.[part], texts);
    if (typeof text !== "string") { problems.push(`${lang} has no ${key}`); return key; }
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => {
      if (values[name] === undefined) problems.push(`${lang} ${key} has no ${name}`);
      return values[name];
    });
  };
};
const ko = say("ko"), en = say("en");

// 1. Every fixed message in the checks has words in Korean.
const files = [...readdirSync(resolve(root, "api/src/health/adapters")).map(name => "api/src/health/adapters/" + name),
  ...readdirSync(resolve(root, "api/src/agents")).map(name => "api/src/agents/" + name)].filter(name => name.endsWith(".ts"));
let fixed = 0;
for (const file of files) for (const [, message] of read(file).matchAll(/message(?::| =) "([^"]+)"/g)) {
  fixed++;
  for (const t of [ko, en]) checkMessage(t, message);
  if (!/[가-힣]/.test(checkMessage(ko, message))) problems.push(`${file}: "${message}" stays in English`);
}
if (fixed < 40) problems.push(`only ${fixed} messages were found in the checks`);

// 2. Messages that are put together from what was found.
const time = "2026-12-24T03:00:00Z", there = new Date(time).toLocaleString("en");
for (const [message, korean, english] of [
  ["3/3 pods ready", "파드 3/3개 준비됨", "3/3 pods ready"],
  ["2/3 pods ready · jobs: 1 failed, 2 running, 39 succeeded · 4 cronjob(s) · 1 database cluster(s) not ready",
    "파드 2/3개 준비됨 · 잡: 실패 1, 실행 중 2, 성공 39 · 크론잡 4개 · 준비되지 않은 DB 클러스터 1개",
    "2/3 pods ready · Jobs: 1 failed, 2 running, 39 succeeded · CronJobs: 4 · Database clusters not ready: 1"],
  ["1/1 pods ready (cronjobs not readable)", "파드 1/1개 준비됨 · 크론잡을 읽을 권한이 없음", "1/1 pods ready · No permission to read CronJobs"],
  ["2/3 instances ready · last backup failed", "인스턴스 2/3개 준비됨 · 최근 백업 실패", "2/3 instances ready · Last backup failed"],
  ["nothing observed in media — the namespace is empty, or holds only kinds this probe does not read", "네임스페이스에서 확인된 리소스가 없음", "No resources found in the namespace"],
  ["nothing observed in media (and batch/v1 was denied — the ClusterRole may need cronjobs/jobs)", "확인된 리소스가 없고, 잡과 크론잡을 읽을 권한이 없음", "No resources found, and no permission to read Jobs and CronJobs"],
  ["2 endpoint(s)", "준비된 엔드포인트 2개", "Ready endpoints: 2"],
  ["no endpoints — owned by Cluster/pg-main, which decides whether that is expected", "엔드포인트가 없음 (관리 주체: Cluster/pg-main)", "No endpoints (managed by Cluster/pg-main)"],
  [`last run failed (${time})`, `마지막 실행 실패 (${there})`, `Last run failed (${there})`],
  ["last run failed (unknown time)", "마지막 실행 실패", "Last run failed"],
  [`last run succeeded (${time})`, `마지막 실행 성공 (${there})`, `Last run succeeded (${there})`],
  ["last run succeeded", "마지막 실행 성공", "Last run succeeded"],
  [`last scheduled run succeeded (${time})`, `마지막 실행 성공 (${there})`, `Last run succeeded (${there})`],
  [`started ${time}, outcome unknown — its Job is no longer retained (last success ${time})`, `${there}에 시작함, 결과를 확인할 수 없음`, `Started ${there}, result unknown`],
  ['k8s 403 on /api/v1/namespaces/media/pods: {"message":"connection refused"}', "쿠버네티스 API 오류 403", "Kubernetes API error 403"],
  ["proxmox 401 on /nodes/pve/status: ", "Proxmox API 오류 401", "Proxmox API error 401"],
  ["k8s timeout after 5000ms", "응답 시간 초과", "No response in time"],
  ['no adapter for probe type "snmp"', "알 수 없는 검사 방식: snmp", "Unknown check method: snmp"],
  // These already read as they are.
  ["HTTP 503", "HTTP 503", "HTTP 503"],
  ["ExternalName → db.example.com", "ExternalName → db.example.com", "ExternalName → db.example.com"],
]) for (const [t, wanted] of [[ko, korean], [en, english]]) {
  const got = checkMessage(t, message);
  if (got !== wanted) problems.push(`"${message}"\n    gives "${got}"\n    not   "${wanted}"`);
}
if (checkMessage(ko, undefined) !== undefined) problems.push("no message should stay no message");

for (const problem of problems) console.error("  " + problem);
console.log(problems.length ? `${problems.length} problem(s)` : `ok: ${fixed} fixed messages and the composed ones`);
process.exit(problems.length ? 1 : 0);
