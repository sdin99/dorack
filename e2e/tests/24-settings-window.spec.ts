import { test, expect, login } from "./fixtures.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

test("settings stays above the same workspace and Back closes one history entry", async ({ page, isMobile }) => {
  await login(page);
  await page.goto("/?view=workspace");
  const open = async () => {
    if (isMobile) await page.locator(".topbar-menu").click();
    await page.locator(".drawer-settings").last().click();
  };
  const modal = page.getByTestId("settings-window");
  await expect(page.locator(".shell")).toBeVisible();
  const shell = await page.locator(".shell").elementHandle();
  await open();
  await expect(modal).toBeVisible();
  const search = page.locator(".settings-search input");
  await search.fill("API");
  await expect(page.locator(".settings-nav-item")).toHaveCount(1);
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await page.getByTestId("settings-account").click();
  const password = page.locator("input[autocomplete=current-password]").first();
  await password.fill("draft-only");
  if (!isMobile) {
    const size = page.getByTestId("settings-size");
    const bounds = await modal.boundingBox();
    await size.click();
    await expect(size).toHaveAttribute("aria-pressed", "true");
    expect((await modal.boundingBox())!.width).toBe(page.viewportSize()!.width);
    await size.click();
    await expect(size).toHaveAttribute("aria-pressed", "false");
    expect((await modal.boundingBox())!.width).toBe(bounds!.width);
    await expect(password).toHaveValue("draft-only");
  }
  await page.goBack();
  await expect(page.getByTestId("settings-discard")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(password).toHaveValue("draft-only");
  await expect(page).toHaveURL(/settings\/account$/);
  await page.keyboard.press("Escape");
  await page.getByTestId("settings-discard").click();
  await expect(modal).toHaveCount(0);
  await expect(page).toHaveURL(/\/\?view=workspace$/);
  expect(await shell!.evaluate(el => el.isConnected)).toBe(true);
  await open();
  if (isMobile) await page.getByTestId("settings-appearance").click();
  else {
    await expect(password).toHaveValue("");
    await page.getByTestId("settings-appearance").click();
  }
  await page.locator(".settings-select").click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(modal).toBeVisible();
  if (isMobile) await page.locator(".settings-tools .settings-mobile").last().click();
  else await page.mouse.click(5, 5);
  await expect(modal).toHaveCount(0);
  await expect(page).toHaveURL(/\/\?view=workspace$/);
});

for (const [lang, root] of [["ko", "https://dorack.dev/ko/docs/"], ["en", "https://dorack.dev/docs/"]]) {
  test(`guide links open the page of the screen in the language of the app (${lang})`, async ({ page, isMobile }) => {
    await page.addInitScript(v => localStorage.setItem("dorack-lang", v), lang);
    await login(page);
    const id = `guide-link-${lang}-${Date.now()}`;
    expect((await page.request.post("/api/nodes", { data: { id, name: id, type: "host" } })).ok()).toBe(true);
    try {
      const opens = async (scope: string, path: string) => {
        const link = page.locator(scope + " .guide-link");
        await expect(link).toHaveCount(1);
        await expect(link).toHaveText(lang === "ko" ? "가이드" : "Guide");
        await expect(link).toHaveAttribute("href", root + path);
        await expect(link).toHaveAttribute("target", "_blank");
        await expect(link).toBeVisible();
      };
      await page.goto("/settings/runbook");
      await opens(".settings-content", "git-sync/");
      await page.goto("/settings/mcp");
      await opens(".settings-content", "ai/");
      if (isMobile) await page.locator(".settings-tools .settings-mobile").first().click();
      await opens(".settings-nav", "");
      await page.goto("/?node=" + id);
      if (isMobile) await page.locator(".sheet-expand").tap();
      await page.locator("[data-tab=monitor]").click();
      await page.locator('[data-check="infra"]').click();
      await opens(".check-settings", "monitoring/");
    } finally { await page.request.delete("/api/nodes/" + id); }
  });
}

test("switching settings keeps a draft until discard is confirmed", async ({ page, isMobile }) => {
  await login(page);
  await page.goto("/settings/api-keys");
  await page.getByTestId("summary-new").click();
  await page.getByTestId("summary-name").fill("example");
  if (isMobile) await page.locator(".settings-tools .settings-mobile").first().click();
  await page.getByTestId("settings-account").click();
  await expect(page.getByTestId("settings-discard")).toBeVisible();
  await page.getByTestId("settings-discard").click();
  await expect(page.locator("input[autocomplete=current-password]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-window")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test("password checks, visibility, clearing and session impact", async ({page}) => {
  await page.addInitScript(()=>localStorage.setItem("dorack-lang","ko"));
  await login(page);
  let requests = 0;
  await page.route("**/api/auth/password", route=>{
    requests++;
    return route.fulfill({status: requests === 1 ? 503 : 200,json:{}});
  });
  await page.goto("/settings/account");
  const panel = page.locator(".settings-account");
  const current = panel.locator("#currentPassword");
  const next = panel.locator("#newPassword");
  const confirm = panel.locator("#confirmPassword");
  const submit = panel.locator('button[type=submit]');
  await expect(panel).toContainText("다른 기기");
  await current.fill("temporary");
  await panel.getByRole("button",{name:"현재 비밀번호 표시",exact:true}).click();
  await expect(current).toHaveAttribute("type","text");
  await panel.getByRole("button",{name:"입력 취소"}).click();
  await expect(current).toHaveAttribute("type","password");
  await expect(current).toHaveValue("");
  await current.fill("temporary");
  await next.fill("short");
  await confirm.fill("short");
  await expect(submit).toBeDisabled();
  await next.fill("sample-only");
  await expect(confirm).toHaveAttribute("aria-invalid","true");
  await expect(submit).toBeDisabled();
  await confirm.fill("sample-only");
  await submit.click();
  await expect(panel.getByRole("alert")).toContainText("연결 상태");
  await submit.click();
  await expect(panel.getByRole("status")).toContainText("변경되었습니다");
  for (const input of [current,next,confirm]) await expect(input).toHaveValue("");
  expect(requests).toBe(2);
});
