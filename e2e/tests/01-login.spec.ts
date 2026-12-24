import { test, expect, login, expectSignedIn, ADMIN_USER } from "./fixtures.js";

test.describe("login", () => {
  test("rejects a wrong password", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("login-username").fill(ADMIN_USER);
    await page.getByTestId("login-password").fill("definitely-not-the-password");
    await page.getByTestId("login-submit").click();

    await expect(page.getByTestId("login-error")).toBeVisible();
    // And no session was handed out as a side effect.
    expect((await page.request.get("/api/auth/me")).status()).toBe(401);
  });

  // This is also the check that the session cookie is actually accepted, which
  // is not the same as the login request succeeding. Over plain http with
  // DORACK_COOKIE_SECURE at its default (true) the browser drops the
  // Set-Cookie: POST /api/auth/login returns 200 and every request after it
  // is 401. Nothing else in CI would notice, and the screen shows no error.
  test("accepts the right password and keeps the session across a reload", async ({ page }) => {
    await login(page);
    await page.reload();
    await expectSignedIn(page);
  });
});

test("the sign-in screen shows which theme is on and keeps the choice", async ({ page }) => {
  await page.goto("/");
  const light = page.locator(".login-preferences .settings-seg-btn").first();
  const dark = page.locator(".login-preferences .settings-seg-btn").last();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  await light.click();
  await expect(light).toHaveAttribute("aria-pressed", "true");
  await expect(dark).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(light).toHaveAttribute("aria-pressed", "true");
});

test("license details and source offer stay outside the sign-in form", async ({page}) => {
  await page.goto("/");
  await expect(page.getByTestId("login-submit")).toBeVisible();
  await expect(page.locator(".login-card .dorack-legal")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("AGPL-3.0-only", { useInnerText:true });
  await page.locator(".dorack-legal > button").click();
  const modal = page.locator(".legal-dialog");
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("AGPL-3.0-only");
  const link = modal.locator("a[download]");
  expect((await page.request.get((await link.getAttribute("href"))!)).status()).toBe(200);
  await page.keyboard.press("Escape");
  await expect(modal).not.toBeVisible();
  await expect(page.getByTestId("login-submit")).toBeVisible();
});
