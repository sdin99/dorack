import { test, expect, login } from "./fixtures.js";

test("management accepts only sessions and never issues general API keys", async ({ page }) => {
  await login(page);
  await page.goto("/settings/api-keys");
  await expect(page.getByTestId("summary-new")).toBeEnabled();
  await expect(page.getByTestId("legacy-tab")).toHaveCount(0);
  await expect(page.getByTestId("apikey-create")).toHaveCount(0);
  const api = page.request;
  expect((await api.get("/api/keys")).status()).toBe(404);
  expect((await api.post("/api/keys", { data: { name: "test", scope: "write" } })).status()).toBe(404);
  expect((await api.delete("/api/keys/example")).status()).toBe(404);
  for (const prefix of ["sorack_key_", "sorack_pat_"]) {
    const headers = { authorization: "Bearer " + prefix + "retired" };
    // Even when the request carries a valid browser cookie, no fallback.
    expect((await api.get("/api/inventory", { headers })).status()).toBe(401);
    expect((await api.post("/api/nodes", { headers, data: {} })).status()).toBe(401);
  }
  expect((await api.get("/api/inventory")).ok()).toBeTruthy();
});
