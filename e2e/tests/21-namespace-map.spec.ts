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
        const ok = { status: "ok", reason: "result", periodMs: 30000, validForMs: 60000 };
        const failure = { ...ok, status: "err" };
        const lastCheckedAt = new Date().toISOString();
        service.meta.probe = { type: "k8s", namespace: ns, service: service.id };
        service.meta.observed.health = { status: "ok", source: "k8s", lastCheckedAt, message: "3 ready" };
        service.meta.observed.software = {
          redis: { health: { status: "err", source: "tcp", lastCheckedAt, message: "TCP timeout" } },
          postgresql: { health: { status: "err", source: "tcp", lastCheckedAt, message: "Connection refused" } },
        };
        service.currentHealth = { ...ok, primary: "infra", extraFailures: ["redis", "postgresql"],
          checks: { infra: ok, redis: failure, postgresql: failure } };
      }
      if (!i && j === 1) service.status = "err";
      if (i === 5 && !j) service.status = "warn";
      nodes.push(service);
    }
  }
  return nodes;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("sorack-lang")) localStorage.setItem("sorack-lang", "ko");
  });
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

test("temporary path restores list, manual folds and the previous canvas", async ({ page }, info) => {
  const nodes = sample();
  const key = "sorack-map-collapse-v1";
  const mobile = info.project.name === "mobile";
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ orders: true })), key);
  await page.route("**/api/inventory", r => r.fulfill({ json: { nodes, edges: [] } }));
  await login(page);
  const cards = page.locator(".sorack-node-card");
  const orders = cards.filter({ hasText: "orders" });
  await orders.locator(".sorack-branch-issues").click();
  const list = page.locator(".branch-list");
  await list.locator("input").fill("billing");
  await expect(list.locator(".svc-row")).toHaveCount(1);
  const viewport = page.locator(".react-flow__viewport").first();
  const before = await viewport.evaluate(el => el.style.transform);
  await list.locator(".svc-row").click();
  await expect(page.locator(".map-path")).toBeVisible();
  await expect(cards).toHaveCount(3);
  await expect(page.locator(".path-lines line")).toHaveCount(2);
  await expect(cards.locator(".sorack-node-name")).toHaveText(["atlas", "orders", "billing-api"]);
  await expect(page.locator(".branch-back")).toBeVisible();
  if (!mobile) {
    await expect.poll(async () => {
      const node = await cards.first().boundingBox();
      const banner = await page.locator(".map-path").boundingBox();
      return node!.y - banner!.y - banner!.height;
    }).toBeGreaterThan(8);
  }
  await page.locator(".branch-back").click();
  if (!mobile) await expect(page.locator(".tree-name")).toHaveCount(9);
  await expect(list.locator("input")).toHaveValue("billing");
  await expect.poll(() => viewport.evaluate(el => el.style.transform)).toBe(before);
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe('{"orders":true}');
  await expect(list.locator("[aria-pressed=true]")).toContainText("장애 1");
  await list.locator("input").clear();
  await expect(list.locator("[aria-pressed=true]")).toContainText("장애 2");
  await expect(cards).toHaveCount(7);
  await page.locator(".sheet-close").click();
  await expect(orders.locator(".sorack-branch-toggle")).toHaveText("+18");
  await expect(page.locator(".map-path")).toHaveCount(0);
  await page.goto("/?node=monitoring-0");
  await expect(cards.locator(".sorack-node-name")).toHaveText(["atlas", "monitoring", "monitoring-0"]);
  await page.locator(".map-path button").click();
  await expect(cards).toHaveCount(7);
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe('{"orders":true}');
  if (!mobile) {
    await orders.locator(".sorack-branch-toggle").click();
    await expect(cards).toHaveCount(25);
    await expect(page.locator(".map-path")).toHaveCount(0);
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toContain('"orders":false');
  }
});

test("manual classification and undo preserve other server fields", async ({ page }, info) => {
  await login(page);
  const id = "tier-" + Date.now();
  const url = "/api/nodes/" + id;
  const read = async () => (await page.request.get(url)).json();
  expect((await page.request.post("/api/nodes", {
    data: { id, name: id, type: "k8s_namespace", meta: { manual: { role: "apps" } } },
  })).ok()).toBeTruthy();
  try {
    await page.goto("/?node=" + id);
    if (info.project.name === "mobile") await page.locator(".sheet-expand").click();
    const section = page.locator(".ns-tier");
    await section.getByText("분류 변경").click();
    await section.locator('input[value="platform"]').check();
    await section.getByRole("button", { name: "저장" }).click();
    await expect(section.getByText("분류 변경")).toBeVisible();
    await expect.poll(async () => (await read()).meta.manual).toMatchObject({ role: "apps", tier: "platform" });
    await page.locator(".sheet-close").click();
    await page.getByTestId("map-undo").click();
    await expect.poll(async () => (await read()).meta.manual).toEqual({ role: "apps" });
    await page.getByTestId("map-redo").click();
    await expect.poll(async () => (await read()).meta.manual).toEqual({ role: "apps", tier: "platform" });
  } finally {
    await page.request.delete(url);
    const rows = await (await page.request.get("/api/nodes/archive/list")).json();
    const row = rows.find(n => n.id === id);
    if (row) await page.request.post("/api/nodes/archive/purge", { data: row });
  }
});

test("long English names keep severity counts visible at 320px and 1080p", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  await page.setViewportSize(mobile ? { width: 320, height: 640 } : { width: 1920, height: 1080 });
  await page.addInitScript(() => {
    localStorage.setItem("sorack-lang", "en");
    localStorage.setItem("sorack-theme", "light");
  });
  const nodes = sample();
  const target = nodes.find(node => node.id === "orders-3");
  target.name = "external-connection-pool-".repeat(5);
  target.status = "warn";
  await page.route("**/api/inventory", r => r.fulfill({ json: { nodes, edges: [] } }));
  await login(page);
  const issues = page.locator(".sorack-branch-issues");
  await expect(issues).toHaveCount(2);
  for (const item of await issues.all()) {
    await expect(item).toBeInViewport({ ratio: 0.98 });
    expect(await item.evaluate(el => {
      const count = el.querySelector("b")!.getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      const text = el.querySelector("span")!;
      return count.width > 0 && count.right < bounds.right && text.scrollWidth <= text.clientWidth;
    })).toBeTruthy();
  }
  await issues.filter({ hasText: "Issues 3" }).click();
  const list = page.locator(".branch-list");
  await expect(list.locator(".svc-row")).toHaveCount(3);
  expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await list.getByRole("button", { name: "Warnings 1" }).click();
  await expect(list.locator(".svc-row")).toHaveCount(1);
  await list.getByRole("button", { name: "All 18" }).click();
  await expect(list.locator(".svc-row")).toHaveCount(18);
  await list.locator(".svc-row").last().click();
  await expect(page.locator(".branch-back")).toBeVisible();
  await page.goBack();
  await expect(list.locator(".svc-row").last()).toBeInViewport();
});
