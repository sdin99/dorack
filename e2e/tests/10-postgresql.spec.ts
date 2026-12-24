import { test, expect, login } from "./fixtures.js";

for (const registered of [true, false]) {
  test("PostgreSQL runtime check " + (registered ? "keeps manual values until accepted" : "requires a server target"), async ({ page }, info) => {
    const mobile = info.project.name === "mobile";
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1366, height: 768 });
    await page.addInitScript(dark => {
      localStorage.setItem("dorack-lang", "ko");
      localStorage.setItem("dorack-theme", dark ? "dark" : "light");
    }, mobile);
    const target = { host: "db.example.com", port: 5432, database: "app" };
    const createdAt = "2026-01-01T00:00:00Z";
    const node = {
      id: "worker-02", name: "worker-02", parentId: null, type: "vm",
      status: "ok", monitored: false, tags: [], createdAt, updatedAt: createdAt,
      meta: { software: ["postgresql"], manual: { ip: "192.0.2.12", pgVersion: "16.4" } },
    };
    const observed = { pgVersion: "17.11", dbSize: "824 MB", connections: 12, pgCheckedAt: createdAt, pgRecovery: false };
    const tests: unknown[] = [], writes: unknown[] = [];
    await page.route("**/api/inventory", route => route.fulfill({ json: {
      nodes: [node], edges: [], collector: { enabled: true, intervalMs: 30000,
        postgresTargets: registered ? [{ nodeId: node.id, ...target }] : [] },
    } }));
    await page.route("**/api/runbooks", route => route.fulfill({ json: [] }));
    await page.route("**/api/nodes/**", route => {
      if (route.request().url().endsWith("/probe/test")) {
        tests.push(route.request().postDataJSON());
        return route.fulfill({ json: { status: "ok", latencyMs: 4, observed } });
      }
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: node });
    });
    await login(page);
    await page.locator('.react-flow__node[data-id="worker-02"]').click();
    if (mobile) await page.locator(".sheet-expand").click();
    await page.locator('.sw-summary-item [data-check="postgresql"]').click();
    const panel = page.locator(".sw-overlay .ic-panel");
    const toggle = panel.getByRole("switch", { name: "자동 수집" });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    if (!registered) {
      await expect(toggle).not.toBeChecked();
      await expect(panel.getByRole("status")).toContainText("DORACK_PG_TARGETS");
      await panel.getByText("연결 설정", { exact: true }).click();
      await expect(panel.getByRole("combobox", { name: "프로토콜" })).toContainText("TCP");
      await panel.getByRole("combobox", { name: "프로토콜" }).click();
      await page.getByRole("option", { name: "PostgreSQL" }).click();
    } else {
      await expect(toggle).toBeChecked();
      await panel.locator("#sw-tab-connection").click();
    }
    const check = panel.getByRole("button", { name: "지금 확인" });
    const save = panel.locator(".nf-btn--primary");
    if (!registered) {
      await expect(panel.getByRole("status")).toContainText("DORACK_PG_TARGETS");
      await expect(check).toBeDisabled();
      await expect(save).toBeDisabled();
      expect(tests).toEqual([]);
      return;
    }
    await expect(panel.locator(".sw-address")).toContainText("db.example.com:5432 / app");
    await check.click();
    await expect(panel.locator(".sw-pg")).toContainText("824 MB");
    expect(tests).toEqual([{ type: "postgresql", ...target }]);
    await panel.locator("#sw-tab-basic").click();
    const version = panel.getByLabel("버전", { exact: true });
    await expect(version).toHaveValue("16.4");
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(panel.locator('[data-field="pgDatabase"] .sw-value')).toHaveText("app");
    await expect(panel.getByRole("combobox")).toHaveCount(0);
    await panel.getByText("17.11 적용").click();
    await expect(version).toHaveValue("17.11");
    expect(writes).toEqual([]);
    await panel.locator("#sw-tab-monitor").click();
    await expect(panel.getByRole("switch")).toBeChecked();
    await save.click();
    await expect(panel).toHaveCount(0);
    expect(writes).toEqual([{ meta: {
      manual: { pgVersion: "17.11" },
      softwareProbes: { postgresql: { type: "postgresql", ...target, failureThreshold: 1 } },
      softwareSettings: { postgresql: { memo: "", edgeIds: [] } },
    } }]);
  });
}
