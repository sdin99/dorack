import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Agent, setup } from "./agent.js";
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

test("GPUs that an agent reads fill the overview, until somebody types something else", async ({ page, request, isMobile }) => {
  const target = await setup(page.request);
  const { collector } = await (await page.request.get("/api/inventory")).json();
  const card = { name: "NVIDIA GeForce RTX 4090", percent: 97, memoryUsed: 23 * 2 ** 30, memoryTotal: 24 * 2 ** 30, celsius: 61.7, watts: 402.4 };
  const base = { cpuPercent: 12, memoryUsed: 2 ** 30, memoryTotal: 2 ** 32, uptimeSeconds: 90_061 };
  const spec = (label: string) => page.locator(".spec").filter({ has: page.locator(".spec-k", { hasText: new RegExp("^" + label + "$") }) });
  const gauge = (label: string) => page.locator(".nd-gauge").filter({ has: page.locator(".nd-gauge-label", { hasText: new RegExp("^" + label + "$") }) });
  const mark = page.locator(`.react-flow__node[data-id="${target.id}"] .dorack-node-gpu`);
  try {
    const agent = new Agent(request);
    expect(await agent.enroll(await target.code())).toMatchObject({ status: 200 });
    // The first report comes before the GPU has answered.
    expect(await agent.report({ metrics: base })).toBe(200);
    if (collector.enabled) await expect.poll(async () => (await target.node()).meta.observed?.health?.status, { timeout: 15_000 }).toBe("ok");
    expect(await agent.report({ metrics: { ...base, gpus: [card, { ...card, percent: 0, memoryUsed: 0 }] } })).toBe(200);
    await page.goto("/?node=" + target.id);
    if (isMobile) await page.locator(".sheet-expand").tap();
    await expect(spec("GPU")).toContainText("NVIDIA GeForce RTX 4090 × 2");
    await expect(spec("GPU").getByRole("img", { name: "자동으로 수집한 값" })).toBeVisible();
    await expect(spec("VRAM")).toContainText("48 GB");
    await expect(gauge("gpu 1")).toContainText("97%NVIDIA GeForce RTX 4090 · 62 °C · 402 W");
    await expect(gauge("vram 1")).toContainText("23 / 24 GB");
    await expect(gauge("gpu 2")).toContainText("0%");
    // Busy and full is what a GPU is for. It is no warning.
    await expect(page.locator(".nd-gauge--err, .nd-gauge--warn")).toHaveCount(0);
    expect(await page.locator(".nd-gauges").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (collector.enabled) await expect(mark).toHaveText("GPU", { timeout: 15_000 });

    await page.request.patch("/api/nodes/" + target.id, { data: { meta: { manual: { gpu: "RTX 4090 FE" } } } });
    await expect(spec("GPU")).toContainText("RTX 4090 FE", { timeout: 40_000 });
    await spec("GPU").getByRole("button", { name: "GPU 자동으로 복원" }).click();
    await expect(spec("GPU")).toContainText("× 2");
    // One without a sensor, whose memory is that of the computer.
    expect(await agent.report({ metrics: { ...base, gpus: [{ name: "NVIDIA GB10", percent: 41 }] } })).toBe(200);
    await expect(gauge("gpu")).toContainText("41%", { timeout: 10_000 });
    await expect(gauge("vram")).toHaveCount(0);
  } finally {
    await target.remove();
  }
});

test("only a card is marked on the map, and a host without a GPU does not wait for one", async ({ page, isMobile }) => {
  const at = new Date().toISOString(), check = { status: "ok", reason: "result", periodMs: 30000, validForMs: 60000 };
  const node = (id: string, observed: object, manual = {}) => ({ id, uid: id, name: id, type: "host", parentId: null, tags: [], status: "ok",
    monitored: true, createdAt: at, updatedAt: at, meta: { manual, probe: { type: "system", transport: "agent" },
      observed: { ...observed, health: { status: "ok", source: "agent", message: "agent connected", lastCheckedAt: at } } },
    currentHealth: { ...check, primary: "infra", extraFailures: [], checks: { infra: check } } });
  const nodes = [
    node("card", { gpu: "NVIDIA GB10", gpus: [{ name: "NVIDIA GB10", pct: 3 }] }),
    node("chip", { gpu: "AMD Radeon 780M", gpus: [{ name: "AMD Radeon 780M", integrated: true, pct: 3 }] }),
    node("typed", {}, { gpu: "Arc A770" }),
    node("none", { hostname: "none" }),
  ];
  await page.route("**/api/inventory", route => route.fulfill({ json: {
    nodes, edges: [], collector: { enabled: true, intervalMs: 30000, timeoutMs: 5000, freshnessMultiplier: 2 } } }));
  const card = (id: string) => page.locator(`.react-flow__node[data-id="${id}"] .dorack-node-card`);
  await page.goto("/?node=none");
  for (const [id, marks] of [["card", 1], ["chip", 0], ["typed", 1], ["none", 0]] as const) {
    await expect(card(id)).toBeAttached();
    await expect(card(id).locator(".dorack-node-gpu"), id).toHaveCount(marks);
  }
  if (isMobile) await page.locator(".sheet-expand").tap();
  await page.locator(".nd-spec-toggle").click();
  const spec = (label: string) => page.locator(".spec").filter({ has: page.locator(".spec-k", { hasText: new RegExp("^" + label + "$") }) });
  await expect(spec("IP").getByRole("img")).toHaveCount(1);
  await expect(spec("GPU")).toBeVisible();
  await expect(spec("GPU").getByRole("img")).toHaveCount(0);
});
