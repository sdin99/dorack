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
