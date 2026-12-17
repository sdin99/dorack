import { test, expect, login } from "./fixtures.js";

function sample() {
  const node = (id: string, type: string, parentId: string | null, tier?: string): any => ({
    id, name: id, type, parentId, tags: [], uid: id, editVersion: "v1", status: "ok", monitored: true,
    meta: { observed: { k8s: tier ? { tier } : {} } },
  });
  const nodes = [node("atlas", "k8s_cluster", null)];
  for (const [i, ns] of ["orders", "storefront", "data", "sandbox", "tools", "monitoring", "ingress", "gitops"].entries()) {
    nodes.push(node(ns, "k8s_namespace", "atlas", i < 3 ? "workload" : i >= 5 ? "platform" : undefined));
    for (let j = 0; j < [18, 12, 9, 5, 4, 6, 5, 5][i]; ++j) {
      const service = node(!i && j < 2 ? ["billing-api", "checkout"][j] : ns + "-" + j, "k8s_service", ns);
      if (!i && !j) {
        service.meta.software = ["redis", "postgresql"];
        service.currentHealth = { status: "ok", primary: "infra", extraFailures: ["redis", "postgresql"],
          checks: { infra: { status: "ok" }, redis: { status: "err" }, postgresql: { status: "err" } } };
      }
      if (!i && j === 1) service.status = "err";
      if (i === 5 && !j) service.status = "warn";
      nodes.push(service);
    }
  }
  return nodes;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
});

test("73 real nodes fold into 7 cards and classification can return to the label", async ({ page }, info) => {
  const nodes = sample();
  const sandbox = nodes.find(n => n.id === "sandbox");
  sandbox.name = "sandbox-" + "development-environment-".repeat(5);
  const writes: unknown[] = [];
  await page.route("**/api/inventory", r => r.fulfill({ json: { nodes, edges: [] } }));
  await page.route("**/api/nodes/sandbox", r => {
    const { meta } = r.request().postDataJSON();
    writes.push(meta);
    sandbox.meta.manual = meta.manual;
    return r.fulfill({ json: sandbox });
  });
  await login(page);
  const cards = page.locator(".sorack-node-card");
  await expect(cards).toHaveCount(7);
  await expect(cards.locator(".node-tier").filter({ hasText: "미분류" })).toHaveCount(2);
  const mobile = info.project.name === "mobile";
  if (!mobile) {
    await expect(page.locator(".tree-name")).toHaveCount(9);
    await page.locator(".ns-filter").click();
    await expect(page.locator(".tree-name")).toHaveCount(2);
    await page.locator(".ns-filter").click();
  }
  await cards.filter({ hasText: "sandbox" }).click();
  if (mobile) await page.locator(".sheet-expand").click();
  const section = page.locator(".ns-tier");
  for (const value of ["workload", "auto"]) {
    await section.getByText("분류 변경").click();
    await section.locator('input[value="' + value + '"]').check();
    await expect(section.locator("label")).toHaveCount(3);
    await section.getByRole("button", { name: "저장" }).click();
    await expect(section.getByText("분류 변경")).toBeVisible();
    await expect(cards.filter({ hasText: "sandbox" }).locator(".node-tier")).toHaveCount(value === "auto" ? 1 : 0);
  }
  expect(writes).toEqual([{ manual: { tier: "workload" } }, { manual: { tier: null } }]);
});

test("issue shortcut filters actual nodes, including apps and the platform group", async ({ page }, info) => {
  const nodes = sample();
  await page.route("**/api/inventory", r => r.fulfill({ json: { nodes, edges: [] } }));
  await login(page);
  const mobile = info.project.name === "mobile";
  const orders = page.locator(".sorack-node-card").filter({ hasText: "orders" });
  const expand = orders.locator(".sorack-branch-toggle");
  const issues = orders.locator(".sorack-branch-issues");
  await expect(expand).toHaveText("+18");
  await expect(issues).toContainText("장애 2");
  await expect(issues).toBeInViewport({ ratio: 0.95 });
  const a = await expand.boundingBox(), b = await issues.boundingBox();
  expect(b!.x - a!.x - a!.width).toBeGreaterThanOrEqual(4);
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(1);
  if (mobile) expect(await issues.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(42);
  await issues.click();
  const list = page.locator(".branch-list");
  await expect(list.locator(".svc-row")).toHaveCount(2);
  await expect(list.locator(".svc-row").first()).toContainText("SW 장애 2건");
  if (!mobile) await expect(issues).toBeInViewport({ ratio: 0.95 });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await list.getByRole("button", { name: "전체 보기" }).click();
  await expect(list.locator(".svc-row")).toHaveCount(18);
  await list.locator("input").fill("checkout");
  await expect(list.locator(".svc-row")).toHaveCount(1);
  await page.locator(".sheet-close").click();
  await page.locator(".is-virtual .sorack-branch-issues").click();
  await expect(list.locator(".svc-row")).toHaveCount(1);
  await expect(list.locator(".svc-row")).toContainText("monitoring-0");
  await list.getByRole("button", { name: "전체 보기" }).click();
  await expect(list.locator(".svc-row")).toHaveCount(19);
});
