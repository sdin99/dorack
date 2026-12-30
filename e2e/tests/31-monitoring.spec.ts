import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});

const pg = { type: "tcp", port: 5432, host: "db.example.com", intervalMs: 60000, failureThreshold: 3 };
const base = { type: "system", host: "vm.example.com" };

test("monitor separates current checks, old results and unmonitored software; test and cancel never write", async ({ page, isMobile }) => {
  const id = "worker";
  const now = new Date().toISOString();
  const ok = { status: "ok", reason: "result", periodMs: 30000, validForMs: 60000 };
  const node = {
    id, uid: id, name: id, type: "vm", tags: [], status: "ok", monitored: true, parentId: null,
    meta: {
      software: ["docker", "redis", "postgresql"], probe: base,
      softwareProbes: { postgresql: pg, redis: { ...pg, port: 6379 } },
      observed: { health: { status: "ok", latencyMs: 18, lastCheckedAt: now }, software: {
        postgresql: { health: { status: "err", message: "timeout", lastCheckedAt: now, consecutiveFailures: 3 } },
        redis: { health: { status: "err", latencyMs: 999, message: "old error", lastCheckedAt: now } },
      } },
    },
    currentHealth: { ...ok, primary: "infra", extraFailures: ["postgresql"], checks: {
      infra: ok, postgresql: { ...ok, status: "err", periodMs: 60000, validForMs: 120000 },
      redis: { ...ok, reason: "stale", status: "unknown" },
    } },
  };
  const requests: string[] = [];
  await page.route("**/api/inventory", r => r.fulfill({ json: {
    nodes: [node], edges: [], collector: { enabled: true, intervalMs: 30000, timeoutMs: 3000, freshnessMultiplier: 2 },
  } }));
  await page.route("**/api/nodes/worker**", r => {
    requests.push(r.request().method());
    return r.fulfill({ status: 409, json: {} });
  });
  await page.route("**/api/nodes/worker/probe/test", r => {
    requests.push("test:" + r.request().postDataJSON().port);
    return r.fulfill({ json: { status: "ok", latencyMs: 27 } });
  });
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/?node=" + id);
  if (isMobile) await page.locator(".sheet-expand").tap();
  await page.locator(".node-monitor-summary").click();
  const row = (key: string) => page.locator('[data-check="' + key + '"]');
  const panel = page.locator(".check-settings");
  await expect(page.locator(".node-monitor-counts")).toContainText("장애 1");
  await expect(row("infra")).toContainText("18 ms");
  await expect(row("redis")).toContainText("수집 지연");
  await expect(row("redis")).not.toContainText("old error");
  await expect(row("redis")).not.toContainText("999");
  await expect(row("docker")).toContainText("검사 추가");
  await expect(page.locator(".node-monitor-meta")).toContainText("검사별 주기 다름");
  await row("postgresql").click();
  await expect(panel).toContainText("최근 3회 연속 실패");
  await expect(panel).toContainText("유효 기간 120초");
  await expect(panel.getByRole("combobox", { name: "제한 시간" })).toContainText("3초");
  expect(await panel.locator(".check-settings-body").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const port = panel.getByLabel("포트", { exact: true });
  await port.fill("5433");
  await panel.getByRole("button", { name: "연결 테스트" }).click();
  await expect(panel.getByRole("status")).toContainText("27 ms");
  await expect(row("postgresql")).toContainText("장애");
  await port.fill("5434");
  await expect(panel.getByRole("status")).toHaveCount(0);
  await panel.locator(".nf-btn--primary").click();
  await expect(panel.locator(".check-settings-warning")).toContainText("기록");
  await panel.locator(".check-settings-keep").click();
  await page.goBack();
  await expect(panel.locator(".check-settings-warning")).toContainText("버리기");
  await panel.locator(".check-settings-keep").click();
  await expect(port).toHaveValue("5434");
  await panel.locator(".check-settings-back").click();
  await panel.locator(".nf-btn--danger").click();
  await expect(panel).toBeHidden();
  await expect(page.locator("[data-tab=monitor]")).toHaveAttribute("aria-pressed", "true");
  await row("docker").click();
  await expect(panel.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  await page.goBack();
  await expect(panel).toBeHidden();
  expect(requests).toEqual(["test:5433"]);
});

test("monitor saves only the selected policy, preserves the profile through stop and restart, and scopes maintenance", async ({ page, isMobile }) => {
  const id = "monitor-" + Date.now();
  const path = "/api/nodes/" + id;
  const profile = { memo: "retain me" };
  const response = await page.request.post("/api/nodes", { data: {
    id, name: id, type: "vm", meta: { software: ["postgresql"], probe: base,
      softwareProbes: { postgresql: pg }, softwareSettings: { postgresql: profile } },
  } });
  expect(response.ok()).toBeTruthy();
  const read = async () => (await (await page.request.get(path)).json()).meta;
  const dialog = page.locator(".check-settings");
  const save = dialog.locator(".nf-btn--primary");
  const row = page.locator('[data-check="postgresql"]');
  try {
    await page.goto("/?node=" + id);
    if (isMobile) await page.locator(".sheet-expand").tap();
    await page.locator("[data-tab=monitor]").click();
    await row.click();
    await dialog.getByRole("combobox", { name: "결과 유효 기간" }).click();
    await page.getByRole("option", { name: "4배 · 240초" }).click();
    await save.click();
    await expect(dialog).toBeHidden();
    const edited = { ...pg, freshnessMultiplier: 4 };
    expect((await read()).softwareProbes.postgresql).toEqual(edited);
    await row.click();
    await dialog.getByRole("switch").click();
    await save.click();
    await expect(dialog.locator(".check-settings-warning")).toContainText("중지");
    expect((await read()).softwareProbes.postgresql).toEqual(edited);
    await dialog.locator(".nf-btn--danger").click();
    await expect(dialog).toBeHidden();
    const stopped = await read();
    expect(stopped.probe).toEqual(base);
    expect(stopped.softwareProbes?.postgresql).toBeUndefined();
    expect(stopped.softwareSettings.postgresql).toEqual({ ...profile, endpoint: edited });
    await row.click();
    await dialog.getByRole("switch").click();
    await expect(dialog.getByLabel("포트", { exact: true })).toHaveValue("5432");
    await save.click();
    await expect(dialog).toBeHidden();
    expect((await read()).softwareProbes.postgresql).toEqual(edited);
    expect((await read()).softwareSettings.postgresql).toEqual(profile);
    await page.locator('[data-check="infra"]').click();
    await dialog.getByRole("combobox", { name: "제한 시간" }).click();
    await page.getByRole("option", { name: "10초", exact: true }).click();
    await save.click();
    await expect(dialog.locator(".check-settings-warning")).toContainText("기록");
    await dialog.locator(".nf-btn--danger").click();
    await expect(dialog).toBeHidden();
    expect((await read()).probe).toEqual({ ...base, timeoutMs: 10000 });
    await page.getByRole("combobox", { name: "토폴로지 대표 검사" }).click();
    await page.getByRole("option", { name: "PostgreSQL" }).click();
    await expect.poll(async () => (await read()).statusPrimary).toBe("postgresql");
    await page.locator(".node-monitor header button[aria-expanded]").click();
    await page.locator(".node-monitor-confirm .nf-btn--primary").click();
    await expect(row).toContainText("점검 중");
    await expect(page.locator('[data-check="infra"]')).toContainText("점검 중");
    await page.locator(".node-monitor header button[aria-expanded]").click();
    await page.locator(".node-monitor-confirm .nf-btn--primary").click();
    await expect(row).not.toContainText("점검 중");
    expect((await read()).softwareProbes.postgresql).toEqual(edited);
  } finally {
    await page.request.delete(path);
    const list = await (await page.request.get("/api/nodes/archive/list")).json();
    const archived = list.find((n: { id: string }) => n.id === id);
    if (archived) expect((await page.request.post("/api/nodes/archive/purge", { data: archived })).ok()).toBeTruthy();
  }
});
