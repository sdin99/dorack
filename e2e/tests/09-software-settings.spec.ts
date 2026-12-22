import { test, expect, login } from "./fixtures.js";

test("software settings keep drafts, bind only explicit links and confirm data loss", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1366, height: 768 });
  await page.addInitScript(dark => {
    localStorage.setItem("sorack-lang", "ko");
    localStorage.setItem("sorack-theme", dark ? "dark" : "light");
  }, mobile);
  const createdAt = "2026-01-01T00:00:00Z";
  const nodes = ["worker-02", "core-api", "postgres-mcp"].map((name, i) => ({
    name, id: name, parentId: null, type: ["vm", "k8s_service", "container"][i],
    status: "ok", monitored: true, tags: [], createdAt, updatedAt: createdAt,
    meta: i ? {} : {
      manual: { ip: "192.0.2.12", pgVersion: "16.4" },
      software: ["postgresql", "docker", "grafana"],
      softwareProbes: { postgresql: { type: "tcp", host: "192.0.2.12", port: 5432, timeoutMs: 5000 } },
      softwareSettings: { postgresql: { edgeIds: ["edge-0"] } },
      observed: { software: { postgresql: { health: {
        status: "ok", latencyMs: 4, lastCheckedAt: createdAt,
        samples: [{ status: "ok", at: createdAt }],
      } } } },
    },
  }));
  const edges = ["core-api", "postgres-mcp"].map((sourceId, i) =>
    ({ id: "edge-" + i, sourceId, targetId: "worker-02", type: "depends", meta: {}, createdAt }));
  const writes: any[] = [], tests: any[] = [];
  await page.route("**/api/inventory", route => route.fulfill({ json: {
    nodes, edges, collector: { enabled: true, intervalMs: 30000 },
  } }));
  await page.route("**/api/runbooks", route => route.fulfill({ json: [] }));
  await page.route("**/api/nodes/**", route => {
    if (route.request().url().endsWith("/probe/test")) {
      tests.push(route.request().postDataJSON());
      return route.fulfill({ json: { status: "ok", latencyMs: 4 } });
    }
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) return route.fulfill({ status: 400, json: { error: "test" } });
    return route.fulfill({ json: nodes[0] });
  });
  await login(page);
  await page.getByTestId("topbar-runbooks").click();
  await page.getByTestId("runbook-close").click();
  await page.locator('.react-flow__node[data-id="worker-02"]').click();
  if (mobile) await page.locator(".sheet-expand").click();
  const panel = page.locator(".sw-overlay .ic-panel");
  const open = () => page.locator(".sw-name").filter({ hasText: "PostgreSQL" }).click();
  const tab = (k: string) => panel.locator("#sw-tab-" + k).click();
  const apply = panel.locator(".nf-btn--primary");
  const confirm = page.locator(".sw-overlay .ic-confirm");
  await open();
  await expect(panel.getByLabel("버전", { exact: true })).toHaveValue("16.4");
  await expect(panel.getByRole("combobox")).toHaveCount(0);
  await panel.getByLabel("데이터베이스 이름", { exact: true }).fill("app");
  await panel.getByLabel("메모").fill("draft");
  const selected = page.url();
  await page.goBack();
  await expect(confirm).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(page).toHaveURL(selected);
  await expect(panel.getByLabel("메모")).toHaveValue("draft");
  await tab("connection");
  await expect(panel.locator(".sw-edge")).toHaveCount(1);
  await panel.getByText("연결 관리").click();
  await panel.getByRole("checkbox", { name: "postgres-mcp" }).check();
  await panel.getByText("선택 완료").click();
  await expect(panel.locator(".sw-edge")).toHaveCount(2);
  await panel.getByText("TCP 연결 테스트").click();
  await expect(panel.getByRole("status")).toContainText("4 ms");
  expect(tests[0]).toMatchObject({ type: "tcp", port: 5432 });
  await tab("monitor");
  await expect(panel.locator(".sw-samples span")).toHaveCount(1);
  await panel.getByRole("combobox", { name: "연속 실패 기준" }).click();
  await page.getByRole("option", { name: "3회" }).click();
  await tab("connection");
  await panel.getByLabel("포트").fill("65536");
  await expect(apply).toBeDisabled();
  await panel.getByLabel("포트").fill("5433");
  await expect(panel.getByRole("status")).toBeEmpty();
  await tab("monitor");
  await expect(panel.locator(".sw-address")).toContainText("5433");
  await expect(panel.locator(".sw-samples")).toHaveCount(0);
  await tab("basic");
  await expect(panel.getByLabel("메모")).toHaveValue("draft");
  expect(writes).toHaveLength(0);
  await apply.click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await apply.click();
  await expect(panel).toHaveCount(0);
  expect(writes[1]).toEqual({ meta: {
    manual: { pgDatabase: "app" },
    softwareSettings: { postgresql: { memo: "draft", edgeIds: ["edge-0", "edge-1"], fieldModes: { pgDatabase: "manual" } } },
    softwareProbes: { postgresql: { type: "tcp", host: "192.0.2.12", port: 5433, timeoutMs: 5000, failureThreshold: 3 } },
  } });
  await open();
  await tab("monitor");
  await panel.getByRole("switch").click();
  await apply.click();
  await expect(confirm).toBeVisible();
  await confirm.locator(".nf-btn").first().click();
  await panel.getByRole("button", { name: "등록 해제" }).click();
  await expect(confirm).toContainText("PostgreSQL");
  expect(writes).toHaveLength(2);
  await confirm.locator(".nf-btn--danger").click();
  await expect(panel).toHaveCount(0);
  expect(writes[2]).toEqual({ meta: { software: ["docker", "grafana"] } });
  await page.locator(".sw-open").click();
  await panel.getByRole("searchbox").fill("redis");
  await panel.locator('[data-software="redis"]').click();
  await tab("connection");
  await expect(panel.getByLabel("포트")).toHaveValue("6379");
  await apply.click();
  await expect(panel).toHaveCount(0);
  expect(writes[3].meta.software).toEqual(["postgresql", "docker", "grafana", "redis"]);
  expect(writes[3].meta.softwareProbes).toBeUndefined();
  expect(errors).toEqual([]);
});
