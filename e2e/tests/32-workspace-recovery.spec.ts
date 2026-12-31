import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

const nodes = ["primary", "replica"].map(id => ({
  id, uid: "fixture-" + id, name: id, type: "vm", status: "unknown", tags: [], meta: {},
}));
const inventory = { nodes, edges: [{ id: "test-edge", sourceId: "primary", targetId: "replica", type: "depends", meta: {} }] };
const invPath = "**/api/inventory";
const notices = "**/api/alerts?view=bell";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});

async function openDetail(page: Page, mobile: boolean) {
  await page.route(invPath, route => route.fulfill({ json: inventory }));
  await page.goto("/");
  if (mobile) await page.locator(".topbar-menu").click();
  await page.locator(".tree-row").filter({ hasText: "primary" }).click();
  if (mobile) await page.locator(".sheet-expand").click();
  await expect(page.locator(".sheet-tabs")).toBeVisible();
}

test("failed queries cannot claim zero nodes or alerts and retry independently", async ({ page }) => {
  let down = true;
  await page.route(invPath, route => route.fulfill(down ? { status: 503 } : { json: inventory }));
  await page.route(notices, route => route.fulfill(down ? { status: 503 } : { json: [] }));
  await page.route("**/api/summary-keys/tls-notice", route => route.fulfill({ json: {
    kind: "replacement", at: Date.now(), remaining: 3600000, paused: false,
  } }));
  await page.reload();
  const map = page.locator(".map-workspace");
  const status = map.getByTestId("inventory-notice");
  await expect(status).toContainText("불러오지 못했습니다");
  await expect(page.getByTestId("map-empty")).toHaveCount(0);
  await expect(page.locator(".drawer-tree-empty")).toHaveCount(0);
  await expect(map.locator(".map-count")).toHaveCount(0);
  await page.locator("#alert-bell").click();
  const alert = page.getByTestId("alerts-notice");
  await expect(alert).toContainText("일반 알림");
  await expect(page.getByTestId("tls-notice")).toBeVisible();
  await expect(page.locator(".alerts-list")).not.toContainText("알림이 없습니다");
  down = false;
  await alert.getByRole("button").click();
  await expect(alert).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".alerts-list")).toHaveCount(0);
  await status.getByRole("button").click();
  await expect(map.locator('.react-flow__node[data-id="primary"]')).toBeVisible();
  await expect(status).toHaveCount(0);
});

test("a failed refresh keeps the last good map with a timestamp", async ({ page }) => {
  let down = false;
  await page.route(invPath, route => route.fulfill(down ? { status: 503 } : { json: inventory }));
  await page.reload();
  const node = page.locator('.react-flow__node[data-id="primary"]');
  await expect(node).toBeVisible();
  down = true;
  const status = page.locator(".map-workspace").getByTestId("inventory-notice");
  await expect(status).toContainText("마지막", { timeout: 15000 });
  await expect(node).toBeVisible();
  down = false;
  await status.getByRole("button").click();
  await expect(status).toHaveCount(0);
});

test("leaving a changed connection keeps the draft until explicit discard", async ({ page, isMobile }) => {
  await openDetail(page, isMobile);
  await page.locator("[data-tab=links]").click();
  await page.locator(".cx-edit").click();
  await page.locator(".cx-reverse").click();
  const dialog = page.locator(".confirm-card");
  const pair = page.locator(".cx-pair b");
  await expect(pair).toHaveText(["replica", "primary"]);
  for (const exit of [
    () => page.locator("[data-tab=docs]").click(),
    () => page.locator(".sheet-close").click(),
    () => page.goBack(),
    ...(!isMobile ? [() => page.locator(".tree-row").filter({ hasText: "replica" }).click()] : []),
  ]) {
    await exit();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "취소" }).click();
    await expect(page).toHaveURL(/node=primary/);
    await expect(pair).toHaveText(["replica", "primary"]);
  }
  await page.locator("[data-tab=docs]").click();
  await dialog.getByRole("button", { name: "버리기" }).click();
  await expect(page.locator("[data-tab=docs]")).toHaveAttribute("aria-pressed", "true");
  await page.locator("[data-tab=links]").click();
  await page.locator(".cx-edit").click();
  await expect(pair).toHaveText(["primary", "replica"]);
  await page.locator(".sheet-close").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".sheet-head")).toHaveCount(0);
});

test("browser notes preserve a failed draft and retry without losing legacy notes", async ({ page, isMobile }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === "dorack-overrides-v1" && sessionStorage.getItem("quota")) throw new DOMException("Full", "QuotaExceededError");
      original.call(this, key, value);
    };
  });
  await page.evaluate(() => {
    localStorage.setItem("dorack-overrides-v1", JSON.stringify({ primary: { description: "legacy" } }));
    sessionStorage.setItem("quota", "1");
  });
  await openDetail(page, isMobile);
  const note = page.locator(".node-note");
  await expect(note).toContainText("이 브라우저에만 저장");
  await note.getByRole("button", { name: "legacy" }).press("Enter");
  await note.getByRole("textbox").fill("hold this draft");
  await note.getByRole("button", { name: "저장" }).click();
  await expect(note.getByRole("alert")).toBeVisible();
  await expect(note.getByRole("button", { name: "복사" })).toBeVisible();
  await page.locator("[data-tab=links]").click();
  await page.locator(".confirm-card").getByRole("button", { name: "취소" }).click();
  await expect(note.getByRole("textbox")).toHaveValue("hold this draft");
  await page.evaluate(() => sessionStorage.removeItem("quota"));
  await note.getByRole("button", { name: "다시 시도" }).click();
  await expect(note.getByRole("textbox")).toHaveCount(0);
  await page.reload();
  if (isMobile) await page.locator(".sheet-expand").click();
  await expect(note).toContainText("hold this draft");
});

test("notes and favorites saved before the rename are still there", async ({ page, isMobile }) => {
  await page.evaluate(() => {
    for (const key of ["dorack-overrides-v1", "dorack-favorites-v1"]) localStorage.removeItem(key);
    localStorage.setItem("sorack-overrides-v1", JSON.stringify({ primary: { description: "from before" } }));
    localStorage.setItem("sorack-favorites-v1", JSON.stringify(["primary"]));
    localStorage.setItem("sorack-lang", "en");
  });
  await openDetail(page, isMobile);
  await expect(page.locator(".node-note")).toContainText("from before");
  // Copied once. A newer value under the new name is never overwritten.
  await page.reload();
  const saved = await page.evaluate(() => {
    localStorage.setItem("dorack-overrides-v1", "{}");
    return [localStorage.getItem("dorack-favorites-v1"), localStorage.getItem("dorack-lang")];
  });
  expect(saved).toEqual(['["primary"]', "ko"]);
  await page.reload();
  expect(await page.evaluate(() => localStorage.getItem("dorack-overrides-v1"))).toBe("{}");
});

test("child draft survives Back and does not write before confirmation", async ({ page, isMobile }) => {
  await openDetail(page, isMobile);
  const writes: unknown[] = [];
  await page.route("**/api/topology/changes", async route => {
    writes.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: "changed" } });
  });
  await page.locator(".sheet-kebab").click();
  await page.getByText("하위 노드 추가", { exact: true }).first().click();
  const name = page.getByTestId("create-name");
  await expect(page.getByTestId("create-parent")).toContainText("primary");
  await name.fill("새 서버");
  await expect(page.getByTestId("create-auto-id")).toHaveText("sae-seobeo");
  await page.getByRole("button", { name: "다른 유형" }).click();
  await page.locator("#create-node").getByRole("radio", { name: "가상 머신" }).check();
  await page.getByRole("button", { name: "ID 변경" }).click();
  await expect(page.locator("#create-id")).toHaveValue("sae-seobeo");
  await page.locator("#create-id").fill("replica");
  await expect(page.getByTestId("create-submit")).toBeDisabled();
  await page.locator("#create-id").fill("new-worker");
  await page.goBack();
  await expect(page.getByTestId("create-discard")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(name).toHaveValue("새 서버");
  expect(writes).toHaveLength(0);
  await page.getByTestId("create-submit").click();
  await expect(page.locator("#create-node [role=alert]")).toBeVisible();
  await expect(name).toHaveValue("새 서버");
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ node: { type: "vm", id: "new-worker", name: "새 서버", parentId: "primary" } });
  await page.keyboard.press("Escape");
  await page.getByTestId("create-discard").click();
  await expect(page.locator(".sheet-head-name")).toHaveText("primary");
});
