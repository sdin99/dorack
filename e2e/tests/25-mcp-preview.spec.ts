import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";

function controls(page: Page) {
  const get = (id: string) => page.getByTestId("mcp-" + id);
  const click = (id: string) => get(id).click();
  const scenario = async (index: number) => {
    await click("scenario");
    await page.getByRole("option").nth(index).click();
  };
  const start = async () => {
    await click("new");
    await expect(get("print")).toHaveText(/^[A-F0-9]{8}( [A-F0-9]{8}){7}$/);
    await get("name").fill("Sample");
    await expect(get("next")).toBeDisabled();
    await get("match").check();
    await click("next");
    await expect(get("next")).toBeDisabled();
    await get("node-database").check();
  };
  return { get, click, start, scenario };
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-pc").click();
  await page.getByTestId("ai-demo").click();
  await expect(page.getByTestId("mcp-1")).toBeVisible();
});

test("MCP simulation requires independent consent and never writes permissions", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" || /\/api\/(mcp|summary-keys)/.test(request.url())) {
      writes.push(request.method() + " " + new URL(request.url()).pathname);
    }
  });
  const { get, click, start } = controls(page);
  await start();
  await click("period");
  await page.getByRole("option").last().click();
  await get("custom").fill("2099-01-01T12:30");
  await expect(get("next")).toBeDisabled();
  await click("period");
  await page.getByRole("option").nth(1).click();
  await click("next");
  await expect(get("output").locator("dd")).toHaveText(["1", "0", "0", "0", "0", "0"]);
  await expect(get("output")).not.toContainText("database");
  await get("consent").check();
  await expect(get("approve")).toBeDisabled();
  await get("single").check();
  await expect(get("approve")).toBeDisabled();
  await get("overlap").check();
  await click("approve");
  await click("revoke");
  await page.keyboard.press("Escape");
  await expect(get("revoke")).toBeVisible();
  await click("revoke");
  await click("confirm");
  await expect(get("resume")).toHaveCount(0);
  await expect(get("revoke")).toHaveCount(0);
  await page.locator(".mc > .sk-top button").click();
  await click("stop");
  await click("confirm");
  await expect(get("new")).toBeDisabled();
  await click("1");
  await click("resume");
  await get("consent").check();
  await get("overlap").check();
  await click("approve");
  await expect(get("pause")).toBeVisible();
  await page.locator(".mc > .sk-top button").click();
  await expect(get("stopped")).toHaveText(/1\D+2/);
  await expect(get("new")).toBeDisabled();
  await click("keys");
  await page.locator(".mc-dialog .sk-consent input").check();
  await click("confirm");
  await expect(get("stopped")).toHaveText(/1\D+0/);
  await click("2");
  await expect(get("resume")).toBeVisible();
  expect(writes).toEqual([]);
});

test("unconfirmed stop and stale review cannot silently succeed", async ({ page }) => {
  const { get, click, start, scenario } = controls(page);
  await scenario(2);
  await click("stop");
  await click("confirm");
  await expect(get("stopped")).toHaveCount(0);
  await click("confirm");
  await expect(get("new")).toBeEnabled();
  await scenario(1);
  await start();
  await get("node-worker").check();
  await click("next");
  await get("overlap").check();
  await get("consent").check();
  await click("approve");
  await expect(page.getByRole("alert")).toContainText("database");
  await expect(get("node-database")).toHaveCount(0);
  await click("next");
  await expect(get("consent")).not.toBeChecked();
  await expect(get("single")).not.toBeChecked();
  await expect(get("approve")).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByTestId("settings-discard").click();
  await expect(get("preview")).toHaveCount(0);
});

test("expired requests cannot register and unlocking registration does not resume grants", async ({ page }) => {
  const { get, click, start } = controls(page);
  await click("stop");
  await click("confirm");
  await click("open");
  await expect(get("confirm")).toBeDisabled();
  await page.locator(".mc-dialog .sk-consent input").check();
  await click("confirm");
  await expect(get("new")).toBeEnabled();
  await expect(get("stopped")).toHaveText(/2\D+2/);
  await start();
  await click("next");
  await get("single").check();
  await get("overlap").check();
  await get("consent").check();
  await expect(get("approve")).toBeEnabled();
  await page.clock.setFixedTime(new Date(Date.now() + 11 * 60_000));
  await expect(get("approve")).toBeDisabled();
  await expect(page.locator(".mc [role=alert]")).toBeVisible();
});
