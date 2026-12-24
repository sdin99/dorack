import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";

// MCP servers are registered like programs. The first test has the app ask a
// stand-in for one, so like 38 it needs the app on this computer.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});
const shot = (page: Page, name: string) => process.env.SHOTS
  ? page.screenshot({ path: `${process.env.SHOTS}/45-${name}-${test.info().project.name}.png` }) : undefined;
const spec = (page: Page, label: string) => page.locator(".sw-summary-item .spec")
  .filter({ has: page.locator(".spec-k", { hasText: new RegExp("^" + label + "$") }) });
const fits = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate(el => el.scrollWidth <= el.clientWidth);

test("a server is registered, asked for its tools and shown as an MCP server on the map", async ({ page, isMobile }) => {
  test.setTimeout(100_000);
  const asked: string[] = [];
  const server: Server = createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    const { id, method } = JSON.parse(text || "{}");
    asked.push(req.url + " " + method);
    if (req.url === "/locked") return void res.writeHead(401, { "www-authenticate": "Bearer" }).end();
    if (req.url !== "/mcp") return void res.writeHead(404).end();
    const result = method === "server/discover"
      ? { supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, _meta: { "io.modelcontextprotocol/serverInfo": { name: "docs", version: "2.4.1" } } }
      : { tools: Array.from({ length: 12 }, (_, i) => ({ name: "tool" + i, inputSchema: {} })) };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const id = "mcp-" + Date.now(), path = "/api/nodes/" + id;
  expect((await page.request.post("/api/nodes", { data: { id, name: id, type: "container" } })).ok()).toBe(true);
  const meta = async () => (await (await page.request.get(path)).json()).meta;
  const panel = page.locator(".sw-overlay .ic-panel"), save = panel.locator(".nf-btn--primary");
  const tab = (name: string) => panel.getByRole("tab", { name }).click();
  const open = async () => {
    await page.goto("/?node=" + id);
    if (isMobile) await page.locator(".sheet-expand").tap();
    await page.locator(".sw-open").click();
  };
  const card = page.locator(`.react-flow__node[data-id="${id}"] .dorack-node-card`);
  try {
    await open();
    await expect(card.locator(".dorack-node-icon")).toHaveAttribute("data-icon-kind", "ct");
    await panel.getByRole("searchbox").fill("mcp");
    await panel.locator('[data-software="mcp"]').click();
    await expect(panel.getByLabel("이름", { exact: true })).toHaveValue("MCP 서버");
    await expect(panel).toContainText("이름으로 구분합니다");
    // Nothing has been typed, so closing asks nothing.
    await panel.getByRole("button", { name: "취소" }).click();
    await expect(panel).toHaveCount(0);

    await page.locator(".sw-open").click();
    await panel.locator('[data-software="mcp"]').click();
    await panel.getByLabel("구현").fill(" Python · FastMCP ");
    const repo = panel.getByLabel("소스 저장소");
    await repo.fill("https://me:key@git.example.com/tools/docs-mcp");
    await expect(panel.getByRole("alert")).toContainText("계정 정보를 지워 주세요");
    await expect(save).toBeDisabled();
    await repo.fill("https://git.example.com/tools/docs-mcp");
    await shot(page, "basic");
    await tab("연결");
    await expect(panel.getByRole("combobox", { name: "전송 방식" })).toContainText("Streamable HTTP");
    await expect(panel.getByRole("combobox")).toHaveCount(1);
    await expect(panel).toContainText("도구를 실행하지 않습니다");
    const field = panel.getByLabel("주소", { exact: true }), status = panel.getByRole("status"), run = panel.getByRole("button", { name: "MCP 연결 테스트" });
    await expect(run).toBeDisabled();
    await field.fill(address);
    await run.click();
    await expect(status).toContainText("이 주소에 MCP 서버가 없음");
    await field.fill(address + "/locked");
    await run.click();
    await expect(status).toContainText(/^응답함, 인증 필요 · \d+ ms$/);
    await expect(panel).toContainText("토큰을 저장하지 않으므로");
    await expect(panel.getByLabel("도구 수")).toBeVisible();
    await shot(page, "login");
    await field.fill(address + "/mcp");
    await run.click();
    await expect(status).toContainText(/^정상 · \d+ ms$/);
    await expect(panel.locator(".sw-pg-stats")).toHaveText("도구 12개규격 2026-07-28인증 없음");
    await shot(page, "connected");
    expect(await fits(page, ".sw-content")).toBe(true);
    expect(asked.at(-1)).toBe("/mcp tools/list");
    await tab("모니터링");
    await panel.getByRole("switch").click();
    await save.click();
    await expect(panel).toHaveCount(0);

    const saved = await meta(), [key] = saved.software;
    expect(key).toMatch(/^custom-[a-f0-9]{32}$/);
    expect(saved.softwareSettings[key]).toEqual({ memo: "", edgeIds: [], custom: { name: "MCP 서버", version: "", icon: "plug",
      mcp: { transport: "http", made: "Python · FastMCP", repo: "https://git.example.com/tools/docs-mcp" } } });
    expect(saved.softwareProbes).toEqual({ [key]: { type: "mcp", url: address + "/mcp", failureThreshold: 1 } });
    await expect(card.locator(".dorack-node-icon")).toHaveAttribute("data-icon-kind", "mcp");
    await expect(card.locator(".dorack-node-kind")).toHaveText("CT");
    await expect(card.locator(".dorack-node-software")).toHaveText(/^MCP/);

    const { collector } = await (await page.request.get("/api/inventory")).json();
    if (collector.enabled) {
      await expect.poll(async () => (await meta()).observed?.software?.[key]?.mcp, { timeout: 40_000 })
        .toEqual({ transport: "http", spec: "2026-07-28", version: "2.4.1", tools: 12 });
      await page.reload();
      await expect(card.locator(".dorack-node-software")).toHaveText("MCP · 도구 12");
      if (isMobile) await page.locator(".sheet-expand").tap();
      await expect(page.locator(".sw-summary-item")).toContainText("MCP · 도구 12개");
      await expect(spec(page, "전송 방식")).toContainText("Streamable HTTP");
      await expect(spec(page, "버전")).toContainText("2.4.1");
      await expect(spec(page, "버전").getByRole("img", { name: "자동으로 수집한 값" })).toBeVisible();
      await shot(page, "overview");
      // The version it reported can be replaced by hand.
      await page.locator(".sw-open").click();
      await panel.getByRole("button", { name: "버전 직접 수정" }).click();
      await expect(panel.getByLabel("버전", { exact: true })).toBeFocused();
      await expect(panel.getByLabel("버전", { exact: true })).toHaveValue("2.4.1");
      await panel.getByLabel("버전", { exact: true }).fill("");
      await expect(panel.getByLabel("버전", { exact: true })).toBeFocused();
      await panel.getByLabel("버전", { exact: true }).fill("2.5");
    } else await page.locator(".sw-open").click();
    // Another one gets a name of its own. Then the node is more than an MCP server.
    await panel.locator('[data-software="mcp"]').click();
    if (await page.locator(".ic-confirm").isVisible()) await page.locator(".ic-confirm .nf-btn--danger").click();
    await expect(panel.getByLabel("이름", { exact: true })).toHaveValue("MCP 서버 2");
    await tab("연결");
    await panel.getByRole("combobox", { name: "전송 방식" }).click();
    await page.getByRole("option", { name: "stdio" }).click();
    await expect(panel).toContainText("상태를 검사하지 않고 정보만 기록합니다");
    await expect(panel.getByLabel("주소", { exact: true })).toHaveCount(0);
    await panel.getByLabel("실행하는 AI 프로그램").fill("Claude Desktop");
    await panel.getByLabel("도구 수").fill("8개");
    await shot(page, "stdio");
    await tab("모니터링");
    await expect(panel.getByRole("switch")).toHaveCount(0);
    await save.click();
    await expect(panel).toHaveCount(0);
    const [, second] = (await meta()).software;
    expect((await meta()).softwareSettings[second]).toEqual({ memo: "", edgeIds: [], custom: { name: "MCP 서버 2", version: "", icon: "plug",
      mcp: { transport: "stdio", client: "Claude Desktop", tools: 8 } } });
    await expect(card.locator(".dorack-node-icon")).toHaveAttribute("data-icon-kind", "ct");
    await expect(page.locator(".sw-summary-item").filter({ hasText: "MCP 서버 2" })).toContainText("stdio · 도구 8개");
    // Nothing can be checked there, and the API agrees.
    await page.locator("[data-tab=monitor]").click();
    await page.locator(`[data-check="${second}"]`).click();
    await expect(page.locator(".check-settings")).toContainText("네트워크 주소가 없어");
    await expect(page.locator(".check-settings").getByRole("switch")).toHaveCount(0);
    expect((await page.request.patch(path, { data: { meta: { softwareProbes: { [second]: { type: "mcp", url: address + "/mcp" } } } } })).status()).toBe(400);
  } finally {
    await page.request.delete(path);
    server.closeAllConnections();
    server.close();
  }
});

test("an MCP server is added as a node of what runs it", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const u = "-" + Date.now().toString(36), host = "app" + u, made = [host];
  expect((await page.request.post("/api/nodes", { data: { id: host, name: host, type: "host" } })).ok()).toBe(true);
  const form = page.locator("#create-node");
  const start = async (at = host) => {
    await page.goto("/?node=" + at);
    await expect(page.locator(".sheet-head-name")).toBeVisible();
    if (isMobile) await page.locator(".topbar").getByRole("button", { name: "메뉴" }).tap();
    await page.locator(".drawer-head").getByRole("button", { name: "노드 추가" }).click();
    const type = page.getByTestId("create-type").getByLabel("MCP 서버");
    if (at !== host) await page.getByRole("button", { name: "다른 유형" }).click();
    await type.check();
  };
  try {
    await start();
    const runtime = page.getByTestId("create-runtime"), address = page.getByTestId("create-address"), submit = page.getByTestId("create-submit");
    await expect(runtime.locator("label")).toHaveText(["컨테이너", "서버에서 직접 실행"]);
    await expect(runtime.getByLabel("컨테이너")).toBeChecked();
    const note = page.getByTestId("create-note");
    await expect(note).toContainText("컨테이너 노드를 만들고, 그 노드에 MCP 서버를 소프트웨어로 등록합니다.");
    await expect(form).toContainText("추가한 뒤 전송 방식과 상태 검사를 설정할 수 있습니다.");
    await expect(page.getByTestId("create-ip")).toHaveCount(0);
    await page.getByTestId("create-name").fill("docs" + u);
    await address.fill("https://docs-mcp.example.com/mcp?key=1");
    await expect(form.getByRole("alert")).toContainText("계정 정보는 넣을 수 없습니다");
    await expect(submit).toBeDisabled();
    await address.fill("https://docs-mcp.example.com/mcp");
    await shot(page, "add");
    expect(await fits(page, "#create-node")).toBe(true);
    await submit.click();
    await expect(form).toHaveCount(0);
    made.unshift("docs" + u);
    const docs = await (await page.request.get("/api/nodes/docs" + u)).json(), [key] = docs.meta.software;
    expect(docs).toMatchObject({ type: "container", parentId: host });
    expect(docs.meta.softwareSettings[key]).toEqual({ custom: { name: "MCP 서버", version: "", icon: "plug", mcp: { transport: "http" } },
      endpoint: { type: "mcp", url: "https://docs-mcp.example.com/mcp" } });
    expect(docs.meta.softwareProbes).toBeUndefined();
    const card = page.locator(`.react-flow__node[data-id="docs${u}"] .dorack-node-card`);
    await expect(card.locator(".dorack-node-icon")).toHaveAttribute("data-icon-kind", "mcp");
    await expect(card.locator(".dorack-node-software")).toHaveText("MCP");

    await start();
    await runtime.getByLabel("서버에서 직접 실행").check();
    await expect(note).toContainText("호스팅 앱 노드를 만들고");
    await page.getByTestId("create-name").fill("notify" + u);
    await submit.click();
    await expect(form).toHaveCount(0);
    made.unshift("notify" + u);
    const notify = await (await page.request.get("/api/nodes/notify" + u)).json();
    expect(notify).toMatchObject({ type: "hosted_app", parentId: host });
    expect(notify.meta.softwareSettings[notify.meta.software[0]].endpoint).toBeUndefined();
    await expect(page.locator(`.react-flow__node[data-id="notify${u}"] .dorack-node-kind`)).toHaveText("APP");

    // Below a cluster there is one answer, so nothing is asked.
    const cluster = "k8s" + u;
    expect((await page.request.post("/api/nodes", { data: { id: cluster, name: cluster, type: "k8s_cluster" } })).ok()).toBe(true);
    made.push(cluster);
    await start(cluster);
    await expect(runtime).toHaveCount(0);
    await expect(note).toContainText("서비스 노드를 만들고");
    await page.getByTestId("create-name").fill("search" + u);
    await submit.click();
    await expect(form).toHaveCount(0);
    made.unshift("search" + u);
    expect(await (await page.request.get("/api/nodes/search" + u)).json()).toMatchObject({ type: "k8s_service", parentId: cluster });
  } finally {
    for (const id of made) await page.request.delete("/api/nodes/" + id);
  }
});

test("a server somebody else runs, one behind a login and one that is down", async ({ page, isMobile }) => {
  const at = new Date().toISOString(), id = "custom-" + "a".repeat(32);
  const ok = { status: "ok", reason: "result", periodMs: 30000, validForMs: 60000 };
  const node = (name: string, type: string, meta: object, status = "ok") => ({ id: name, uid: name, name, type, parentId: null, tags: [], status,
    monitored: true, createdAt: at, updatedAt: at, meta, currentHealth: { ...ok, status, primary: "infra", extraFailures: [],
      checks: { infra: ok, ...("software" in meta && { [id]: { ...ok, status } }) } } });
  const health = (message: string, status = "ok") => ({ status, source: "mcp", latencyMs: 38, message, lastCheckedAt: at });
  const own = (mcp: object, reading: object) => ({ software: [id], softwareSettings: { [id]: { custom: { name: "MCP 서버", version: "", icon: "plug", mcp } } },
    softwareProbes: { [id]: { type: "mcp", url: "https://mcp.example.com/mcp" } }, observed: { software: { [id]: reading } } });
  const nodes = [
    node("github", "external_service", { probe: { type: "mcp", url: "https://mcp.example.com/mcp" },
      observed: { mcp: { transport: "http", spec: "2026-07-28", tools: 26 }, health: health("connected") } }),
    node("locked", "hosted_app", own({ transport: "http", tools: 4 }, { mcp: { auth: true }, health: health("login required") })),
    node("down", "container", own({ transport: "http" }, { mcp: { transport: "sse", spec: "2024-11-05", tools: 3 }, health: health("HTTP 503", "err") }), "err"),
    node("shared", "host", { software: [id, "nginx"], softwareSettings: own({ transport: "stdio" }, {}).softwareSettings }),
  ];
  await page.route("**/api/inventory", route => route.fulfill({ json: {
    nodes, edges: [], collector: { enabled: true, intervalMs: 30000, timeoutMs: 5000, freshnessMultiplier: 2 } } }));
  const card = (name: string) => page.locator(`.react-flow__node[data-id="${name}"] .dorack-node-card`);
  const show = async (name: string) => {
    await page.goto("/?node=" + name);
    if (isMobile) await page.locator(".sheet-expand").tap();
  };
  await show("github");
  await expect(card("github").locator(".dorack-node-kind")).toHaveText("EXT");
  await expect(card("github").locator(".dorack-node-software")).toHaveText("MCP · 도구 26");
  await expect(card("locked").locator(".dorack-node-software")).toHaveText("MCP · 도구 4");
  for (const name of ["github", "locked", "down"]) await expect(card(name).locator(".dorack-node-icon")).toHaveAttribute("data-icon-kind", "mcp");
  await expect(card("shared").locator(".dorack-node-icon")).toHaveAttribute("data-icon-kind", "host");
  // On the card the icon has the colour of what runs the server.
  const colour = (name: string) => card(name).locator(".dorack-node-icon path").nth(1).evaluate(el => getComputedStyle(el).fill);
  expect(await colour("down")).not.toBe(await colour("locked"));
  if (!isMobile) await shot(page, "map");
  await expect(page.locator(".node-monitor-summary")).toContainText("MCP · 도구 26개");
  // The check of an external service can be this one, and no other type offers it.
  await page.locator("[data-tab=monitor]").click();
  await page.locator('[data-check="infra"]').click();
  const panel = page.locator(".check-settings");
  await expect(panel.getByRole("combobox", { name: "검사 방식" })).toContainText("MCP");
  await expect(panel).toContainText("도구를 실행하지 않습니다");
  await panel.getByLabel("주소", { exact: true }).fill("https://mcp.example.com/mcp?key=1");
  await expect(panel).toContainText("계정 정보는 넣을 수 없습니다");
  await show("locked");
  await expect(page.locator(".sw-summary-item")).toContainText("MCP · 도구 4개");
  await expect(spec(page, "주소")).toContainText("https://mcp.example.com/mcp");
  await show("down");
  await expect(page.locator(".sw-summary-item")).toContainText("MCP · HTTP 503");
  await expect(spec(page, "전송 방식")).toContainText("SSE");
  await expect(spec(page, "규격")).toContainText("2024-11-05");
});
