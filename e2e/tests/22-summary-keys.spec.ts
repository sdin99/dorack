import { test, expect, login } from "./fixtures.js";

// All data is synthetic. Keep one-time values out of failure artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });

test("preview a fixed selection, issue once and revoke a status summary API key", async ({ page }) => {
  await login(page);
  const name = "summary-e2e-" + Date.now(), keyName = name.padEnd(128, "x");
  const node = await page.request.post("/api/nodes", { data: { id: name, name, type: "host" } });
  expect(node.status()).toBe(201);
  try {
    await page.goto("/settings/api-keys");
    const control = (id: string) => page.getByTestId("summary-" + id);
    await control("new").click();
    await control("name").fill(keyName);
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
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-discard")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(control("secret")).toBeVisible();
    await control("done").click();
    await expect(control("secret")).toHaveCount(0);
    // A full-length name must be readable before selecting the key, even without spaces.
    const row = control("row").filter({ hasText: keyName }), title = row.locator("strong");
    await expect(title).toHaveText(keyName);
    await expect.poll(() => title.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getClientRects().length > 1 && element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1;
    }), "the entire name wraps inside its column").toBe(true);
    await row.click();
    await expect(control("activity").locator(".sk-entry")).toHaveCount(1);
    if (process.env.SUMMARY_TEST === "disposable") {
      await control("allow").click();
      await expect(control("output")).toContainText('"unmonitored": 1');
      await expect(control("output")).not.toContainText(name);
      await expect(control("allow-confirm")).toBeDisabled();
      await control("allow-consent").focus();
      await page.keyboard.press("Space");
      await expect(control("allow-confirm")).toBeEnabled();
      // A failed refresh after the mutation must not look like an access denial.
      await page.route("**/api/summary-keys", route => route.fulfill({ status: 503 }));
      await control("allow-confirm").press("Enter");
      await expect(page.locator(".sk-note [role=alert]")).toBeVisible();
      await expect(control("allow")).toHaveCount(0);
      await page.unroute("**/api/summary-keys");
      await page.locator(".sk-note [role=alert] button").click();
      await expect(control("access-state")).toHaveClass(/sk-permitted/);
      await expect(control("allow")).toHaveCount(0);
      await control("filter-management").click();
      await expect(control("activity").locator(".sk-entry")).toHaveCount(2);
      await control("filter-allowed").click();
      await expect(page.locator(".sk-log [role=status]")).toBeVisible();
      await expect(control("activity")).toHaveCount(0);
      await control("filter-all").click();
      await expect(control("activity").locator(".sk-entry")).toHaveCount(2);
      await expect(control("secret")).toHaveCount(0);
      await page.goto("/settings/api-keys");
      await control("pause").click();
      await page.keyboard.press("Escape");
      await expect(control("pause")).toBeFocused();
      await control("pause").click();
      await control("control-confirm").click();
      await expect(control("resume")).toBeVisible();
      await page.reload();
      await control("resume").click();
      await expect(control("resume-list")).toContainText(keyName);
      await expect(control("control-confirm")).toBeDisabled();
      await control("resume-consent").check();
      await control("control-confirm").click();
      await expect(control("pause")).toBeVisible();
      await row.click();
      await expect(control("access-state")).toHaveClass(/sk-permitted/);
    }
    await control("existing-preview").click();
    await expect(control("output")).toBeVisible();
    await control("revoke").click();
    await page.keyboard.press("Escape");
    await expect(control("revoke")).toBeFocused();
    await control("revoke").click();
    await control("confirm-revoke").click();
    await row.click();
    await expect(control("existing-preview")).toHaveCount(0);
    await expect(control("allow")).toHaveCount(0);
    await expect(control("revoke")).toHaveCount(0);
    await expect(control("secret")).toHaveCount(0);
  } finally {
    await page.request.delete("/api/nodes/" + name);
  }
});
