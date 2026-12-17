import { test, expect, login } from "./fixtures.js";

// All data is synthetic. Keep one-time values out of failure artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });

test("preview a fixed selection, issue once and revoke a restricted key", async ({ page }) => {
  await login(page);
  const name = "summary-e2e-" + Date.now();
  const node = await page.request.post("/api/nodes", { data: { id: name, name, type: "host" } });
  expect(node.status()).toBe(201);
  try {
    await page.goto("/settings/api-keys");
    const control = (id: string) => page.getByTestId("summary-" + id);
    await control("new").click();
    await control("name").fill(name);
    await expect(control("review")).toBeDisabled();
    await control("duration").click();
    await page.getByRole("option").last().click();
    await expect(control("expiry")).toBeVisible();
    const local = new Date(Date.now() + 86400000);
    const value = new Date(local.getTime() - local.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    await control("expiry").fill(value);
    await page.locator(".sk-option").filter({ hasText: name }).getByRole("checkbox").check();
    await control("review").click();
    await expect(control("output")).toContainText('"unmonitored": 1');
    await expect(control("output")).not.toContainText(name);
    await expect(control("issue")).toBeDisabled();
    await control("consent").check();
    await control("issue").click();
    await expect(control("secret")).toBeVisible();
    await control("done").click();
    await expect(control("secret")).toHaveCount(0);
    await control("row").filter({ hasText: name }).click();
    await control("existing-preview").click();
    await expect(control("output")).toBeVisible();
    await control("revoke").click();
    await page.keyboard.press("Escape");
    await expect(control("revoke")).toBeFocused();
    await control("revoke").click();
    await control("confirm-revoke").click();
    await control("row").filter({ hasText: name }).click();
    await expect(control("existing-preview")).toHaveCount(0);
    await expect(control("revoke")).toHaveCount(0);
    await expect(control("secret")).toHaveCount(0);
  } finally {
    await page.request.delete("/api/nodes/" + name);
  }
});
