import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test, expect, login } from "./fixtures.js";

// Programs that are checked through their own API. The first test has the app
// ask a stand-in for Ollama, so like 38 it needs the app on this computer.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});

test("a program is checked with only its address, and a GPU is marked on the map", async ({ page, isMobile }) => {
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    asked.push(req.method + " " + req.url);
    const body = { "/api/version": { version: "0.40.18" }, "/api/ps": { models: [] } }[req.url!];
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const id = "ai-" + Date.now(), path = "/api/nodes/" + id;
  expect((await page.request.post("/api/nodes", { data: { id, name: id, type: "vm",
    meta: { manual: { ip: "192.0.2.30", gpu: "RTX 4090 × 2", vram: "48 GB" }, software: ["ollama", "comfyui"] } } })).ok()).toBe(true);
  const read = async () => (await (await page.request.get(path)).json()).meta;
  try {
    await page.goto("/?node=" + id);
    const card = page.locator(`.react-flow__node[data-id="${id}"] .dorack-node-card`);
    await expect(card.locator(".dorack-node-gpu")).toHaveText("GPU");
    expect(await card.locator(".dorack-node-meta").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (isMobile) await page.locator(".sheet-expand").tap();
    await expect(page.locator(".spec").filter({ hasText: "VRAM" })).toContainText("48 GB");
    // Its mark is black, which would not show on the dark theme.
    await expect(page.locator(".sw-summary-item").filter({ hasText: "Ollama" }).locator("svg path").first()).toHaveAttribute("fill", "currentColor");

    await page.locator("[data-tab=monitor]").click();
    const row = page.locator('[data-check="ollama"]'), panel = page.locator(".check-settings");
    await row.click();
    await panel.getByRole("switch").click();
    const field = panel.getByLabel("주소", { exact: true });
    await expect(field).toHaveValue("http://192.0.2.30:11434");
    await expect(panel.getByRole("combobox", { name: "검사 방식" })).toContainText("Ollama API");
    await expect(panel.getByRole("combobox", { name: "연속 실패 기준" })).toContainText("3회");
    await expect(panel).toContainText("모델을 실행하지 않습니다");
    await field.fill("http://admin:sample@192.0.2.30:11434");
    await expect(panel).toContainText("계정 정보는 넣을 수 없습니다");
    await expect(panel.locator(".nf-btn--primary")).toBeDisabled();
    await field.fill(address + "/");
    await panel.getByRole("button", { name: "연결 테스트" }).click();
    await expect(panel.getByRole("status")).toContainText("버전 0.40.18");
    expect(asked.sort()).toEqual(["GET /api/ps", "GET /api/version"]);
    await panel.locator(".nf-btn--primary").click();
    await expect(panel).toBeHidden();
    expect((await read()).softwareProbes).toEqual({ ollama: { type: "ollama", url: address + "/", failureThreshold: 3 } });
    await expect(row).toContainText("Ollama API");

    // Another program at the address is not taken for this one.
    await page.locator('[data-check="comfyui"]').click();
    await panel.getByRole("switch").click();
    await expect(field).toHaveValue("http://192.0.2.30:8188");
    await field.fill(address);
    await panel.getByRole("button", { name: "연결 테스트" }).click();
    await expect(panel.getByRole("status")).toContainText("HTTP 404");
    // From one page of the program back to its address.
    const method = panel.getByRole("combobox", { name: "검사 방식" });
    await method.click();
    await page.getByRole("option", { name: "HTTP", exact: true }).click();
    await panel.getByLabel("URL", { exact: true }).fill(address + "/system_stats?x=1");
    await method.click();
    await page.getByRole("option", { name: "ComfyUI API" }).click();
    await expect(field).toHaveValue(address);
  } finally {
    await page.request.delete(path);
    server.closeAllConnections();
    server.close();
  }
});

test("loaded models show only while the check works, and a typed version goes first", async ({ page, isMobile }) => {
  const at = new Date().toISOString();
  const probe = { type: "ollama", url: "http://192.0.2.30:11434", failureThreshold: 3 };
  const node = (id: string, status: string, reading: object, manual = {}) => {
    const check = { status, reason: "result", periodMs: 30000, validForMs: 60000 };
    return { id, uid: id, name: id, type: "vm", parentId: null, tags: [], status, monitored: true, createdAt: at, updatedAt: at,
      meta: { manual, software: ["ollama"], softwareProbes: { ollama: probe },
        observed: { software: { ollama: { ...reading, health: { status, source: "ollama", latencyMs: 9, message: status === "ok" ? "version 0.40.18" : "HTTP 502", lastCheckedAt: at } } } } },
      currentHealth: { ...check, primary: "ollama", extraFailures: [], checks: { ollama: check } } };
  };
  const loadedModels = [{ name: "qwen3:8b", size: 5_200_000_000, gpu: 100 }, { name: "a-model-with-a-rather-long-name/for-a-narrow-panel:235b-q4_K_M", size: 142_000_000_000, gpu: 17 }];
  const nodes = [
    node("busy", "ok", { ollamaVersion: "0.40.18", loadedModels }),
    node("idle", "ok", { ollamaVersion: "0.40.18", loadedModels: [] }, { ollamaVersion: "0.40.0" }),
    node("down", "err", { ollamaVersion: "0.40.18", loadedModels }),
  ];
  await page.route("**/api/inventory", route => route.fulfill({ json: {
    nodes, edges: [], collector: { enabled: true, intervalMs: 30000, timeoutMs: 5000, freshnessMultiplier: 2 } } }));
  const item = page.locator(".sw-summary-item");
  const spec = (label: string) => item.locator(".spec").filter({ has: page.locator(".spec-k", { hasText: new RegExp("^" + label + "$") }) });
  const open = async (id: string) => {
    await page.goto("/?node=" + id);
    if (isMobile) await page.locator(".sheet-expand").tap();
    await expect(item).toContainText("Ollama");
  };
  await open("busy");
  await expect(spec("버전")).toContainText("0.40.18");
  await expect(spec("버전").getByRole("img", { name: "자동으로 수집한 값" })).toBeVisible();
  await expect(spec("로드된 모델")).toContainText("qwen3:8b5.2 GB · GPU 100%");
  await expect(spec("로드된 모델")).toContainText("142.0 GB · GPU 17%");
  expect(await item.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await open("idle");
  await expect(spec("로드된 모델")).toContainText("없음");
  await expect(spec("버전")).toContainText("0.40.0");
  await expect(spec("버전")).toContainText("수집값 0.40.18");
  await expect(spec("버전").getByRole("button", { name: "버전 자동으로 복원" })).toBeVisible();
  await open("down");
  await expect(spec("버전")).toContainText("0.40.18");
  await expect(spec("로드된 모델")).toHaveCount(0);
});
