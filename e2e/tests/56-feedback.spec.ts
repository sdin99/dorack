import { existsSync } from "node:fs";
import { test, expect, login } from "./fixtures.js";

for (const [lang, title, suffix] of [["ko", "의견 보내기", "-ko"], ["en", "Send feedback", ""]] as const) {
  test(`feedback goes to GitHub with nothing but the version (${lang})`, async ({ page }) => {
    await page.goto("/");
    await page.evaluate(value => localStorage.setItem("dorack-lang", value), lang);
    await login(page);
    await page.goto("/settings");
    await page.getByRole("button", { name: title }).click();
    const modal = page.getByRole("dialog", { name: title });
    await expect(modal).toBeVisible();

    const links = modal.getByRole("link");
    await expect(links).toHaveCount(4);
    const urls = (await links.evaluateAll(all => all.map(a => {
      if (!(a instanceof HTMLAnchorElement) || a.target !== "_blank" || a.rel !== "noopener noreferrer") throw new Error(a.outerHTML);
      return a.href;
    }))).map(href => new URL(href));
    expect(urls.map(u => u.origin + u.pathname)).toEqual(["issues/new", "issues/new", "discussions", "security/advisories/new"]
      .map(path => "https://github.com/sdin99/dorack/" + path));

    // The version is empty in a build that is not a release.
    const version = (await modal.getByText(/^Dorack \S+$/).allTextContents()).map(text => text.slice(7));
    for (const [i, form] of [[0, "bug"], [1, "idea"]] as const) {
      const file = form + suffix + ".yml";
      expect([...urls[i]!.searchParams]).toEqual([["template", file], ...version.map(v => ["version", v])]);
      const forms = new URL("../../.github/ISSUE_TEMPLATE/", import.meta.url);
      if (existsSync(forms)) expect(existsSync(new URL(file, forms)), file).toBe(true);
    }
    expect(urls[2]!.search + urls[3]!.search).toBe("");

    await page.keyboard.press("Escape");
    await expect(modal).not.toBeVisible();
  });
}
