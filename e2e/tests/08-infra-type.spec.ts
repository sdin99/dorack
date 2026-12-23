import { test, expect, login } from "./fixtures.js";

test("preview infrastructure changes before saving or unregistering software", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1366, height: 768 });
  await page.addInitScript(dark => {
    localStorage.setItem("sorack-lang", "ko");
    localStorage.setItem("sorack-theme", dark ? "dark" : "light");
  }, mobile);
  const createdAt = "2026-01-01T00:00:00Z";
  const nodes = ["Hypervisor 01", "worker-02", "gateway"].map((name, i) => ({
    name, id: name.toLowerCase().replace(" ", "-"), parentId: i ? "hypervisor-01" : null,
    type: ["host", "vm", "router"][i], status: "ok", monitored: true, tags: [],
    meta: i === 1 ? {
      manual: { ip: "192.0.2.12" }, iconKind: "pvc", software: ["docker", "grafana"],
      softwareProbes: { docker: { type: "tcp" }, grafana: { type: "http" } },
    } : {},
    position: { x: 0, y: 0 }, createdAt, updatedAt: createdAt,
  }));
  const edges = [{ id: "edge-1", sourceId: "worker-02", targetId: "gateway", type: "depends", meta: {}, createdAt }];
  const writes: unknown[] = [];
  await page.route("**/api/inventory", route => route.fulfill({ json: { nodes, edges } }));
  await page.route("**/api/runbooks", route => route.fulfill({ json: [] }));
  await page.route("**/api/nodes/**", route => {
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) return route.fulfill({ status: 400, json: { error: "test" } });
    return route.fulfill({ json: nodes[1] });
  });
  await login(page);
  await page.locator('.react-flow__node[data-id="worker-02"]').click();
  const trigger = page.locator(".sheet-head-kind--pick");
  await trigger.click();
  const panel = page.locator(".ic-panel");
  const option = (id: string) => panel.locator('[data-type="' + id + '"]');
  const apply = panel.locator(".nf-btn--primary");
  const confirm = page.locator(".ic-confirm");
  if (mobile) expect((await panel.boundingBox())?.width).toBe(390);
  const back = async () => {
    if (mobile) await panel.getByRole("button", { name: "뒤로", exact: true }).click();
  };
  await expect(panel.locator(".ic-options button")).toHaveCount(12);
  await expect(option("vm")).toHaveAttribute("aria-pressed", "true");
  await expect(apply).toBeDisabled();
  await option("vm").click();
  await expect(panel.locator(".ic-preview .sorack-node-card")).toHaveAttribute("data-palette", "vm");
  await panel.locator(".ic-monitor summary").click();
  // An agent is connected from the monitoring tab, so an unchecked server leads there.
  await expect(panel.locator(".ic-monitor .probe-hint")).toContainText("모니터링 탭에서 에이전트를 연결");
  await panel.locator(".ic-foot .nf-btn").first().click();
  await expect(panel).toHaveCount(0);
  await trigger.click();
  await panel.getByRole("searchbox").fill("ct");
  await expect(option("container")).toBeVisible();
  await panel.getByRole("searchbox").fill("");
  await option("container").click();
  await expect(panel.locator(".ic-preview .sorack-node-card")).toHaveAttribute("data-palette", "ct");
  await expect(panel.locator(".ic-impact")).toContainText("Grafana HTTP");
  await expect(panel.locator(".ic-impact")).toContainText("1개 유지");
  await expect(panel.locator(".ic-warning")).toContainText("Docker TCP");
  await expect(panel.locator(".ic-warning")).toBeInViewport({ ratio: 0.98 });
  await apply.click();
  await expect(confirm).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await apply.click();
  await confirm.getByText("돌아가기", { exact: true }).click();
  await back();
  await expect(option("container")).toHaveAttribute("aria-pressed", "true");
  await option("host").click();
  await expect(panel.locator(".ic-safe")).toBeVisible();
  await expect(panel.locator(".ic-impact")).toContainText("Docker TCP, Grafana HTTP");
  expect(writes).toEqual([]);
  await apply.click();
  await expect(panel.getByRole("alert")).toBeVisible();
  expect(writes).toEqual([{ type: "host", meta: { iconKind: null, software: ["docker", "grafana"] } }]);
  await back();
  if (mobile) await page.setViewportSize({ width: 320, height: 568 });
  await option("container").click();
  await expect(panel.locator(".ic-warning")).toBeInViewport({ ratio: 0.98 });
  await apply.click();
  await expect(confirm).toBeVisible();
  expect(writes).toHaveLength(1);
  await confirm.locator(".nf-btn--danger").click();
  await expect(panel).toHaveCount(0);
  expect(writes[1]).toEqual({ type: "container", meta: { iconKind: null, software: ["grafana"] } });
  await expect(trigger).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(errors).toEqual([]);
});
