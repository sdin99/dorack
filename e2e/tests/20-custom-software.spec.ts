import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({page}) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
});

test("name alone saves without starting a probe and a fresh registration uses a new key", async ({ page }, info) => {
  const id = "worker-02";
  const node = { id, type: "vm", name: id, parentId: null, status: "unknown", tags: [], meta: {} };
  const writes: any[] = [];
  await page.route("**/api/inventory", r => r.fulfill({ json: { nodes: [node], edges: [] } }));
  await page.route("**/api/nodes/worker-02", r => {
    writes.push(r.request().postDataJSON().meta);
    return r.fulfill({ json: node });
  });
  await login(page);
  await page.locator(".dorack-node-card").click();
  if (info.project.name === "mobile") await page.locator(".sheet-expand").click();
  const panel = page.locator(".sw-overlay .ic-panel");
  for (let i = 0; i < 2; i++) {
    await page.locator(".sw-open").click();
    await panel.locator(".sw-direct").click();
    const save = panel.locator(".nf-btn--primary");
    await expect(save).toBeDisabled();
    await panel.getByLabel("이름", { exact: true }).fill("내부 검색");
    await save.click();
    await expect(panel).toHaveCount(0);
    const patch = writes[i];
    const key = patch.software[0];
    expect(patch.softwareSettings[key].custom).toEqual({ name: "내부 검색", version: "", icon: "code" });
    expect(patch.softwareSettings[key].endpoint).toBeUndefined();
    expect(patch.softwareProbes).toBeUndefined();
  }
  expect(writes[1].software).not.toEqual(writes[0].software);
});

test("current app name, icon, failing path and original incident label stay distinct", async ({ page }, info) => {
  const key = "custom-" + "b".repeat(32);
  const createdAt = new Date().toISOString();
  const ok = { status: "ok", reason: "result", periodMs: 30000, validForMs: 60000 };
  const node = { id: "metrics", name: "metrics", type: "hosted_app", uid: "current", parentId: null,
    tags: [], status: "ok", monitored: true, meta: {
      probe: { type: "http", url: "https://metrics.example.com" }, software: [key],
      softwareSettings: { [key]: { custom: { name: "Pulse API", version: "1.4.2", icon: "code" } } },
      softwareProbes: { [key]: { type: "http", url: "https://metrics.example.com/health?hide=1" } },
      observed: { health: { status: "ok", lastCheckedAt: createdAt, source: "http", message: "HTTP 200" },
        software: { [key]: { health: { status: "err", lastCheckedAt: createdAt, source: "http", message: "HTTP 503" } } } },
    }, currentHealth: { ...ok, checks: { infra: ok, [key]: { ...ok, status: "err" } }, primary: "infra", extraFailures: [key] } };
  await page.route("**/api/inventory", r => r.fulfill({ json: { nodes: [node], edges: [] } }));
  await page.route("**/api/alerts?view=bell", r => r.fulfill({ json: [{ id: "incident", eventKind: "opened",
    checkKey: key, severity: "err", nodeId: "metrics", nodeUid: "current", detail: "Pulse Classic", createdAt }] }));
  await login(page);
  const mobile = info.project.name === "mobile";
  await expect(page.locator(".dorack-extra-failure")).toHaveAccessibleName(/Pulse API/);
  if (!mobile) await expect(page.locator(".tree-program")).toHaveAttribute("title", "Pulse API");
  await page.locator(".dorack-node-card").click();
  if (mobile) await page.locator(".sheet-expand").click();
  await expect(page.locator(".node-monitor-summary")).toContainText("HTTP 200");
  await expect(page.locator(".sw-summary-item")).toContainText("HTTP /health · HTTP 503");
  await expect(page.locator(".sw-summary-item")).not.toContainText("hide=1");
  await expect(page.locator(".sw-summary-item")).toContainText("1.4.2");
  await expect(page.locator(".sw-summary-item")).not.toContainText(key);
  if (mobile) await page.locator(".sheet-expand").click();
  await page.locator(".alert-badge").locator("..").click();
  await expect(page.locator(".alert-row")).toContainText("Pulse Classic");
});

test("direct registration, rename, binding and undo preserve a custom app's identity", async ({ page }, info) => {
  await login(page);
  const id = "metrics-" + Date.now(), client = id + "-source";
  const post = async (path: string, data: object) => {
    const r = await page.request.post("/api/" + path, { data });
    expect(r.ok(), path).toBeTruthy();
    return r.json();
  };
  await post("nodes", { id: client, name: "gateway", type: "vm" });
  await post("nodes", { id, name: "metrics", type: "svc", meta: { software: ["nginx"] } });
  const edge = await post("edges", { sourceId: client, targetId: id, type: "routes" });
  const path = "/api/nodes/" + id;
  const read = async () => (await (await page.request.get(path)).json()).meta;
  const mobile = info.project.name === "mobile";
  const open = async () => {
    await page.goto("/?node=" + id);
    if (mobile) await page.locator(".sheet-expand").click();
  };
  const panel = page.locator(".sw-overlay .ic-panel");
  const name = panel.getByLabel("이름", { exact: true });
  const save = panel.locator(".nf-btn--primary");
  const app = page.locator(".sw-summary-item [data-check]").filter({ hasText: "Pulse" });
  try {
    await open();
    await page.locator(".sw-open").click();
    await panel.getByRole("searchbox").fill("Pulse API");
    await panel.locator(".sw-direct").click();
    await expect(name).toHaveValue("Pulse API");
    await expect(panel.locator(".sw-icons button")).toHaveCount(6);
    await name.fill(" NGINX ");
    await expect(save).toBeDisabled();
    await expect(panel.getByRole("alert")).toContainText("이미 등록");
    await name.fill("Pulse API");
    await panel.getByLabel("버전", { exact: true }).fill("1.4.2");
    await panel.getByRole("button", { name: "AI 런타임" }).click();
    await panel.getByLabel("메모").fill("대시보드에 실시간 지표를 전달합니다.");
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    await save.click();
    await expect(panel).toHaveCount(0);
    const initial = await read();
    const key = initial.software[1];
    expect(key).toMatch(/^custom-[a-f0-9]{32}$/);
    const profile = initial.softwareSettings[key];
    expect(profile.custom).toEqual({ name: "Pulse API", version: "1.4.2", icon: "cpu" });
    expect(profile.endpoint).toBeUndefined();
    expect(initial.softwareProbes).toBeUndefined();
    await open();
    await app.click();
    await expect(panel.getByRole("button", { name: "AI 런타임" })).toHaveAttribute("aria-pressed", "true");
    await panel.locator("#sw-tab-connection").click();
    await panel.getByLabel("URL", { exact: true }).fill("https://metrics.example.com/health");
    await panel.getByText("연결 관리").click();
    await panel.getByRole("checkbox", { name: "gateway" }).check();
    await panel.getByText("선택 완료").click();
    await panel.locator("#sw-tab-monitor").click();
    await panel.getByRole("switch").click();
    await save.click();
    await expect(panel).toHaveCount(0);
    await app.click();
    await name.fill("Pulse 지표");
    await save.click();
    await expect(panel).toHaveCount(0);
    const updated = await read();
    expect(updated.software).toEqual(["nginx", key]);
    expect(updated.softwareSettings[key]).toMatchObject({ custom: { name: "Pulse 지표" }, edgeIds: [edge.id] });
    expect(updated.softwareProbes[key].url).toBe("https://metrics.example.com/health");
    await page.locator('.sheet-tabs [data-tab="links"]').click();
    await expect(page.locator(".cx-edit")).toContainText("Pulse 지표");
    await page.locator(".sheet-tabs button").first().click();
    await app.click();
    await panel.getByRole("button", { name: "등록 해제" }).click();
    await page.locator(".ic-confirm .nf-btn--danger").click();
    await expect(panel).toHaveCount(0);
    await page.locator(".sheet-close").click();
    const undo = page.getByTestId("map-undo");
    await expect(undo).toHaveAttribute("aria-description", /Pulse 지표/);
    await undo.click();
    await expect(page.getByTestId("map-redo")).toBeEnabled();
    const restored = await read();
    expect(restored.softwareSettings[key]).toMatchObject(updated.softwareSettings[key]);
    expect(restored.softwareProbes).toBeUndefined();
  } finally {
    await page.request.delete("/api/edges/" + edge.id);
    for (const node of [id,client]) await page.request.delete("/api/nodes/" + node);
    const rows = await (await page.request.get("/api/nodes/archive/list")).json();
    for (const row of rows) if ([id,client].includes(row.id)) await post("nodes/archive/purge", row);
  }
});
