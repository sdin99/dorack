// Takes the pictures of the documentation, in both languages and themes.
// docs-shots.yaml starts a new, empty installation with an example network and
// runs this script there. It writes to site/src/assets/shots.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";

const out = process.env.OUT ?? new URL("../site/src/assets/shots/", import.meta.url).pathname;
const words = {
  ko: { locale: "ko-KR", first: "첫 노드 만들기", host: "물리 호스트", agent: "추가 후 에이전트 연결", method: "검사 방식", enable: "상태 검사 사용", test: "연결 테스트", ok: "정상", save: "모니터링 저장", newRunbook: "새 런북", template: "운영 절차", create: "만들고 편집",
    edit: "편집", storage: "런북 저장소", usage: "사용량 기록", runbook: { title: "데이터베이스 복원", summary: "백업에서 app 데이터베이스를 복원하는 절차", markdown: `## 사전 조건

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
    edit: "Edit", storage: "Runbook storage", usage: "Usage history", runbook: { title: "Restore the database", summary: "How to restore the app database from a backup", markdown: `## Before you start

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

  // The approval page, as an AI app opens it. External access is off here.
  const deadline = new Date(Date.now() + 8 * 60_000).toISOString();
  await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: "https://mcp.example.com/mcp", missing: [], generation: 1, locked: false, rows: [] } }));
  await page.route("**/api/ai/request", route => route.fulfill({ json: { books: false, app: "Local MCP", callback: "http://127.0.0.1:45678/callback", deadline } }));
  await page.setViewportSize({ width: 1280, height: 800 }); // the nodes and the summary side by side
  await page.goto("/settings/mcp#request=" + "A".repeat(43));
  for (const id of ["nas", "db-01"]) await page.locator(".sk-option").filter({ hasText: id }).locator("input").check();
  await page.locator(".settings-content").evaluate(element => element.scrollTo(0, 0));
  await page.mouse.move(0, 0);
  await each("ai", () => page.screenshot());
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
