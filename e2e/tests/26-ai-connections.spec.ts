import { test, expect, login } from "./fixtures.js";

test("AI setup keeps credentials out of the prompt and shares only the explicit subtree snapshot", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("sorack-lang", "ko");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => { document.body.dataset.copied = value; } },
    });
  });
  await login(page);
  const nodes = ["group", "worker-a", "worker-b", "other"].map((id, index) => ({
    id, name: id, uid: "00000000-0000-4000-8000-" + String(index + 1).padStart(12, "0"),
    parentId: index === 1 || index === 2 ? "group" : null,
    type: index ? "vm" : "host", status: "ok", monitored: false, tags: [], meta: {},
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  }));
  await page.route("**/api/inventory", route => route.fulfill({ json: { nodes, edges: [] } }));
  let shared: string[] = [];
  await page.route("**/api/ai/preview", route => {
    shared = route.request().postDataJSON().uids;
    return route.fulfill({ json: { labels: nodes.filter(n => shared.includes(n.uid)), overlap: false,
      summary: { ok: 0, warn: 0, err: 0, unknown: 0, unmonitored: shared.length, maintenance: 0 } } });
  });
  await page.goto("/settings/mcp");
  const get = (id: string) => page.getByTestId("ai-" + id);
  await get("codex").click();
  await page.getByText("설정 프롬프트 복사", { exact: true }).click();
  const prompt = await page.locator("body").getAttribute("data-copied");
  expect(prompt).toContain("Codex CLI");
  expect(prompt).not.toMatch(/https?:|dorack_ai_|worker-a|Bearer/);
  await page.goto("/settings/mcp");
  await get("scope").click();
  await expect(get("preview")).toBeDisabled();
  await get("branch").click();
  await page.getByRole("option").filter({ hasText: "group" }).click();
  await get("bulk").click();
  await expect(page.locator(".sk-option input:checked")).toHaveCount(3);
  await get("search").fill("worker");
  await page.getByText("결과 선택 해제").click();
  await get("search").fill("");
  await expect(page.locator(".sk-option input:checked")).toHaveCount(1);
  await get("type").click();
  await page.getByRole("option", { name: "vm" }).click();
  await get("bulk").click();
  await get("preview").click();
  await expect(get("output")).toBeVisible();
  expect(shared.sort()).toEqual(nodes.slice(0, 3).map(n => n.uid));
  await expect(page.locator('.ai-settings input[type="password"]')).toHaveCount(0);
  await expect(get("output")).not.toContainText("worker");
  const adapter = await page.request.get("/dorack-pc.mjs");
  expect(adapter.ok()).toBe(true);
  expect(await adapter.text()).toMatch(/^#!\/usr\/bin\/env node/);
});

test("app request needs fresh consent and returns only to the reviewed callback", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
  await login(page);
  const ticket = "t".repeat(43);
  const callback = "http://127.0.0.1:45678/callback";
  const node = { id: "one", name: "one", type: "vm", uid: "00000000-0000-4000-8000-000000000001",
    parentId: null, status: "ok", monitored: false, tags: [], meta: {} };
  await page.route("**/api/inventory", route => route.fulfill({ json: { nodes: [node], edges: [] } }));
  await page.route("**/api/ai", route => route.fulfill({ json: {
    endpoint: "https://mcp.example.com/mcp", rows: [], locked: false, generation: 0,
  } }));
  await page.route("**/api/ai/request", route => route.fulfill({ json: {
    app: "Local MCP", callback, deadline: new Date(Date.now() + 60000).toISOString(),
  } }));
  await page.route("**/api/ai/preview", route => route.fulfill({ json: {
    labels: [node], overlap: true, proof: "reviewed",
    summary: { ok: 0, warn: 0, err: 0, unknown: 0, unmonitored: 1, maintenance: 0 },
  } }));
  let approvals = 0;
  await page.route("**/api/ai/approve", route => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ ticket, proof: "reviewed", single: true, overlap: true, confirm: true });
    approvals++;
    return route.fulfill({ json: { url: callback + "?code=test" } });
  });
  await page.route(callback + "**", route => route.fulfill({ body: "Complete" }));
  await page.goto("/settings/mcp#request=" + ticket);
  await expect(page.getByText(callback, { exact: true })).toBeVisible();
  await page.getByTestId("ai-bulk").click();
  await page.getByTestId("ai-preview").click();
  const approve = page.getByRole("button", { name: "다시 인증하고 허용" });
  await page.locator('.ai-settings input[type="password"]').fill("example");
  const checks = page.locator(".ai-settings .sk-consent input");
  await expect(checks).toHaveCount(3);
  for (let i = 0; i < 3; i++) {
    await expect(approve).toBeDisabled();
    await checks.nth(i).check();
  }
  await approve.click();
  await expect(page).toHaveURL(callback + "?code=test");
  expect(approvals).toBe(1);
});
