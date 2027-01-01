// Takes the pictures of the documentation, in both languages and themes.
// docs-shots.yaml starts a new, empty installation with an example network and
// runs this script there. It writes to site/src/assets/shots.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";

const out = process.env.OUT ?? new URL("../site/src/assets/shots/", import.meta.url).pathname;
const words = {
  ko: { locale: "ko-KR", first: "첫 노드 만들기", host: "물리 호스트", agent: "추가 후 에이전트 연결", method: "검사 방식", enable: "상태 검사 사용", test: "연결 테스트", ok: "정상", save: "모니터링 저장", newRunbook: "새 런북", template: "운영 절차", create: "만들고 편집",
    edit: "편집", storage: "런북 저장소", usage: "사용량 기록", job: "인증서 갱신", runbook: { title: "데이터베이스 복원", summary: "백업에서 app 데이터베이스를 복원하는 절차", markdown: `## 사전 조건

- [x] [[node:nas]]에서 최신 백업 확인
- [ ] [[node:web-01]]의 앱 중지

:::warning[기존 데이터가 지워집니다]
복원하기 전에 현재 데이터베이스를 따로 보관합니다.
:::

## 복원

\`\`\`bash
pg_restore --clean -d app app.dump
\`\`\`
` } },
  en: { locale: "en-US", first: "Add your first node", host: "Physical host", agent: "Connect an agent after adding", method: "Check method", enable: "Enable check", test: "Test connection", ok: "Healthy", save: "Save monitoring", newRunbook: "New runbook", template: "Operating procedure", create: "Create and edit",
    edit: "Edit", storage: "Runbook storage", usage: "Usage history", job: "Certificate renewal", runbook: { title: "Restore the database", summary: "How to restore the app database from a backup", markdown: `## Before you start

- [x] Find the latest backup on [[node:nas]]
- [ ] Stop the app on [[node:web-01]]

:::warning[This deletes the current data]
Make a copy of the current database first.
:::

## Restore

\`\`\`bash
pg_restore --clean -d app app.dump
\`\`\`
` } },
};
// Without this, headless Chromium on Linux rounds every letter to whole pixels and spreads the words.
const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });
const painter = await browser.newPage();

async function save(name, png) {
  const url = await painter.evaluate(async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas.toDataURL("image/webp", 0.86);
  }, "data:image/png;base64," + png.toString("base64"));
  writeFileSync(`${out}/${name}.webp`, Buffer.from(url.split(",")[1], "base64"));
  console.log(name);
}

// Opens the app in one language. each() runs once per theme.
async function open(lang) {
  const w = words[lang];
  const context = await browser.newContext({
    baseURL: process.env.BASE_URL, viewport: { width: 1024, height: 640 }, deviceScaleFactor: 2,
    locale: w.locale, timezoneId: "Asia/Seoul",
  });
  await context.addInitScript(value => localStorage.setItem("dorack-lang", value), lang);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const button = name => page.getByRole("button", { name, exact: true });
  const each = async (name, picture) => {
    for (const theme of ["light", "dark"]) {
      await page.evaluate(v => { document.documentElement.dataset.theme = v; }, theme);
      await page.waitForTimeout(400);
      await save(`${name}-${lang}-${theme}`, await picture());
    }
  };
  const signIn = await context.request.post("/api/auth/login", { data: { username: "admin", password: process.env.ADMIN_PASSWORD } });
  if (!signIn.ok()) throw new Error(`Sign-in failed: ${signIn.status()}`);
  return { w, context, page, button, each };
}

// The steps of the quickstart, with the words of the guide.
for (const lang of Object.keys(words)) {
  const { w, context, page, button, each } = await open(lang);
  await page.goto("/");
  await button(w.first).click();
  await page.getByText(w.host, { exact: true }).first().waitFor();
  await page.getByTestId("create-name").fill("nas");
  await page.getByTestId("create-ip").fill("192.0.2.10");
  await page.getByRole("checkbox", { name: w.agent }).uncheck({ force: true });
  await each("add", () => page.locator(".rw-dialog:has(#create-node)").screenshot({ omitBackground: true }));
  await page.getByTestId("create-submit").click();
  await page.locator("#create-node").waitFor({ state: "detached" });

  await page.goto("/?node=nas");
  await page.locator("[data-tab=monitor]").click();
  await page.locator('[data-check="infra"]').click();
  await page.getByRole("switch", { name: w.enable }).click();
  await page.getByRole("combobox", { name: w.method }).click();
  await page.getByRole("option", { name: "TCP", exact: true }).click();
  await page.locator(".check-settings input:not([type=checkbox]):not([role=switch])").nth(1).fill("22");
  await button(w.test).click();
  await page.locator(".check-settings").getByText(w.ok).first().waitFor();
  await button(w.save).click();
  // The first check runs within one interval of 30 seconds.
  await page.locator(".check-settings").waitFor({ state: "detached" });
  await page.goto("/?node=nas");
  await page.locator('[data-check="infra"][data-state="ok"]').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1000);
  await each("first", () => page.screenshot());

  await page.goto("/runbooks");
  await button(w.newRunbook).first().click();
  await page.getByText(w.template, { exact: true }).first().waitFor();
  await button(w.create).waitFor();

  // Leave the map empty for the next language.
  await context.request.delete("/api/nodes/nas");
  const [row] = await (await context.request.get("/api/nodes/archive/list")).json();
  const purged = await context.request.post("/api/nodes/archive/purge", { data: row });
  if (!purged.ok()) throw new Error(`The node was not removed: ${purged.status()}`);
  await context.close();
}

// The example network of docs-shots.yaml. backup-01 does not exist, and neither
// does restic on it. Nothing listens on the port of Jellyfin.
const tcp = (port, host) => ({ type: "tcp", port, ...(host && { host }) });
const nodes = [
  { id: "router", type: "router", tags: ["network"], ip: "192.0.2.1", probe: tcp(443) },
  { id: "pve-01", type: "host", parentId: "router", tags: ["rack-a"], ip: "192.0.2.11", probe: tcp(8006), software: ["proxmox-ve"] },
  { id: "nas", type: "host", parentId: "router", tags: ["storage"], ip: "192.0.2.10", probe: tcp(22) },
  { id: "media", type: "share", parentId: "nas", tags: ["storage"], probe: tcp(445, "192.0.2.10") },
  { id: "db-01", type: "vm", parentId: "pve-01", tags: ["env:prod"], ip: "192.0.2.21", probe: tcp(22), softwareProbes: { postgresql: tcp(5432) } },
  { id: "web-01", type: "vm", parentId: "pve-01", tags: ["env:prod"], ip: "192.0.2.22", probe: tcp(22),
    softwareProbes: { nginx: { type: "http", url: "http://192.0.2.22/" }, grafana: tcp(3000), jellyfin: tcp(8096) } },
  { id: "backup-01", type: "vm", parentId: "pve-01", tags: ["env:prod"], ip: "192.0.2.23", probe: tcp(22) },
  { id: "restic", type: "container", parentId: "backup-01", tags: ["env:prod"], ip: "192.0.2.23", probe: tcp(8000) },
];
const edges = [["web-01", "db-01", "depends"], ["web-01", "media", "mounts"], ["router", "web-01", "routes"], ["backup-01", "nas", "depends"]];
const listen = port => createServer((_, response) => response.end()).listen(port);
listen(22);
listen(80);

const { context: setup } = await open("en");
const post = async (path, data) => {
  const response = await setup.request.post(path, { data });
  if (!response.ok()) throw new Error(`${path}: ${response.status()}`);
};
for (const { id, type, parentId, tags, ip, probe, softwareProbes, software = Object.keys(softwareProbes ?? {}) } of nodes) {
  await post("/api/nodes", { id, type, parentId, name: id, tags, meta: { manual: { ip }, probe, software, softwareProbes } });
}
for (const [sourceId, targetId, type] of edges) await post("/api/edges", { sourceId, targetId, type });
// Grafana starts after its first failure, so the alerts also show a recovery.
const until = async (kind, count) => {
  for (let i = 0; i < 90; i++) {
    const list = await (await setup.request.get("/api/alerts?view=bell")).json();
    if (list.filter(row => row.eventKind === kind).length >= count) return;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(`No alert: ${kind}`);
};
await until("opened", 4);
listen(3000);
await until("recovered", 1);
await setup.close();

// A day of a server that was silent for a while at night, as /api/usage would answer.
const HOUR = 3600_000, STEP = HOUR / 12, end = Date.parse("2026-12-26T05:20:00Z"), night = Date.parse("2026-12-25T18:20:00Z");
const away = { from: night, to: night + 25 * 60_000 }, times = Array.from({ length: 288 }, (_, i) => end - (288 - i) * STEP).filter(at => at + STEP <= away.from || at >= away.to);
const wave = (i, size) => (Math.sin(i * 2.1) + Math.sin(i * 0.7 + 1) + Math.sin(i * 5.3)) * size, near = (at, center, width) => Math.exp(-(((at - center) / HOUR / width) ** 2));
const line = value => times.map((at, i) => Math.round(value(at, i) * 10) / 10);
const cpu = (at, i) => 16 + 26 * near(at, end - 17 * HOUR, 2.4) + 34 * near(at, night, 0.5) + wave(i, 0.9), memory = (at, i) => at < night ? 58 + 24 * near(at, night, 2.2) + wave(i, 0.3) : 44 + 9 * near(at, end, 6) + wave(i, 0.3);
const usage = { range: "24h", from: end - 24 * HOUR, to: end, since: end - 90 * 24 * HOUR, every: STEP, apart: STEP * 2.5, at: times,
  series: [{ key: "cpu", gpu: 0, mean: line(cpu), max: line((at, i) => cpu(at, i) + 9 + Math.abs(wave(i, 3))) },
    { key: "mem", gpu: 0, mean: line(memory), max: line((at, i) => memory(at, i) + 1.5), total: times.map(() => 32) },
    { key: "disk", gpu: 0, mean: line((_, i) => 71 + i * 0.01), total: times.map(() => 931.5) }],
  marks: [{ kind: "silent", ...away }, { kind: "boot", from: away.to - 40_000, to: away.to - 40_000 }] };

// The same for the monitoring page: the NAS ran out of memory earlier, and
// Jellyfin on web-01 failed along with it.
const MIN = 60_000, now = Math.floor(Date.now() / MIN) * MIN, lost = now - 9 * HOUR - 12 * MIN, back = lost + 6 * MIN, lostId = "11111111-2222-4333-8444-555555555555";
const busy = { nas: [11, 55, 72, 16], "pve-01": [24, 61, 48, 64], "db-01": [22, 68, 37, 16], "web-01": [17, 53, 74, 32], "backup-01": [5, 21, 93, 8] };
const ripple = (value, i, seed) => Math.max(0, Math.round((value + Math.sin(i * 2.1 + seed) + Math.sin(i * 0.7 + seed * 3) * 1.4) * 10) / 10);
const backup = "/srv/backup";
const machine = ([cpu, mem, disk, memTotal], i, name) => ({ ...(name === "backup-01" && { diskName: backup }), at: Date.now(), cpu, mem, memTotal, disk, diskTotal: 931.5, netIn: cpu * 61_000, netOut: cpu * 23_000 });
const hourOf = ([cpu, mem, disk], seed) => { const of = (value, size) => Array.from({ length: 60 }, (_, i) => ripple(value, i, seed) * size); return { cpu: of(cpu, 1), mem: of(mem, 1), disk: Array(60).fill(disk), netIn: of(cpu, 61_000), netOut: of(cpu, 23_000) }; };
function monitoring(uid) {
  const names = Object.keys(busy), by = pick => Object.fromEntries(names.map((name, i) => [uid[name], pick(busy[name], i, name)]));
  const others = [{ uid: uid["web-01"], name: "web-01", program: "Jellyfin" }], cause = { key: "memory", sure: false };
  const one = (id, name, kind, from, to, more = {}) => ({ id, uid: uid[name], checkKey: null, kind, from, to, label: null, cause: null, ...more, facts: { name, ...more.facts } });
  const nas = one(lostId, "nas", "lost", lost, back, { cause, facts: { boot: back - 2 * MIN, others } });
  const events = [one("e1", "web-01", "maintenance", now - 3 * HOUR, now - 2.5 * HOUR), one("e2", "db-01", "stopped", now - 6 * HOUR, now - 6 * HOUR + 9 * MIN, { facts: { boot: now - 6 * HOUR + 8 * MIN }, cause: { key: "stopped", sure: true } }), nas];
  const silence = [{ uid: uid.nas, kind: "silent", from: lost, to: back }, { uid: uid.nas, kind: "boot", from: back - 2 * MIN, to: back - 2 * MIN }];
  // The minutes from an hour before to half an hour after. added() is what the NAS used on top until it was gone.
  const around = (value, seed, added) => Array.from({ length: 96 }, (_, i) => added && i >= 60 && i < 66 ? null : added && i === 59 ? value + added(1) : ripple(value + (added && i > 20 && i < 60 ? added((i - 20) / 39) : 0), i, seed));
  return url => {
    const path = url.pathname.replace("/api/monitoring/", ""), from = Number(url.searchParams.get("from")), to = Number(url.searchParams.get("to")), every = Number(url.searchParams.get("every"));
    if (path === "now") return { at: Date.now(), enabled: true, servers: by(machine) };
    if (path === "hour") return { from: now - HOUR, every: MIN, servers: by(hourOf), high: [{ uid: uid["backup-01"], what: "disk", name: backup, value: 93, since: now - 50 * HOUR, fullAt: now + 21 * 24 * HOUR, left: 65.2 }] };
    if (path === "events") return { events };
    if (path === "events/find") return { events, count: events.length, beyond: 0, first: lost, servers: [...new Set(events.map(event => event.uid))] };
    if (path === "events/days") return { days: [], oldest: now - 90 * 24 * HOUR };
    if (path === "history") return { from, to, every, marks: [...silence, { uid: uid["db-01"], kind: "silent", from: events[1].from, to: events[1].to }, { uid: uid["web-01"], kind: "maintenance", from: events[0].from, to: events[0].to }],
      servers: by(([cpu], seed, name) => Array.from({ length: Math.ceil((to - from) / MIN / every) }, (_, i) => {
        const at = from + i * every * MIN, silent = name === "nas" && at >= lost && at < back;
        return silent ? null : ripple(cpu + (name === "backup-01" ? 58 : name === "nas" ? 0 : 20) * near(at, name === "backup-01" ? lost - 5 * HOUR : now - 2 * HOUR, name === "backup-01" ? 0.7 : 3) + (name === "nas" && at < lost && at > lost - 40 * MIN ? 27 : 0), i, seed);
      })) };
    return { ...nas, own: uid.nas, marks: silence, before: { count: 0, events: [] }, after: { count: 0, events: [] },
      machine: null, causes: [{ ...cause, why: [{ key: "mem", value: 93, usual: 55 }, { key: "grew", value: 38 }, { key: "boot" }] }],
      steps: [{ at: lost - MIN, key: "last", values: { cpu: 38, mem: 93, disk: 72 } }, { at: lost, key: "lost" }, { at: back - 2 * MIN, key: "booted" }, { at: back, key: "back" }],
      kept: { servers: [{ uid: uid.nas, name: "nas" }, { uid: uid["web-01"], name: "web-01" }], spans: [{ from: lost - HOUR, lines: [{ uid: uid.nas, key: "mem", v: around(55, 1, part => 38 * part) }, { uid: uid.nas, key: "cpu", v: around(11, 2, () => 27) }, { uid: uid["web-01"], key: "cpu", v: around(17, 3) }] }],
        processes: [{ uid: uid.nas, at: lost - MIN, list: [{ name: "photoprism", count: 3, cpu: 31.4, memory: 11.2 * 2 ** 30 }, { name: "smbd", count: 8, cpu: 4.1, memory: 0.4 * 2 ** 30 }] }] } };
  };
}

// The week before this one, in which the disk of the backup server filled up further and web-01 got busier.
const DAY = 24 * HOUR, SEOUL = 9 * HOUR, monday = (Math.floor(((now + SEOUL) / DAY + 3) / 7) - 1) * 7 * DAY - 3 * DAY - SEOUL, day = at => new Date(at + SEOUL).toISOString().slice(0, 10);
function weekly(uid) {
  const id = "22222222-3333-4444-8555-666666666666", names = Object.keys(busy), place = name => ({ uid: uid[name], name }), sunday = monday + 7 * DAY;
  const by = { "backup-01": [0, 0, 2.3], "web-01": [14, 1, 0.4], nas: [1, 3, 0.6], "db-01": [-1, 0, 0.2], "pve-01": [2, 0, 0.1] }, eighths = value => Array.from({ length: 56 }, (_, i) => ripple(value(i) + 9 * near(i % 8, 6, 1.5 / HOUR), i, 4));
  const server = name => { const [cpu, mem, disk] = busy[name], [c, m, d] = by[name], own = name === "web-01" ? 31 : cpu;
    return { ...place(name), id: name, depth: 0, cpu: { mean: own, max: Math.min(98, own + 41), by: c }, mem: { mean: mem, max: mem + 9, by: m }, disk: { name: name === "backup-01" ? backup : "/", used: disk, by: d }, share: 1, away: name === "nas" ? 6 * MIN : 0 }; };
  const from = monday + 2 * DAY + 18 * HOUR, event = { id: lostId, ...place("nas"), kind: "lost", from, to: from + 6 * MIN, boot: from + 4 * MIN, others: [{ ...place("web-01"), program: "Jellyfin" }], cause: { key: "memory", sure: false }, label: null };
  const content = { servers: names.map(server), eventCount: 1, deaf: 0, events: [event], changes: [
    { ...place("backup-01"), what: "full", disk: backup, used: 93, left: 65.2, perDay: 0.33, full: sunday + 21 * DAY, line: Array.from({ length: 31 }, (_, i) => Math.round((83.1 + i * 0.33) * 10) / 10) },
    { ...place("nas"), what: "event", why: "others", id: lostId, rows: [{ ...place("nas"), kind: "lost", from, to: from + 6 * MIN }, { ...place("web-01"), program: "Jellyfin", kind: "failed", from: from + MIN, to: from + 7 * MIN }] },
    { ...place("web-01"), what: "usage", of: "cpu", from: 17, mean: 31, usual: { mean: 18, of: 4 }, since: monday + 2 * DAY, top: "jellyfin", now: eighths(i => i < 16 ? 15 : 35), before: eighths(() => 15) }] };
  const list = { on: true, hour: 8, zone: "Asia/Seoul", enabled: true, making: false, reports: [0, 1, 2, 3].map(i => ({ id: i ? id.slice(0, -1) + i : id, kind: "week", day: day(monday - i * 7 * DAY), count: [3, 1, 0, 2][i] })) };
  return url => url.pathname.endsWith("/reports") ? list : { id, kind: "week", day: day(monday), zone: "Asia/Seoul", madeAt: sunday + 8 * HOUR, content };
}

for (const lang of Object.keys(words)) {
  const { w, context, page, button, each } = await open(lang);
  await page.goto("/");
  await page.locator(".react-flow__node").nth(nodes.length - 1).waitFor();
  await page.waitForTimeout(1000);
  await each("map", () => page.screenshot());

  await page.locator("#alert-bell").click();
  await page.locator('[data-alert-group="history"]').waitFor();
  await page.locator(".alert-others > button").click();
  await page.mouse.move(0, 0);
  await each("alerts", () => page.locator(".fs-overlay--alerts").screenshot());
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+k");
  await page.keyboard.type("#");
  await page.getByText("env:prod", { exact: true }).last().waitFor();
  await each("search", () => page.screenshot({ clip: { x: 0, y: 0, width: 1024, height: 420 } }));

  await page.goto("/?node=nas");
  await page.locator(".nd-impact .nd-child").last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(1000);
  const list = await page.locator(".nd-impact").boundingBox(); // below its line
  await each("impact", () => page.screenshot({ clip: { x: list.x - 14, y: list.y + 4, width: list.width + 28, height: list.height } }));

  await page.goto("/?node=web-01");
  await page.locator("[data-tab=monitor]").click();
  await page.locator('[data-check="jellyfin"]').waitFor();
  await page.waitForTimeout(1000);
  await each("monitor", () => page.screenshot());

  // A job of web-01 that went wrong last night, after a week in which it did not.
  const web = (await (await context.request.get("/api/nodes/web-01")).json()), due = Math.floor((now + SEOUL) / DAY) * DAY - SEOUL + 4.5 * HOUR - (((now + SEOUL) % DAY) < 5 * HOUR ? DAY : 0), jobId = "33333333-4444-4555-8666-777777777777";
  const job = { id: jobId, nodeUid: web.uid, nodeId: "web-01", nodeName: "web-01", name: w.job, schedule: { every: "day", at: "04:30" }, zone: "Asia/Seoul", grace: 60, state: "failed", code: 1, took: null,
    at: due + 2 * MIN, dueAt: due, doneAt: due - DAY + MIN, nextAt: due + DAY, troubleSince: due + 2 * MIN };
  const runs = Array.from({ length: 5 }, (_, i) => ({ id: "run" + i, dueAt: due - i * DAY, startedAt: due - i * DAY + 1000, endedAt: due - i * DAY + (i ? 48_000 + i * 7000 % 23_000 : 2 * MIN), state: i ? "ok" : "failed", code: i ? 0 : 1 }));
  await page.route("**/api/jobs", route => route.fulfill({ json: { enabled: true, jobs: [job] } }));
  await page.route("**/api/jobs/*/runs", route => route.fulfill({ json: { runs } }));
  await page.setViewportSize({ width: 1024, height: 860 });
  await page.goto(`/?node=web-01&job=${jobId}`);
  await page.getByTestId("job-runs").waitFor();
  await page.evaluate(() => document.activeElement.blur());
  await page.waitForTimeout(1000);
  const last = await page.getByTestId("job-runs").evaluate(el => Math.ceil(el.getBoundingClientRect().bottom)), box = await page.locator(".check-settings-panel").boundingBox();
  await each("job", () => page.screenshot({ clip: { ...box, height: last + 1 } }));
  await page.unroute("**/api/jobs");
  await page.unroute("**/api/jobs/*/runs");
  await page.setViewportSize({ width: 1024, height: 640 });

  const created = await context.request.post("/api/runbooks", { data: { ...w.runbook, category: "sop", nodeRefs: ["db-01", "nas"] } });
  const { id } = await created.json();
  await page.goto(`/runbooks/${id}`);
  await button(w.edit).click();
  await page.locator(".md-admonition").waitFor();
  await page.waitForTimeout(1000);
  await each("editor", () => page.screenshot());
  await context.request.delete(`/api/runbooks/${id}`);

  // Nothing measures web-01 here, so its readings are made up.
  await page.route("**/api/usage/*", route => route.fulfill({ json: usage }));
  await page.route("**/api/inventory", async route => {
    const response = await route.fetch(), json = await response.json(), metrics = { cpu: { pct: 17 }, mem: { used: 17.1, total: 32, unit: "GB" }, disk: { used: 687.4, total: 931.5, unit: "GB" } };
    for (const node of json.nodes) if (node.id === "web-01") node.meta.observed = { ...node.meta.observed, metrics };
    await route.fulfill({ response, json });
  });
  await page.goto("/?node=web-01");
  await button(w.usage).click();
  await page.locator(".usage-dialog .usage-line").first().waitFor();
  await page.waitForTimeout(500);
  await each("usage", () => page.locator(".usage-dialog").screenshot({ omitBackground: true }));
  await page.unroute("**/api/inventory");

  // Every machine of the example, as if an agent ran on it. Here the two that do not exist answer as well.
  const away = ["backup-01", "restic"], uid = Object.fromEntries((await (await context.request.get("/api/inventory")).json()).nodes.map(node => [node.id, node.uid])), answer = monitoring(uid);
  await page.route("**/api/inventory", async route => {
    const response = await route.fetch(), json = await response.json();
    const { currentHealth, meta: { observed } } = json.nodes.find(node => node.id === "nas");
    for (const node of json.nodes) {
      if (busy[node.id]) node.meta.probe = { type: "system", transport: "agent" };
      if (away.includes(node.id)) { node.currentHealth = currentHealth; node.meta.observed = observed; }
    }
    await route.fulfill({ response, json });
  });
  await page.route("**/api/alerts?*", async route => {
    const response = await route.fetch(), json = await response.json();
    await route.fulfill({ response, json: json.filter(row => !away.includes(row.nodeId)) });
  });
  await page.route("**/api/monitoring/**", route => route.fulfill({ json: answer(new URL(route.request().url())) }));
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/monitoring?view=table");
  await page.locator(".mon-table [data-server]").nth(4).waitFor();
  await page.waitForTimeout(1000);
  await each("live", () => page.screenshot());
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/monitoring/history?event=" + lostId);
  await page.locator(".hist-chart").nth(2).waitFor();
  await page.waitForTimeout(1000);
  // The page goes on below the graphs. Their end depends on the length of the texts above.
  const end = await page.locator(".hist-times").evaluate(el => Math.ceil(el.getBoundingClientRect().bottom) + 20);
  await each("history", () => page.screenshot({ clip: { x: 0, y: 0, width: 1280, height: end } }));
  const week = weekly(uid);
  await page.route("**/api/monitoring/reports**", route => route.fulfill({ json: week(new URL(route.request().url())) }));
  await page.goto("/monitoring/reports");
  await page.getByTestId("report-servers").waitFor();
  await page.waitForTimeout(1000);
  await each("report", () => page.screenshot());
  await page.unroute("**/api/inventory");
  await page.unroute("**/api/monitoring/**");
  await page.unroute("**/api/monitoring/reports**");
  await page.unroute("**/api/alerts?*");

  // The approval page, as an AI app opens it. External access is off here.
  const deadline = new Date(Date.now() + 8 * 60_000).toISOString();
  await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: "https://mcp.example.com/mcp", missing: [], tokens: true, generation: 1, locked: false, rows: [] } }));
  await page.route("**/api/ai/request", route => route.fulfill({ json: { books: false, app: "Local MCP", callback: "http://127.0.0.1:45678/callback", deadline } }));
  await page.setViewportSize({ width: 1280, height: 800 }); // the nodes and the summary side by side
  await page.goto("/settings/mcp#request=" + "A".repeat(43));
  for (const id of ["nas", "db-01"]) await page.locator(".sk-option").filter({ hasText: id }).locator("input").check();
  await page.locator(".settings-content").evaluate(element => element.scrollTo(0, 0));
  await page.mouse.move(0, 0);
  await each("ai", () => page.screenshot());

  // What an app gets after its token was made. The address is the one of the guide, and the token is nobody's.
  const link = { id: "7c1e90ab-0000-4000-8000-000000000001", name: null, client: null, seen: null, seenFrom: null, mine: true, maker: "admin", books: true, booksOn: false, monitoringOn: false, nodesOn: false,
    usage: null, events: null, bookMode: null, nodeMode: null, proposals: 0, nodeProposals: 0, last: null, expires: new Date(now + 29 * DAY).toISOString(), pending: false, deadline, paused: false, suspended: false, revoked: false };
  const links = (rows, endpoint = null) => page.route("**/api/ai", route => route.fulfill({ json: { endpoint, missing: [], tokens: true, generation: 1, locked: false, rows } }));
  await links([]);
  await page.route("**/api/ai/token", route => route.fulfill({ json: { id: link.id, token: "dorack_token_" + "EXAMPLE-".repeat(6).slice(0, 43), watched: 3 } }));
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-cursor").click();
  for (const name of ["db-01", "nas", "web-01"]) await page.locator(".sk-option").filter({ hasText: name }).locator("input").check();
  await page.getByTestId("ai-password").fill("not-a-secret");
  await links([{ ...link, app: "Cursor", name: "Cursor", client: "cursor", uids: ["db-01", "nas", "web-01"].map(name => uid[name]), monitoringOn: true, usage: true, events: true }]);
  await page.getByTestId("ai-token-make").click();
  await page.getByTestId("ai-wait").waitFor();
  await page.getByTestId("ai-settings-text").evaluate(box => { box.textContent = box.textContent.replace(location.origin, "https://dorack.example.com"); });
  await page.mouse.move(0, 0);
  await each("ai-token", () => page.screenshot());

  const shared = [...Object.keys(busy).map(name => ({ uid: uid[name], name, server: true })), { uid: uid.router, name: "router", server: false }].sort((a, b) => a.name.localeCompare(b.name));
  await links([{ ...link, app: "Claude", uids: shared.map(node => node.uid) }], "https://mcp.example.com/mcp");
  await page.route("**/api/ai/monitoring", route => route.fulfill({ json: { revision: "one", policy: null, active: true, direct: false, nodes: shared, reads: { count: 0, latest: [] } } }));
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-manage-open").click();
  await page.getByTestId("ai-link-monitoring").click();
  for (const id of ["usage", "events"]) await page.getByTestId("monitoring-" + id).check();
  for (const name of ["db-01", "nas", "web-01"]) await page.getByTestId("monitoring-nodes").getByRole("checkbox", { name, exact: true }).check();
  await page.mouse.move(0, 0);
  await each("ai-monitoring", () => page.screenshot());

  await page.route("**/api/ai/nodes", route => route.fulfill({ json: { revision: "one", policy: null, active: true, nodes: shared.map(({ uid, name }) => ({ uid, name })), added: [], history: [], names: {} } }));
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-manage-open").click();
  await page.getByTestId("ai-link-nodes").click();
  for (const id of ["create-direct", "edit-propose", "delete-propose"]) await page.getByTestId("nodes-" + id).click();
  await page.getByTestId("nodes-targets").locator("summary").click();
  for (const name of ["db-01", "nas", "router", "web-01"]) await page.getByTestId("nodes-targets").getByRole("checkbox", { name, exact: true }).check();
  await page.mouse.move(0, 0);
  await each("ai-nodes", () => page.screenshot());
  await page.setViewportSize({ width: 1024, height: 640 });

  // The address of a repository that does not exist, with the answer it would give.
  const remote = "https://git.example.com/home/runbooks.git";
  await page.route("**/api/git/*", route => {
    const kind = new URL(route.request().url()).pathname.split("/").pop();
    const answer = {
      status: { configured: true, enabled: true, repo: true, branch: "main", dirty: 0, dirtyFiles: [], ahead: 0, behind: 2, remote },
      config: { enabled: true, remote, branch: "main", username: "", authorName: "dorack", authorEmail: "", tokenSet: true,
        source: { enabled: "db", remote: "db", branch: "db", username: null, token: "db", authorName: null, authorEmail: null } },
      branches: { current: "main", branches: ["main"] },
    }[kind];
    return answer ? route.fulfill({ json: answer }) : route.continue();
  });
  await page.goto("/settings/runbook");
  await page.locator(".settings-nav-item").filter({ hasText: w.storage }).click();
  await page.locator(`input[value="${remote}"]`).waitFor();
  await each("git", () => page.screenshot());
  await context.close();
}
await browser.close();
process.exit(); // The servers above would keep it running.
