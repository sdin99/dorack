import { test, expect, login } from "./fixtures.js";

test("software display modes preserve manual values and follow new readings independently", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1366, height: 768 });
  await page.addInitScript(dark => {
    localStorage.setItem("sorack-lang", "ko");
    localStorage.setItem("sorack-theme", dark ? "dark" : "light");
  }, mobile);
  const createdAt = "2026-01-01T00:00:00Z";
  const target = { host: "db.example.com", port: 5432, database: "app" };
  const reading = { pgVersion: "17.11", dbSize: "824 MB", connections: 0, pgCheckedAt: createdAt,
    health: { status: "ok", lastCheckedAt: createdAt } };
  const node = {
    id: "worker-02", name: "worker-02", parentId: null, type: "vm",
    status: "ok", monitored: true, tags: [], createdAt, updatedAt: createdAt,
    meta: {
      software: ["postgresql"], manual: { pgVersion: "16.4", pgDatabase: "archive" },
      softwareProbes: { postgresql: { type: "postgresql", ...target } },
      softwareSettings: { postgresql: { memo: "primary", edgeIds: [] } },
      observed: { software: { postgresql: reading } },
    },
  };
  const writes: unknown[] = [];
  await page.route("**/api/inventory", route => route.fulfill({ json: {
    nodes: [node], edges: [], collector: { enabled: true, intervalMs: 30000,
      postgresTargets: [{ nodeId: node.id, ...target }] },
  } }));
  await page.route("**/api/runbooks", route => route.fulfill({ json: [] }));
  await page.route("**/api/nodes/**", route => {
    const patch = route.request().postDataJSON();
    writes.push(patch);
    Object.assign(node.meta.manual, patch.meta.manual);
    Object.assign(node.meta.softwareSettings, patch.meta.softwareSettings);
    return route.fulfill({ json: node });
  });
  await login(page);
  await page.locator('.react-flow__node[data-id="worker-02"]').click();
  if (mobile) await page.locator(".sheet-expand").click();
  const panel = page.locator(".sw-overlay .ic-panel");
  const open = () => page.locator(".sw-name").filter({ hasText: "PostgreSQL" }).click();
  const row = (key: string) => panel.locator('[data-field="' + key + '"]');
  const select = async (key: string, mode: string) => {
    await row(key).getByRole("combobox").click();
    await page.getByRole("option", { name: mode, exact: true }).click();
  };
  await open();
  await expect(row("pgVersion").getByRole("textbox")).toHaveValue("16.4");
  await expect(row("connections").locator(".sw-value")).toHaveText("0");
  await expect(panel.getByRole("combobox")).toHaveCount(0);
  await row("pgVersion").getByRole("button", { name: "버전 자동으로 복원" }).click();
  await panel.getByText("세부 설정").click();
  await select("pgDatabase", "미설정");
  await panel.getByText("세부 설정").click();
  await expect(row("pgDatabase")).toHaveCount(0);
  await row("dbSize").getByRole("button", { name: "DB 용량 직접 수정" }).click();
  await expect(row("dbSize").getByRole("textbox")).toHaveValue("824 MB");
  await row("dbSize").getByRole("textbox").fill("800 MB");
  await expect(row("dbSize")).toContainText("824 MB 적용");
  await expect(row("pgVersion").locator(".sw-value")).toHaveText("17.11");
  expect(await panel.locator(".sw-content").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await panel.locator(".nf-btn--primary").click();
  await expect(panel).toHaveCount(0);
  expect(writes).toEqual([{ meta: {
    manual: { dbSize: "800 MB" },
    softwareSettings: { postgresql: { memo: "primary", edgeIds: [],
      fieldModes: { pgVersion: "auto", pgDatabase: "unset", dbSize: "manual" } } },
  } }]);
  const detail = page.locator(".nd-section").filter({ has: page.locator(".sw-name") });
  await expect(detail).toContainText("17.11");
  await expect(detail).not.toContainText("archive");
  await expect(detail).not.toContainText("데이터베이스 이름");
  await expect(detail).toContainText("800 MB");
  await expect(detail).toContainText("수집값 824 MB");
  await open();
  reading.pgVersion = "17.12";
  reading.dbSize = "830 MB";
  await expect(row("pgVersion").locator(".sw-value")).toHaveText("17.12", { timeout: 9000 });
  await expect(row("dbSize").getByRole("textbox")).toHaveValue("800 MB");
  await expect(row("dbSize")).toContainText("830 MB 적용");
  await panel.getByText("세부 설정").click();
  await select("pgVersion", "수동");
  await expect(row("pgVersion").getByRole("textbox")).toHaveValue("16.4");
  await select("pgDatabase", "수동");
  await expect(row("pgDatabase").getByRole("textbox")).toHaveValue("archive");
  expect(writes).toHaveLength(1);
});
