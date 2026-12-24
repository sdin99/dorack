import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
});

test("hosted app registration is manual and duplicate probes are blocked from either direction", async ({ page }, info) => {
  await login(page);
  const id = "dash-" + Date.now();
  const path = "/api/nodes/" + id;
  const probe = { type: "http", url: "https://dash.example.com/" };
  const get = async () => (await (await page.request.get(path)).json()).meta;
  const patch = (meta: object) => page.request.patch(path, { data: { meta } });
  expect((await page.request.post("/api/nodes", { data: { id, name: id, type: "hosted_app", meta: { probe } } })).ok()).toBeTruthy();
  try {
    await page.goto("/?node=" + id);
    if (info.project.name === "mobile") await page.locator(".sheet-expand").click();
    await page.locator(".sw-open").click();
    const panel = page.locator(".sw-overlay .ic-panel");
    const save = panel.locator(".nf-btn--primary");
    await expect(panel.locator("[data-software]")).toHaveCount(23);
    await expect(panel.locator('[data-software="docker"]')).toHaveCount(0);
    await panel.locator('[data-software="grafana"]').click();
    await panel.getByLabel("버전", { exact: true }).fill("11.4.0");
    await save.click();
    await expect(panel).toHaveCount(0);
    expect(await get()).toMatchObject({ software: ["grafana"], manual: { grafanaVersion: "11.4.0" } });
    expect((await get()).softwareProbes).toBeUndefined();
    await page.locator(".sw-summary-item [data-check]").click();
    await panel.locator("#sw-tab-connection").click();
    await panel.getByLabel("URL", { exact: true }).fill("https://dash.example.com");
    await panel.locator("#sw-tab-monitor").click();
    await panel.getByRole("switch").click();
    await expect(panel.getByRole("alert")).toContainText("기본 검사");
    await panel.locator("#sw-tab-connection").click();
    await expect(save).toBeDisabled();
    const url = probe.url + "api/health";
    await panel.getByLabel("URL", { exact: true }).fill(url);
    await save.click();
    await expect(panel).toHaveCount(0);
    expect(await get()).toMatchObject({ probe, softwareProbes: { grafana: { type: "http", url } } });
    expect((await patch({ probe: { ...probe, url } })).status()).toBe(400);
    expect((await patch({ softwareProbes: { grafana: probe } })).status()).toBe(400);
    expect((await patch({ software: ["docker"] })).status()).toBe(400);
    expect((await patch({ softwareProbes: { grafana: { type: "system" } } })).status()).toBe(400);
    expect((await get()).probe).toEqual(probe);
  } finally {
    await page.request.delete(path);
    const archived = await (await page.request.get("/api/nodes/archive/list")).json();
    const row = archived.find((n: { id: string }) => n.id === id);
    if (row) await page.request.post("/api/nodes/archive/purge", { data: row });
  }
});

test("namespace counts one affected service, opens it and keeps the service check distinct", async ({ page }, info) => {
  const ok = { status: "ok", reason: "result", periodMs: 30000, validForMs: 60000 };
  const err = { ...ok, status: "err" };
  const base = { status: "ok", monitored: true, tags: [], meta: { probe: { type: "k8s" } },
    currentHealth: { ...ok, primary: "infra", checks: { infra: ok }, extraFailures: [] as string[] } };
  const app = (name: string) => ({ type: "http", url: "https://dash.example.com/" + name + "?hidden=1" });
  const reading = (status: string, message: string) => ({ status, message, source: "http", lastCheckedAt: new Date().toISOString() });
  const nodes = [
    { ...base, id: "production", name: "production", type: "ns", parentId: null },
    { ...base, id: "gateway", name: "gateway", type: "k8s_service", parentId: "production" },
    { ...base, id: "metrics", name: "metrics", type: "svc", parentId: "production",
      meta: { ...base.meta, software: ["nginx", "grafana", "prometheus"],
        softwareProbes: { nginx: app(""), grafana: app("api/health"), prometheus: app("ready") },
        observed: { health: { ...reading("ok", "3 ready"), source: "k8s" }, software: {
          nginx: { health: reading("ok", "HTTP 200") }, grafana: { health: reading("err", "HTTP 503") },
          prometheus: { health: reading("err", "HTTP 500") },
        } } },
      currentHealth: { ...base.currentHealth, checks: { infra: ok, nginx: ok, grafana: err, prometheus: err },
        extraFailures: ["grafana", "prometheus"] } },
  ];
  await page.route("**/api/inventory", r => r.fulfill({ json: { nodes, edges: [] } }));
  await login(page);
  await page.goto("/?node=production");
  if (info.project.name === "mobile") await page.locator(".sheet-expand").click();
  await expect(page.locator(".sw-open")).toHaveCount(0);
  await expect(page.locator(".svc-row")).toHaveCount(2);
  await page.getByRole("button", { name: "장애만 보기 (1)" }).click();
  await expect(page.locator(".svc-row")).toHaveCount(1);
  await expect(page.locator(".svc-row")).toContainText("SW 장애 2건");
  await page.locator(".svc-row").click();
  if (await page.locator(".sheet-expand").isVisible()) await page.locator(".sheet-expand").click();
  await expect(page.locator(".node-monitor-summary")).toContainText("3 ready");
  await expect(page.locator(".sw-summary-item").first()).toContainText("HTTP /api/health · HTTP 503");
  await expect(page.locator(".sw-summary-item").last()).toContainText("HTTP 200");
  await expect(page.locator(".node-monitor-row").filter({ hasText: "hidden" })).toHaveCount(0);
  await page.locator(".sw-open").click();
  await expect(page.locator('[data-software="redis"]')).toHaveCount(1);
});

test("undo on a Service restores client bindings while leaving the removed check off", async ({ page }, info) => {
  await login(page);
  const id = "metrics-" + Date.now(), client = id + "-gateway";
  const post = async (path: string, data: object) => {
    const result = await page.request.post("/api/" + path, { data });
    expect(result.ok(), path).toBeTruthy();
    return result.json();
  };
  const endpoint = { type: "http", url: "https://dash.example.com/api/health" };
  const probe = { type: "k8s", namespace: "production", service: id };
  await post("nodes", { id: client, name: client, type: "vm" });
  await post("nodes", { id, name: id, type: "k8s_service", meta: {
    probe, software: ["grafana", "redis"], softwareProbes: { grafana: endpoint },
  } });
  const edge = await post("edges", { sourceId: client, targetId: id, type: "depends" });
  const path = "/api/nodes/" + id;
  const read = async () => (await (await page.request.get(path)).json()).meta;
  try {
    const grafana = { edgeIds: [edge.id], memo: "dashboards" };
    expect((await page.request.patch(path, { data: { meta: { softwareSettings: { grafana } } } })).ok()).toBeTruthy();
    await page.goto("/?node=" + id);
    if (info.project.name === "mobile") await page.locator(".sheet-expand").click();
    await page.locator('.sw-summary-item [data-check="grafana"]').click();
    await page.locator(".sw-product").getByRole("button", { name: "등록 해제" }).click();
    await expect(page.locator(".ic-confirm")).toContainText("연결 1개");
    await page.locator(".ic-confirm .nf-btn--danger").click();
    await expect(page.locator(".ic-panel")).toBeHidden();
    expect((await read()).software).toEqual(["redis"]);
    await page.locator(".sheet-close").click();
    await page.getByTestId("map-undo").click();
    await expect(page.getByTestId("map-redo")).toBeEnabled();
    const restored = await read();
    expect(restored).toMatchObject({ software: ["grafana", "redis"], probe,
      softwareSettings: { grafana: { ...grafana, endpoint } } });
    expect(restored.softwareProbes).toBeUndefined();
  } finally {
    await page.request.delete("/api/edges/" + edge.id);
    for (const name of [id, client]) await page.request.delete("/api/nodes/" + name);
    const rows = await (await page.request.get("/api/nodes/archive/list")).json();
    for (const row of rows) if ([id, client].includes(row.id)) await post("nodes/archive/purge", row);
  }
});
