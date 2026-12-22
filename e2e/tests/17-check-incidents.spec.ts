import { test, expect, login } from "./fixtures.js";

test("six programs, two faults, partial recovery, stale reading and reconnect", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  await page.addInitScript(() => {
    localStorage.setItem("sorack-lang", "ko");
    Object.assign(window, { EventSource: class extends EventTarget {
      constructor() { super(); Object.assign(window, { testStream: this }); }
      close() {}
    } });
  });
  const notify = (kind: string) => page.evaluate(type => {
    (window as any).testStream.dispatchEvent(new Event(type));
  }, kind);
  const software = ["nginx", "docker", "postgresql", "redis", "grafana", "prometheus"];
  const probe = { type: "tcp", host: "192.0.2.10", port: 5432 };
  const id = "worker-02";
  const createdAt = new Date().toISOString();
  const opening = (checkKey: string) => ({ id: checkKey, checkKey, eventKind: "opened",
    nodeId: id, nodeUid: "current", severity: "err", createdAt });
  const recovery = (checkKey: string) => ({ ...opening(checkKey), id: checkKey + "-end",
    eventKind: "recovered", severity: "ok" });
  let phase = 0;
  await page.route("**/api/inventory", route => {
    const status = (key: string) => key === "postgresql" && !phase ? "err"
      : key === "redis" && phase < 3 ? phase === 2 ? "unknown" : "err" : "ok";
    const check = (key: string) => ({ status: status(key), reason: status(key) === "unknown" ? "stale" : "result",
      validForMs: 90000, periodMs: 30000 });
    const watched = software.slice(0, 4);
    const node = { id, uid: "current", name: id, type: "vm", parentId: null, tags: [],
      status: status("postgresql"), monitored: true,
      meta: { software, probe, statusPrimary: "postgresql",
        softwareProbes: Object.fromEntries(watched.map(key => [key, probe])),
        observed: { software: Object.fromEntries(watched.map(key => [key, { health: {
          source: "tcp", status: status(key), lastCheckedAt: createdAt, message: "Connection refused",
        } }])) } },
      currentHealth: { ...check("postgresql"), primary: "postgresql",
        checks: Object.fromEntries(["infra", ...watched].map(key => [key, check(key)])),
        extraFailures: phase < 2 ? ["redis"] : [] } };
    return route.fulfill({ json: { nodes: [node], edges: [] } });
  });
  await page.route("**/api/alerts?view=bell", route => route.fulfill({ json: [
    ...(phase < 3 ? [opening("redis")] : [recovery("redis"), { ...opening("redis"), closedAt: createdAt }]),
    ...(phase === 0 ? [opening("postgresql")] : [recovery("postgresql"), { ...opening("postgresql"), closedAt: createdAt }]),
    { ...recovery("nginx"), nodeUid: "previous" },
  ] }));
  await login(page);
  const card = page.locator(".sorack-node-card");
  const badge = page.locator(".alert-badge");
  const fault = card.locator(".sorack-extra-failure");
  await expect(fault).toHaveText("SW 장애 2건");
  await expect(badge).toHaveText("2");
  if (!mobile) {
    await expect(page.locator(".tree-failure")).toHaveText("2건");
    await fault.hover();
    await expect(page.locator(".sw-failure-tip")).toContainText("PostgreSQL");
    await expect(page.locator(".sw-failure-tip")).toContainText("Redis");
    const box = (await card.boundingBox())!;
    const tip = (await page.locator(".sw-failure-tip").boundingBox())!;
    expect(tip.y >= box.y + box.height || tip.y + tip.height <= box.y).toBeTruthy();
  }
  await card.click();
  if (mobile) await page.locator(".sheet-expand").click();
  const items = page.locator(".sw-summary-item");
  await expect(items).toHaveCount(6);
  await expect(items.locator(".sw-name").first()).toHaveText("PostgreSQL");
  await expect(items.locator(".sw-name").nth(1)).toHaveText("Redis");
  await expect(items.locator(".sw-state").first()).toHaveText("장애");
  await expect(items.locator(".sw-reason")).toHaveCount(2);
  const overview = page.locator(".nd-overview-alert");
  await expect(overview.locator("button")).toHaveCount(2);
  await expect(overview).toContainText("인프라 · 정상");
  await overview.getByRole("button", { name: /PostgreSQL/ }).click();
  await expect(page.locator("#sw-tab-monitor")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  if (mobile) {
    // On narrow screens Back first returns from the check to the software list.
    await expect(page.locator(".sw-overlay .ic-panel")).toHaveAttribute("data-review", "false");
    await page.keyboard.press("Escape");
  }
  await expect(page.locator(".sw-overlay")).toBeHidden();
  await expect(page.locator('.sw-summary-item[data-state="unmonitored"]')).toHaveCount(2);
  if (mobile) await page.locator(".sheet-expand").click();
  phase = 1;
  await notify("health.changed");
  await expect(fault).toHaveText("SW 장애 1건");
  await expect(overview.locator("button")).toHaveCount(1);
  await expect(overview).toContainText("Redis");
  await expect(badge).toHaveText("1");
  await badge.locator("..").click();
  const group = (name: string) => page.locator('[data-alert-group="' + name + '"] .alert-row');
  await expect(group("open")).toHaveCount(1);
  await expect(group("open")).toContainText("Redis");
  await expect(group("history").first()).toContainText("복구");
  await expect(group("history").last()).toBeDisabled();
  await expect(group("history").last()).toContainText("삭제된 노드");
  phase = 2;
  await notify("inventory.changed");
  await expect(group("paused")).toContainText("Redis");
  await expect(overview).toHaveCount(0);
  await expect(badge).toHaveCount(0);
  phase = 3;
  await notify("connected");
  await expect(group("paused")).toHaveCount(0);
  await expect(group("history")).toHaveCount(5);
  await group("history").first().click();
  await expect(page.locator(".fs-overlay--alerts")).toHaveCount(0);
  await expect(card).toContainText("SW 6개");
  await expect(fault).toHaveCount(0);
});
