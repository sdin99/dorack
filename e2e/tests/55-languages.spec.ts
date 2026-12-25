import { test, expect, login } from "./fixtures.js";

const texts = "**/assets/common-*.js";

test("only the chosen language is loaded, and another one when it is picked", async ({ page }) => {
  const loaded: string[] = [];
  page.on("request", request => { if (/\/assets\/common-[^/]+\.js$/.test(request.url())) loaded.push(request.url()); });
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("dorack-lang", "ko"));
  loaded.length = 0;
  await login(page);
  await page.goto("/settings/appearance");
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  expect(new Set(loaded).size).toBe(1);

  await page.getByRole("combobox", { name: "언어" }).click();
  await page.getByRole("option", { name: "English" }).click();
  await expect(page.getByRole("combobox", { name: "language" })).toHaveText(/English/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(new Set(loaded).size).toBe(2);

  loaded.length = 0;
  await page.reload();
  await expect(page.getByRole("combobox", { name: "language" })).toBeVisible();
  expect(new Set(loaded).size).toBe(1);
});

test("a page that is older than the server opens anew with the picked language", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  await page.goto("/settings/appearance");
  await page.getByRole("combobox", { name: "언어" }).click();
  // After an update the file has another name.
  let gone = 0;
  await page.route(texts, route => gone++ ? route.continue() : route.fulfill({ status: 404, body: "" }));
  await page.getByRole("option", { name: "English" }).click();
  await expect(page.getByRole("combobox", { name: "language" })).toHaveText(/English/);
  await expect(page.getByTestId("settings-window")).toBeVisible();
  expect(gone).toBe(2);
});
