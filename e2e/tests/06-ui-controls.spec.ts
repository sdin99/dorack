import { test, expect, login } from "./fixtures.js";
import type { Locator } from "@playwright/test";

async function bounds(locator: Locator) {
  await expect(locator).toBeVisible();
  const rect = await locator.boundingBox();
  if (!rect) throw new Error("Expected a visible control");
  return rect;
}

test("language menu stays anchored and keyboard focus returns to its trigger", async ({ page }) => {
  await page.goto("/");
  const trigger = page.getByRole("combobox");
  const menu = page.getByRole("listbox");
  await trigger.press("ArrowDown");
  const initial = await bounds(trigger);
  const box = await bounds(menu);
  const viewport = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(7);
  expect(box.y).toBeGreaterThanOrEqual(7);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - 7);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 7);
  expect(Math.abs(box.x - initial.x)).toBeLessThan(1);
  const gap = Math.max(box.y - initial.y - initial.height, initial.y - box.y - box.height);
  expect(Math.abs(gap - 8)).toBeLessThan(1);
  await trigger.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  const before = await trigger.innerText();
  await trigger.press("Enter");
  await trigger.press("ArrowDown");
  await trigger.press("Enter");
  await expect(trigger).not.toHaveText(before);
  await expect(trigger).toBeFocused();
  expect((await bounds(trigger)).width).toBe(initial.width);
});

test("settings fields share edges and scope selection does not require issuing a key", async ({ page, isMobile }) => {
  await login(page);
  await page.goto("/settings/appearance");
  const language = await bounds(page.locator(".settings-select"));
  const theme = await bounds(page.locator(".settings-seg"));
  expect(Math.abs(language.x - theme.x)).toBeLessThan(1);
  expect(Math.abs(language.width - theme.width)).toBeLessThan(1);
  expect(Math.abs(language.height - theme.height)).toBeLessThan(1);

  await page.goto("/settings/api-keys");
  if (isMobile) await page.locator(".settings-tools .settings-mobile").first().click();
  await page.getByTestId("legacy-tab").click();
  const name = await bounds(page.getByTestId("apikey-name"));
  const scope = page.getByTestId("apikey-scope");
  const field = await bounds(scope);
  expect(field.x).toBe(name.x);
  expect(field.width).toBe(name.width);
  expect(field.height).toBe(name.height);
  await scope.click();
  await page.getByRole("option", { name: "write", exact: true }).click();
  await expect(scope).toHaveText("write");
  await scope.press("ArrowDown");
  await scope.press("Home");
  await scope.press("Enter");
  await expect(scope).toHaveText("read");
  await expect(page.getByTestId("apikey-create")).toBeDisabled();
});

test("connection menu fits the viewport and confirmation centers both endpoints", async ({ page }) => {
  // A deterministic pair even on a fresh install, without changing inventory.
  const names = ["core-api", "postgres-replica-secondary"];
  const createdAt = "2026-01-01T00:00:00Z";
  const nodes = names.map((name, i) => ({
    id: name, name, parentId: null, type: "vm", status: "unknown", tags: [], meta: {},
    position: { x: i * 380, y: 0 }, createdAt, updatedAt: createdAt,
  }));
  const edges = [{ id: "preview", sourceId: names[0], targetId: names[1], type: "depends", meta: {}, createdAt }];
  await page.route("**/api/inventory", route => route.fulfill({ json: { nodes, edges } }));
  let attemptedDelete = false;
  await page.route("**/api/edges/**", route => {
    if (route.request().method() === "DELETE") attemptedDelete = true;
    return route.abort();
  });
  await login(page);
  const { width, height } = page.viewportSize()!;
  await page.locator('.react-flow__edge[data-id="db-preview"]').dispatchEvent("contextmenu", {
    button: 2, clientX: width - 1, clientY: height - 1,
  });
  const menu = await bounds(page.getByRole("menu"));
  expect(menu.x + menu.width).toBeLessThanOrEqual(width - 7);
  expect(menu.y + menu.height).toBeLessThanOrEqual(height - 7);
  await page.getByRole("menuitem", { name: /Delete connection|연결 삭제/ }).click();
  const dialog = page.getByRole("dialog");
  const endpoints = dialog.locator(".confirm-endpoint");
  await expect(endpoints).toHaveText(names);
  const left = await bounds(endpoints.first());
  const right = await bounds(endpoints.last());
  const arrow = await bounds(dialog.locator(".confirm-relation > svg"));
  const area = await bounds(dialog.locator(".confirm-relation"));
  expect(Math.max(left.y + left.height, right.y + right.height)).toBeLessThanOrEqual(area.y + area.height + 1);
  expect(Math.abs(left.width - right.width)).toBeLessThan(1);
  expect(Math.abs(left.x + right.x + right.width - (2 * arrow.x + arrow.width))).toBeLessThan(1);
  const cancel = dialog.getByRole("button", { name: /cancel|취소/i });
  await expect(cancel).toBeFocused();
  await cancel.press("Enter");
  await expect(dialog).toBeHidden();
  expect(attemptedDelete).toBe(false);
});
