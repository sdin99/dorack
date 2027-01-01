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
  // Past Japanese to Korean. Only the long Japanese name makes the menu wider.
  await trigger.press("ArrowDown");
  await trigger.press("ArrowDown");
  await trigger.press("Enter");
  await expect(trigger).not.toHaveText(before);
  await expect(trigger).toHaveText("한국어");
  await expect(trigger).toBeFocused();
  expect((await bounds(trigger)).width).toBe(initial.width);
});

test("settings fields share edges and selecting a lifetime does not issue a key", async ({ page }) => {
  await login(page);
  await page.goto("/settings/appearance");
  const language = await bounds(page.locator(".settings-select"));
  const theme = await bounds(page.locator(".settings-seg"));
  expect(Math.abs(language.x - theme.x)).toBeLessThan(1);
  expect(Math.abs(language.width - theme.width)).toBeLessThan(1);
  expect(Math.abs(language.height - theme.height)).toBeLessThan(1);

  await page.goto("/settings/api-keys");
  await page.getByTestId("summary-new").click();
  const field = page.getByTestId("summary-duration");
  const initial = await field.innerText();
  await field.click();
  await page.getByRole("option").last().click();
  await expect(field).not.toHaveText(initial);
  await expect(page.getByTestId("summary-expiry")).toBeVisible();
  await field.press("ArrowDown");
  await field.press("Home");
  await field.press("Enter");
  await expect(page.getByTestId("summary-expiry")).toHaveCount(0);
  await expect(page.getByTestId("summary-review")).toBeDisabled();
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
