import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";

// Nothing here runs in a Kubernetes cluster, so what its check would have read
// is added to the answers of the api. Everything else is the real app.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});
// Inventory refreshes can still be reading their response when the test ends.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});
const shot = (page: Page, name: string) => process.env.SHOTS
  ? page.screenshot({ path: `${process.env.SHOTS}/46-${name}-${test.info().project.name}.png` }) : undefined;
const form = (page: Page) => page.locator("#create-node");
const row = (page: Page, label: string) => page.locator(".spec")
  .filter({ has: page.locator(".spec-k", { hasText: new RegExp("^" + label + "$") }) }).locator(".spec-v");

async function read(page: Page, readings: Record<string, Record<string, unknown>>) {
  await page.route("**/api/inventory", async route => {
    const response = await route.fetch(), body = await response.json();
    for (const node of body.nodes) if (readings[node.id]) node.meta.observed = { ...node.meta.observed, ...readings[node.id] };
    await route.fulfill({ response, json: body });
  });
}
async function openCheck(page: Page) {
  await page.locator(".node-monitor-summary").click();
  await page.locator('[data-check="infra"]').click();
}
async function add(page: Page, id: string, isMobile: boolean) {
  await page.goto("/?node=" + id);
  await expect(page.locator(".sheet-head-name")).toBeVisible();
  if (isMobile) await page.locator(".topbar").getByRole("button", { name: "메뉴" }).tap();
  await page.locator(".drawer-head").getByRole("button", { name: "노드 추가" }).click();
  await form(page).getByRole("radio", { name: "DB 클러스터" }).check();
}

test("a database cluster found in a namespace is picked, and checked from the start", async ({ page, isMobile }) => {
  const api = page.request, u = "-" + Date.now().toString(36), shop = "shop" + u, orders = "orders" + u, stock = "stock" + u;
  const found = (name: string, ready: number) => ({ name, operator: "cnpg", engine: "PostgreSQL 18.1", ready, instances: 3 });
  const made: string[] = [];
  // The node may be called something else than the namespace it stands for.
  expect((await api.post("/api/nodes", { data: { id: shop, name: "Shop", type: "k8s_namespace", meta: { probe: { type: "k8s", namespace: shop } } } })).ok()).toBe(true);
  made.push(shop);
  try {
    await read(page, { [shop]: { k8s: { databases: { observed: true, items: [found(orders, 3), found(stock, 2)] } } } });
    await add(page, shop, isMobile);
    await expect(page.getByTestId("create-note")).toContainText("쿠버네티스 오퍼레이터가 관리하는 DB");
    const list = page.getByRole("radiogroup", { name: "찾은 DB 클러스터" });
    await expect(list.locator("label")).toHaveText([orders + "PostgreSQL 18.1 · 3/3", stock + "PostgreSQL 18.1 · 2/3"]);
    await expect(form(page)).toContainText("추가하면 바로 상태를 검사합니다.");
    expect(await form(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await list.getByRole("radio").nth(1).check();
    await shot(page, "add");
    await page.getByTestId("create-submit").click();
    await expect(page.locator(".sheet-head-name")).toHaveText(stock);
    made.unshift(stock);
    expect(await (await api.get("/api/nodes/" + stock)).json()).toMatchObject({ type: "k8s_database", parentId: shop,
      meta: { probe: { type: "k8s", namespace: shop, cnpg: stock } } });

    // Once it is on the map it is not offered again. Any other can be typed.
    await add(page, shop, isMobile);
    await expect(list.locator("label")).toHaveCount(1);
    await page.getByRole("button", { name: "직접 입력" }).click();
    await page.getByTestId("create-name").fill(orders);
    await expect(form(page)).toContainText("모니터링은 추가한 뒤");
    await page.getByTestId("create-submit").click();
    await expect(page.locator(".sheet-head-name")).toHaveText(orders);
    made.unshift(orders);
    expect((await (await api.get("/api/nodes/" + orders)).json()).meta.probe).toBeUndefined();

    // Its check starts with the namespace it is in and its own name. The
    // drawer of a node that was just added is open already, on a phone too.
    await openCheck(page);
    const panel = page.locator(".check-settings");
    await panel.getByRole("switch", { name: "상태 검사 사용" }).click();
    await expect(panel.getByLabel("네임스페이스")).toHaveValue(shop);
    const object = panel.getByLabel("DB 클러스터 이름"), save = panel.locator("footer .nf-btn--primary");
    await expect(object).toHaveValue(orders);
    await shot(page, "check");
    await object.fill("");
    await expect(save).toBeDisabled();
    await object.fill("orders/../../secrets");
    await expect(save).toBeDisabled();
    await object.fill("orders-main");
    await save.click();
    await expect(panel).toHaveCount(0);
    expect((await (await api.get("/api/nodes/" + orders)).json()).meta.probe).toEqual({ type: "k8s", namespace: shop, cnpg: "orders-main" });
  } finally {
    for (const id of made) await api.delete("/api/nodes/" + id);
  }
});

test("without permission to look, the window says so and a name can be typed", async ({ page, isMobile }) => {
  const id = "ns-" + Date.now().toString(36);
  expect((await page.request.post("/api/nodes", { data: { id, name: id, type: "k8s_namespace" } })).ok()).toBe(true);
  try {
    await read(page, { [id]: { k8s: { databases: { observed: false, reason: "forbidden" } } } });
    await add(page, id, isMobile);
    await expect(page.getByTestId("create-note")).toContainText("읽기 권한을 추가해야 합니다");
    await expect(page.getByTestId("create-note").getByRole("link")).toHaveAttribute("href", "https://dorack.dev/ko/docs/adapters/");
    await expect(page.getByTestId("create-name")).toBeVisible();
  } finally {
    await page.request.delete("/api/nodes/" + id);
  }
});

test("the overview has backups only where the operator makes them", async ({ page, isMobile }) => {
  const api = page.request, u = "-" + Date.now().toString(36), a = "orders" + u, b = "notes" + u;
  const at = new Date().toISOString(), base = { engine: "PostgreSQL 18.1", operator: "CloudNativePG", primary: "main-1", storage: "20Gi (WAL 5Gi)" };
  for (const id of [a, b]) expect((await api.post("/api/nodes", { data: { id, name: id, type: "k8s_database",
    meta: { probe: { type: "k8s", namespace: "shop", cnpg: id } } } })).ok()).toBe(true);
  try {
    await read(page, {
      [a]: { ...base, instances: "2 / 3", backup: ["Barman Cloud plugin", "Volume snapshot"], lastBackup: "2026-12-24T03:00:00Z", failedBackup: "2026-12-25T03:00:00Z",
        archiving: "working", health: { status: "warn", source: "k8s", latencyMs: 9, lastCheckedAt: at, message: "2/3 instances ready · Failing over · last backup failed" } },
      [b]: { ...base, instances: "1 / 1" },
    });
    const open = async (id: string) => {
      await page.goto("/?node=" + id);
      if (isMobile) await page.locator(".sheet-expand").tap();
      await expect(row(page, "엔진")).toHaveText("PostgreSQL 18.1");
    };
    await open(a);
    await expect(row(page, "인스턴스")).toHaveText("2 / 3");
    await expect(row(page, "백업 방식")).toHaveText("Barman Cloud 플러그인, 볼륨 스냅샷");
    await expect(row(page, "최근 백업 성공")).toContainText(/2026\. 12\. 2\d\. 오/);
    await expect(row(page, "최근 백업 실패")).toContainText(/2026\. 12\. 2\d\. 오/);
    await expect(row(page, "WAL 아카이빙")).toHaveText("정상");
    await expect(page.locator(`.react-flow__node[data-id="${a}"] .dorack-node-software`)).toHaveText("PostgreSQL 18.1");
    await expect(page.locator(`.react-flow__node[data-id="${a}"] .dorack-node-icon`)).toHaveAttribute("data-icon-kind", "db");
    await shot(page, "overview");

    await open(b);
    await expect(row(page, "인스턴스")).toHaveText("1 / 1");
    for (const label of ["백업 방식", "최근 백업 성공", "최근 백업 실패", "WAL 아카이빙"]) await expect(row(page, label)).toHaveCount(0);
  } finally {
    for (const id of [a, b]) await api.delete("/api/nodes/" + id);
  }
});

test("one Service or CronJob can be checked, and the whole namespace still can", async ({ page, isMobile }) => {
  const api = page.request, u = "-" + Date.now().toString(36), ns = "apps" + u, job = "backup" + u;
  expect((await api.post("/api/nodes", { data: { id: ns, name: ns, type: "k8s_namespace" } })).ok()).toBe(true);
  // As one was saved before a name could be entered.
  expect((await api.post("/api/nodes", { data: { id: job, name: job, type: "k8s_cronjob", parentId: ns, meta: { probe: { type: "k8s", namespace: "old" } } } })).ok()).toBe(true);
  try {
    await page.goto("/?node=" + job);
    if (isMobile) await page.locator(".sheet-expand").tap();
    await openCheck(page);
    const panel = page.locator(".check-settings"), name = panel.getByLabel("크론잡 이름"), save = panel.locator("footer .nf-btn--primary");
    await expect(panel.getByLabel("네임스페이스")).toHaveValue("old");
    await expect(name).toHaveValue("");
    await expect(panel).toContainText("이름을 비워 두면 네임스페이스 전체를 검사합니다.");
    await name.fill("db-backup");
    await save.click();
    // A new target drops the old reading. If there is one by now, it asks first.
    const confirm = panel.getByRole("button", { name: "기록 삭제 후 저장" });
    await expect(async () => {
      if (await confirm.isVisible()) await confirm.click();
      await expect(panel).toHaveCount(0, { timeout: 500 });
    }).toPass();
    expect((await (await api.get("/api/nodes/" + job)).json()).meta.probe).toMatchObject({ type: "k8s", namespace: "old", cronjob: "db-backup" });
  } finally {
    for (const id of [job, ns]) await api.delete("/api/nodes/" + id);
  }
});
