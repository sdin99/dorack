import { test, expect, login, ADMIN_PASS } from "./fixtures.js";
import { openLonger, misfits } from "./longer.js";

// The rules of the address are tried by scripts/test-ai-tokens.mjs. This is the way through the pages,
// with a real token and a real request.
test("connect an app with an address and a token, see it arrive, and end it", async ({ page, request, baseURL }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem("dorack-lang", "ko");
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value: string) => { document.body.dataset.copied = value; } } });
  });
  await login(page);
  const mark = "token-" + info.project.name + "-" + Date.now(), get = (id: string) => page.getByTestId("ai-" + id), copied = () => page.locator("body").getAttribute("data-copied");
  expect((await page.request.post("/api/nodes", { data: { id: mark, name: mark, type: "vm" } })).status()).toBe(201);
  const ask = (token: string, method = "tools/list", params = {}) => request.post(baseURL + "/mcp", { headers: { authorization: "Bearer " + token, cookie: "" }, data: { jsonrpc: "2.0", id: 1, method, params } });
  try {
    await page.goto("/settings/mcp");
    if (await get("add").isVisible().catch(() => false)) await get("add").click();
    await get("cursor").click();
    await expect(get("name")).toHaveValue("Cursor");
    await expect(get("token-make")).toBeDisabled();
    await get("name").fill(mark);
    await get("search").fill(mark);
    await get("bulk").click();
    await expect(get("token-form")).toContainText("1개 선택");
    await get("pick").click();
    await expect(get("search")).toHaveCount(0);
    await get("token-form").getByRole("button", { name: "90일" }).click();
    await get("password").fill("wrong-password");
    await get("token-make").click();
    await expect(get("token-form").getByRole("alert")).toContainText("비밀번호가 맞지 않습니다");
    await expect(get("password")).toHaveValue("");
    await get("password").fill(ADMIN_PASS);
    await get("token-make").click();

    // Nothing of this node is monitored, which is said before anybody wonders.
    await expect(get("token-made")).toContainText("상태별 개수만 조회할 수 있습니다");
    await expect(get("wait")).toBeVisible();
    await get("copy-settings").click();
    const { url, headers } = JSON.parse((await copied())!).mcpServers.dorack, token = headers.Authorization.slice(7);
    expect(url).toBe(new URL("/mcp", page.url()).href);
    expect((await (await ask(token)).json()).result.tools.map((tool: { name: string }) => tool.name)).toEqual(["get_status_summary"]);
    await expect(get("connected")).toContainText("연결됨");
    expect((await ask(token, "tools/call", { name: "get_status_summary", arguments: {} })).status()).toBe(200);
    await get("token-done").click();

    const row = get("row").filter({ hasText: mark });
    await expect(row).toContainText("Cursor · 토큰");
    await expect(row).toContainText("노드 1개");
    await expect(page.getByTestId("ai-connect")).not.toContainText(token);
    await row.getByRole("button").click();
    await get("renew").click();
    await get("password").fill(ADMIN_PASS);
    await get("confirm").click();
    await expect(get("token-made")).toContainText("이전 토큰은 더 이상 사용할 수 없습니다");
    await get("copy-settings").click();
    const next = JSON.parse((await copied())!).mcpServers.dorack.headers.Authorization.slice(7);
    expect(next).not.toBe(token);
    expect([(await ask(token)).status(), (await ask(next)).status()]).toEqual([401, 200]);
    await get("token-done").click();

    await row.getByRole("button").click();
    await get("pause").click();
    await expect(get("manage")).toContainText("중단됨");
    expect((await ask(next)).status()).toBe(401);
    await get("resume").click();
    await get("password").fill(ADMIN_PASS);
    await get("confirm").click();
    await expect(get("pause")).toBeVisible();
    expect((await ask(next)).status()).toBe(200);
    await get("revoke").click();
    await get("confirm").click();
    await expect(get("manage")).toHaveCount(0);
    await expect(row).toBeHidden();
    expect([401, 404]).toContain((await ask(next)).status());
    await get("over").locator("summary").click();
    await expect(row).toContainText("철회됨");
  } finally { await page.request.delete("/api/nodes/" + mark); }
});

const rows = (now = Date.now()) => {
  const link = { books: true, mine: true, maker: "admin", uids: ["a", "b"], name: null, client: null, seen: null, seenFrom: null, last: null, booksOn: false, monitoringOn: false, nodesOn: false, usage: null, events: null, bookMode: null, nodeMode: null, proposals: 0, nodeProposals: 0,
    pending: false, deadline: new Date(now).toISOString(), paused: false, suspended: false, revoked: false, expires: new Date(now + 20 * 86_400_000).toISOString() };
  return [{ ...link, id: "token-soon", app: "Night checks", name: "Night checks", client: "n8n", expires: new Date(now + 2 * 86_400_000).toISOString(), last: new Date(now - 720_000).toISOString(), seenFrom: "192.0.2.24", booksOn: true, monitoringOn: true, nodesOn: true, usage: true, events: true, bookMode: "propose", nodeMode: "direct", proposals: 2 },
    { ...link, id: "token-over", app: "Old laptop", name: "Old laptop", client: "vscode", expires: new Date(now - 86_400_000).toISOString() }, { ...link, id: "login", app: "Claude" }, { ...link, id: "login-over", app: "Local MCP", revoked: true }];
};

test("the list says what ends, what waits and what is over", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
  await login(page);
  await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: null, missing: ["receiver"], tokens: true, locked: false, generation: 0, rows: rows() } }));
  await page.goto("/settings/mcp");
  const get = (id: string) => page.getByTestId("ai-" + id), row = (name: string) => get("row").filter({ hasText: name });
  await expect(row("Night checks")).toContainText("expires in 2 days");
  await expect(row("Night checks")).toContainText("last read 12 minutes ago");
  await expect(row("Night checks")).toContainText("2 awaiting approval");
  // One with a token can be renewed, so it stays. One with a sign-in is over.
  await expect(row("Old laptop")).toContainText("Expired");
  await expect(row("App on this PC")).toBeHidden();
  await row("Night checks").getByRole("button").click();
  await expect(get("manage")).toContainText("192.0.2.24");
  await expect(get("manage")).toContainText("Changes nodes directly.");
  await page.keyboard.press("Escape");
  await get("stop").click();
  await expect(get("stop-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(get("stop-dialog")).toHaveCount(0);
  await expect(page.locator(".settings-view")).toBeVisible();
});

test("without HTTPS the page says so instead of making a token", async ({ page }) => {
  await login(page);
  await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: null, missing: ["receiver"], tokens: false, locked: false, generation: 0, rows: [] } }));
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-cursor").click();
  await expect(page.getByTestId("ai-https")).toContainText("DORACK_COOKIE_SECURE=true");
  await expect(page.getByTestId("ai-token-form")).toHaveCount(0);
});

test("the pages for tokens have room for longer words", async ({ page }) => {
  let locked = false, all = rows();
  await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: "https://mcp.example.com/mcp", missing: [], tokens: true, locked, generation: 0, rows: all } }));
  await page.route("**/api/ai/token", route => route.fulfill({ json: { id: "token-soon", token: "dorack_token_" + "x".repeat(43), watched: 1 } }));
  await openLonger(page);
  const mark = "longer-" + Date.now();
  expect((await page.request.post("/api/nodes", { data: { id: mark, name: mark, type: "vm" } })).status()).toBe(201);
  try {
    await page.goto("/settings/mcp");
    const get = (id: string) => page.getByTestId("ai-" + id), fits = async (what: string) => expect(await misfits(page), what).toEqual([]);
    await get("over").locator("summary").click();
    await fits("list");
    await get("row").first().getByRole("button").click();
    await fits("manage");
    await get("renew").click();
    await fits("renew");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await get("add").click();
    await fits("apps");
    for (const app of ["vscode", "n8n"]) {
      await get(app).click();
      await get("bulk").click();
      await fits(app);
      await get("password").fill("test-only");
      await get("token-make").click();
      await expect(get("token-made")).toBeVisible();
      await fits(app + " made");
      await get("token-done").click();
      await get("add").click();
    }
    locked = true; all = [];
    await page.goto("/settings/mcp");
    await expect(get("locked")).toBeVisible();
    await fits("locked");
  } finally { await page.request.delete("/api/nodes/" + mark); }
});
