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

for (const [locale, lang, name, label, report, own] of [
  ["de-DE", "de", "Deutsch (Beta)", "Sprache", "Übersetzungsfehler melden", ""],
  // Their characters are not in the font of the app.
  ["ja-JP", "ja", "日本語 (Beta)", "言語", "不自然な表現を報告", "fonts of the device"],
  ["zh-CN", "zh-CN", "简体中文 (Beta)", "语言", "反馈翻译问题", "fonts of the device"],
]) test.describe("in a browser in " + locale, () => {
  test.use({ locale });
  test("a beta language is used only when it is chosen", async ({ page }) => {
    await login(page);
    await page.goto("/settings/appearance");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.getByRole("combobox", { name: "language" }).click();
    await page.getByRole("option", { name }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await expect(page.getByRole("link", { name: report })).toHaveAttribute("href", /\/issues\/new\?template=bug\.yml/);
    expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily.includes("Pretendard"))).toBe(!own);

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await expect(page.getByRole("combobox", { name: label })).toHaveText(name);

    // The name fits under the login as well.
    await page.context().clearCookies();
    await page.goto("/");
    const chosen = page.locator(".login-preferences .sd-dropdown-label");
    await expect(chosen).toHaveText(name);
    expect(await chosen.evaluate(label => label.scrollWidth - label.clientWidth)).toBe(0);
  });
});
