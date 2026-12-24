import { test, expect, login } from "./fixtures.js";

test("certificate alert merges once, opens settings and keeps paused recovery distinct", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  let stage = "replacement";
  const now = Date.now();
  const notice = () => ({ kind: stage, at: now, remaining: stage === "replacement" ? 6 * 86_400_000 : null });
  await page.route("**/api/alerts?view=bell", route => route.fulfill({ json: [
    { id: "fixture", title: "PostgreSQL", detail: "db-primary", severity: "err", createdAt: new Date(now - 1).toISOString() },
  ] }));
  await page.route("**/api/summary-keys/tls-notice", route => stage === "unknown"
    ? route.fulfill({ status: 503 }) : route.fulfill({ json: { ...notice(), paused: stage === "recovered" } }));
  await page.route("**/api/summary-keys", route => route.fulfill({ json: [], headers: {
    "X-Dorack-Summary-Enabled": "true", "X-Dorack-Summary-Paused": String(stage === "recovered"),
    "X-Dorack-Summary-TLS": stage === "replacement" ? "certificate" : "available",
    "X-Dorack-TLS-Details": JSON.stringify({ host: "summary.example.com", checkedAt: now,
      expiresAt: now + 6 * 86_400_000, lastExpiredAt: null, reason: stage === "replacement" ? "certificate" : null,
      notice: notice() }),
  } }));
  await login(page);
  const bell = page.locator("#alert-bell");
  const row = page.getByTestId("tls-notice");
  await expect(bell.locator(".alert-badge")).toHaveText("2");
  await bell.press("Enter");
  await expect(row).toHaveCount(1);
  await expect(page.locator('[data-alert-group="open"] .alert-row').first()).toContainText("PostgreSQL");
  await expect(row).toContainText("6일");
  await expect(row).not.toContainText("summary.example.com");
  await page.keyboard.press("Escape");
  await expect(bell).toBeFocused();
  await bell.click();
  await row.press("Enter");
  await expect(page).toHaveURL(/settings\/api-keys$/);
  await expect(page.getByTestId("summary-tls-warning")).toBeVisible();
  await expect(page.locator(".sk-cert")).toContainText("summary.example.com");
  stage = "recovered";
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-window")).toHaveCount(0);
  await bell.click();
  await expect(page.locator('[data-alert-group="history"]')).toContainText("긴급 중단");
  await expect(bell.locator(".alert-badge")).toHaveText("1");
  await row.click();
  await expect(page.getByTestId("summary-resume")).toBeVisible();
  await expect(page.locator(".sk h2").first()).toBeFocused();
  await expect(page.locator(".sk-control-dialog")).not.toBeVisible();
  stage = "unknown";
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-window")).toHaveCount(0);
  await bell.click();
  await expect(page.locator(".alerts-list")).toContainText("확인할 수 없습니다");
  await expect(row).toHaveCount(0);
  await expect(page.locator(".alert-row")).toContainText("PostgreSQL");
});
