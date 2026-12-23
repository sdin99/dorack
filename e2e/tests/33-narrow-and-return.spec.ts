import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
  await login(page);
});

const stamp = (project: string) => project + "-" + Date.now();
async function post(page: Page, path: string, data: object) {
  const result = await page.request.post("/api/" + path, { data });
  expect(result.ok(), path).toBeTruthy();
  return result.json();
}
async function openArchive(page: Page, mobile: boolean) {
  if (mobile) await page.locator("button.topbar-menu").click();
  await page.getByTestId("open-archive").click();
}

test("document info stays reachable beside a long runbook title", async ({ page }, info) => {
  const titles = [
    "운영 데이터베이스 장애 조치와 복구 이후 점검 절차를 정리한 아주 긴 한국어 런북 제목입니다 다시 확인하세요",
    "Failover and recovery checklist for the primary database cluster including every follow-up verification",
    "https://runbooks.example.com/operations/database/failover/primary-to-replica/checklist-with-long-path",
  ];
  const original = page.viewportSize()!;
  for (const title of titles) {
    const book = await post(page, "runbooks", { title: title + " " + stamp(info.project.name), nodeRefs: [], markdown: "x" });
    try {
      await page.setViewportSize({ width: 320, height: 740 });
      await page.goto("/runbooks/" + book.id);
      await page.getByTestId("runbook-edit").click();
      const button = page.getByTestId("runbook-info");
      const head = page.locator(".rw-edit-head");
      const field = head.locator(".rw-edit-title textarea");
      for (const open of [false, true]) {
        if (open) await button.click();
        await expect(button).toHaveAttribute("aria-expanded", String(open));
        for (const width of [320, 360, 390]) {
          await page.setViewportSize({ width, height: 740 });
          await expect.poll(() => button.evaluate(el => {
            const box = el.getBoundingClientRect();
            return box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
          })).toBe(true);
          expect(await head.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
          // The whole title is readable while editing, not only its first line.
          if (open) await expect.poll(() => field.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
        }
      }
      await expect(field).toHaveValue(book.title);
    } finally {
      await page.setViewportSize(original);
      await page.request.delete("/api/runbooks/" + book.id);
    }
  }
});

test("archive opens the exact runbook and returns to the same entry", async ({ page, isMobile }, info) => {
  const id = "return-" + stamp(info.project.name);
  await post(page, "nodes", { id, type: "vm", name: id });
  const title = "같은 제목 " + id;
  const listed = await post(page, "runbooks", { title, nodeRefs: [id], markdown: "listed only" });
  const mentioned = await post(page, "runbooks", { title, nodeRefs: [], markdown: "mentioned [[node:" + id + "]]" });
  expect((await page.request.delete("/api/nodes/" + id)).ok()).toBeTruthy();
  const writes: string[] = [];
  try {
    // Leave an entry inside the app for Back to reach by mistake.
    await page.goto("/runbooks");
    await page.getByTestId("runbook-close").click();
    page.on("request", request => { if (request.method() !== "GET") writes.push(request.url()); });
    await openArchive(page, isMobile);
    const modal = page.locator("dialog.node-archive");
    const row = modal.locator(".na-group").filter({ hasText: id });
    const links = row.getByTestId("archive-book");
    await expect(links).toHaveCount(2);
    // Titles repeat, so each entry also shows its ID and where the reference is.
    const inInfo = links.filter({ hasText: "문서 정보에서 참조" });
    const inBody = links.filter({ hasText: "본문에서 언급" });
    await expect(inInfo).toContainText(listed.id);
    await expect(inBody).toContainText(mentioned.id);

    // Browser Back closes the archive before it moves the page under it.
    await page.goBack();
    await expect(modal).toHaveCount(0);
    await expect(page.getByTestId("open-archive")).toBeAttached();
    expect(new URL(page.url()).pathname).toBe("/");

    await openArchive(page, isMobile);
    await inBody.click();
    await expect(page).toHaveURL(new RegExp("/runbooks/" + mentioned.id + "$"));
    await expect(page.getByTestId("runbook-reader")).toContainText("mentioned");
    await expect(modal).toHaveCount(0);
    await page.goBack();
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport();

    await inInfo.click();
    await expect(page.getByTestId("runbook-reader")).toContainText("listed only");
    // On a phone the way to the map goes through the list.
    if (isMobile) await page.getByTestId("runbook-back").click();
    await page.getByTestId("runbook-close").click();
    await expect(row).toBeFocused();
    await expect(links).toHaveCount(2);
    await expect(row.getByRole("button", { name: "영구 삭제" })).toBeDisabled();
    expect(writes).toEqual([]);

    // Closing forgets the entry, so a reload does not open the archive again.
    await modal.locator("footer button").click();
    await expect(modal).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".map-workspace")).toBeVisible();
    await expect(modal).toHaveCount(0);
  } finally {
    for (const book of [listed, mentioned]) await page.request.delete("/api/runbooks/" + book.id);
    const rows = await (await page.request.get("/api/nodes/archive/list")).json();
    await page.request.post("/api/nodes/archive/purge", { data: rows.find((n: { id: string }) => n.id === id) });
  }
});

test("rename opens from the menu by pointer, touch and keyboard", async ({ page, isMobile }, info) => {
  const id = "rename-" + stamp(info.project.name);
  const long = "이름이 아주 길어서 한 줄에 다 보이지 않는 기본 데이터베이스 서버 " + id;
  await post(page, "nodes", { id, type: "vm", name: long });
  const read = async () => (await (await page.request.get("/api/nodes/" + id)).json()).name;
  try {
    await page.goto("/?node=" + id);
    const kebab = page.locator(".sheet-kebab");
    const name = page.locator(".sheet-head-name");
    const field = page.locator(".sheet-head-name-input");
    const items = page.getByRole("menuitem");
    await expect(name).toHaveAttribute("title", long);

    if (isMobile) await kebab.tap(); else await kebab.click();
    await expect(items.first()).toHaveText("이름 변경");
    if (isMobile) await items.first().tap(); else await items.first().click();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(long);
    expect(await field.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBeTruthy();
    await expect(field).toBeInViewport({ ratio: 1 });
    await field.fill("버릴 이름");
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(name).toHaveText(long);
    await expect(kebab).toBeFocused();
    expect(await read()).toBe(long);

    await kebab.press("Enter");
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(items.last()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("End");
    await expect(items.last()).toBeFocused();
    await page.keyboard.press("Home");
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(kebab).toBeFocused();
    await expect(name).toBeVisible();

    await kebab.press("Enter");
    await page.keyboard.press("Enter");
    await expect(field).toBeFocused();
    await field.fill("새 이름");
    await field.press("Enter");
    await expect(name).toHaveText("새 이름");
    await expect(kebab).toBeFocused();
    expect(await read()).toBe("새 이름");
  } finally {
    await page.request.delete("/api/nodes/" + id);
    const rows = await (await page.request.get("/api/nodes/archive/list")).json();
    await page.request.post("/api/nodes/archive/purge", { data: rows.find((n: { id: string }) => n.id === id) });
  }
});

test("rename from another node's menu opens that node first", async ({ page, isMobile }, info) => {
  test.skip(isMobile, "The tree menu needs a right-click.");
  const ids = ["a", "b"].map(x => "pick-" + x + "-" + stamp(info.project.name));
  for (const id of ids) await post(page, "nodes", { id, type: "vm", name: id });
  try {
    await page.goto("/?node=" + ids[0]);
    await expect(page.locator(".sheet-head-name")).toHaveText(ids[0]);
    await page.locator(".tree-row").filter({ hasText: ids[1] }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "이름 변경" }).click();
    await expect(page).toHaveURL(new RegExp("node=" + ids[1]));
    await expect(page.locator(".sheet-head-name-input")).toBeFocused();
    await expect(page.locator(".sheet-head-name-input")).toHaveValue(ids[1]);
    await page.keyboard.press("Escape");
    await expect(page.locator(".sheet-head-name")).toHaveText(ids[1]);
  } finally {
    for (const id of ids) await page.request.delete("/api/nodes/" + id);
    const rows = await (await page.request.get("/api/nodes/archive/list")).json();
    for (const row of rows.filter((n: { id: string }) => ids.includes(n.id))) {
      await page.request.post("/api/nodes/archive/purge", { data: row });
    }
  }
});
