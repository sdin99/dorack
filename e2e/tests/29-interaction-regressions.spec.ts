import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
  await login(page);
});

test("background shortcuts and offscreen inventory cannot create nodes", async ({ page, isMobile }) => {
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && /\/api\/(nodes|topology\/changes)(?:[/?]|$)/.test(request.url())) {
      writes.push(request.url());
    }
  });
  await page.locator("#alert-bell").click();
  await page.keyboard.press("n");
  await page.keyboard.press("Control+k");
  await expect(page.locator(".fs-overlay--alerts")).toBeVisible();
  await expect(page.locator(".filter-bar-input, .fs-overlay--search")).toHaveCount(0);
  await page.keyboard.press("Escape");
  if (isMobile) {
    const menu = page.locator(".topbar-menu");
    const drawer = page.locator("aside.drawer");
    await expect(drawer).toHaveAttribute("inert", "");
    await menu.click();
    await expect(drawer.locator(":focus")).toHaveCount(1);
    await drawer.locator(".drawer-settings").last().focus();
    await page.keyboard.press("Tab");
    await expect(drawer.locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    for (let i = 0; i < 9; i++) {
      await page.keyboard.press("Tab");
      await expect(drawer.locator(":focus")).toHaveCount(0);
    }
  }
  expect(writes).toEqual([]);
});

test("new runbook protects a draft on backdrop, Escape and Back", async ({ page }) => {
  await page.getByTestId("topbar-runbooks").click();
  await page.getByTestId("runbook-new").first().click();
  const title = page.getByTestId("runbook-title");
  const discard = page.getByTestId("runbook-discard");
  await title.fill("Keep this title");
  await page.goBack();
  await expect(discard).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(discard).toBeHidden();
  await expect(title).toHaveValue("Keep this title");
  await expect(page).toHaveURL(/\/runbooks$/);
  await page.mouse.click(2, 2);
  await discard.click();
  await expect(title).toBeHidden();
  await page.getByTestId("runbook-new").first().click();
  await page.getByTestId("template-sop").click();
  await page.keyboard.press("Escape");
  await discard.click();
  await expect(title).toBeHidden();
});

test("reader dismisses one layer without leaving the document", async ({ page, isMobile }) => {
  const response = await page.request.post("/api/runbooks", { data: {
    title: "Reading position", markdown: "## First\n\n" + "details\n\n".repeat(60) + "## Second"
  } });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  await page.goto("/runbooks");
  await page.getByTestId("runbook-item-" + id).click();
  await expect(page.getByTestId("runbook-reader")).toBeVisible();
  const dialog = page.locator("dialog[open]");
  const url = page.url();
  if (isMobile) {
    const toc = page.locator(".rw-mobile button").first();
    const scroll = page.locator(".rw-scroll");
    await scroll.evaluate(el => { el.scrollTop = 165; });
    await toc.tap();
    await dialog.click({ position: { x: 7, y: 24 } });
    await expect(dialog).toBeVisible();
    await page.touchscreen.tap(10, 10);
    await expect(dialog).toBeHidden();
    await expect(toc).toBeFocused();
    await expect(scroll).toHaveJSProperty("scrollTop", 165);
    await scroll.evaluate(el => { el.scrollTop = 465; });
    await toc.tap();
    await expect(dialog).toBeVisible();
    await page.goBack();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(url);
    await expect(scroll).toHaveJSProperty("scrollTop", 465);
    await toc.tap();
    await dialog.locator("nav button").last().tap();
    await expect(dialog).toBeHidden();
    await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(465);
    await scroll.evaluate(el => { el.scrollTop = 0; });
  }
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/versions", async route => { await wait; await route.continue(); });
  await page.getByTestId("runbook-versions").click();
  await expect(page.getByTestId("version-dialog")).toHaveAttribute("aria-busy", "true");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  release();
  await expect(page).toHaveURL(url);
  await page.request.delete("/api/runbooks/" + id);
});

test("search presents translated runbook metadata without an irrelevant SOP status", async ({ page, isMobile }) => {
  const docs = ["task", "sop"].map((category, index) => ({
    id: "qa-" + index, title: "운영 점검 " + index, summary: "", markdown: "", category,
    status: "planned", nodeRefs: [], meta: {}, updatedAt: new Date().toISOString(),
  }));
  await page.route("**/api/runbooks", route => route.fulfill({ json: docs }));
  await page.goto("/");
  await page.locator(".topbar-search").click();
  await page.locator(isMobile ? ".search-input" : ".filter-bar-input").fill("운영 점검");
  await expect(page.locator(isMobile ? ".search-row-sub" : ".filter-bar-runbook-sub"))
    .toHaveText(["작업 · 계획됨", "운영 절차"]);
});
