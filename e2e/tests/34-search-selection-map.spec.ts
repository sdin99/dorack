import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
});

const node = (id: string, parentId: string | null = null, tags: string[] = []) => ({
  id, uid: id, name: id, parentId, type: "host", status: "ok", tags, meta: {}, position: { x: 0, y: 0 },
});
const camera = (page: Page) => page.locator(".react-flow__viewport").first()
  .evaluate(el => el.style.transform.match(/-?[\d.]+/g)!.map(Number));
async function settled(page: Page) {
  let last = "";
  await expect.poll(async () => {
    const now = String(await camera(page)), same = now === last;
    last = now;
    return same;
  }, { intervals: [250] }).toBe(true);
  return camera(page);
}

test("search lists nodes and runbooks without moving the map or the tree", async ({ page, isMobile }) => {
  const nodes = [node("rack"), ...Array.from({ length: 45 }, (_, i) =>
    node("nas-" + String(i).padStart(2, "0"), "rack", i % 9 ? [] : ["team:infra"]))];
  const books = ["첫 번째", "두 번째"].map((name, i) => ({
    id: "book-" + i, title: "nas 점검 " + name, summary: "", markdown: "", category: "task",
    status: "planned", nodeRefs: [], meta: {}, updatedAt: new Date().toISOString(),
  }));
  await page.route("**/api/inventory", route => route.fulfill({ json: { nodes, edges: [] } }));
  await page.route("**/api/runbooks", route => route.fulfill({ json: books }));
  await login(page);
  const opener = page.locator(".topbar-search");
  const input = page.locator(".search-input");
  const nodeRows = page.getByTestId("search-node").locator(".search-row:not(.search-row--more)");
  const bookRows = page.getByTestId("search-runbook").locator(".search-row");
  const treeRows = page.locator(".drawer .tree-row");
  await expect(page.locator('.react-flow__node[data-id="rack"]')).toBeAttached();
  const before = { camera: await settled(page), canvas: await page.locator(".map-canvas").boundingBox(), rows: await treeRows.count() };
  expect(before.rows).toBeGreaterThan(0);

  const beside = page.getByTestId("topbar-runbooks"), place = await beside.boundingBox();
  await opener.click();
  await expect(input).toBeFocused();
  if (!isMobile) {
    // The button turns into the field: same line, same right end, wider to the left.
    const [button, field] = [(await opener.boundingBox())!, (await page.locator(".search-pop").boundingBox())!];
    expect(Math.abs(field.y - button.y)).toBeLessThan(1);
    expect(Math.abs(field.x + field.width - button.x - button.width)).toBeLessThan(1);
    expect(field.x).toBeLessThan(button.x);
    expect(await beside.boundingBox()).toEqual(place);
  }
  await input.fill("nas");
  // Forty-five nodes match. Both runbooks still have to be listed.
  await expect(nodeRows).toHaveCount(isMobile ? 4 : 6);
  await expect(bookRows).toHaveCount(2);
  await expect(page.getByTestId("search-node")).toContainText("노드 45개");
  // Without scrolling, down to the shortest phone in this suite.
  await expect(isMobile ? bookRows.first() : bookRows.last()).toBeInViewport({ ratio: 1 });
  if (!isMobile) {
    expect(await page.locator(".map-canvas").boundingBox()).toEqual(before.canvas);
    expect(await camera(page)).toEqual(before.camera);
  }
  expect(await treeRows.count()).toBe(before.rows);
  await page.getByTestId("search-more-node").click();
  await expect(nodeRows).toHaveCount(isMobile ? 24 : 26);
  await expect(input).toBeFocused();

  // Enter that finishes a Hangul syllable must not open a result.
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
  await expect(input).toBeVisible();
  await input.fill("nas-0");
  await input.press("ArrowDown");
  await input.press("ArrowDown");
  await expect(page.locator(".search-row--cur")).toContainText("nas-02");
  await input.press("Enter");
  await expect(input).toHaveCount(0);
  await expect(page).toHaveURL(/node=nas-02$/);

  await opener.click();
  await expect(input).toHaveValue("");
  await input.press("Escape");
  await expect(input).toHaveCount(0);
  if (isMobile) return;
  await expect(opener).toBeFocused();
  await page.keyboard.press("Control+k");
  await input.press("Control+k");
  await expect(input).toHaveCount(0);
  // The close button returns to the opener. So does Escape from another control.
  await opener.click();
  await page.locator(".search-close").click();
  await expect(input).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await page.getByTestId("search-tag-add").focus();
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(opener).toBeFocused();
  // A press or the focus anywhere else closes the search.
  await opener.click();
  await page.locator(".drawer-head").click();
  await expect(input).toHaveCount(0);
  await opener.click();
  await beside.focus();
  await expect(input).toHaveCount(0);
});

test("# picks tags inside the search field", async ({ page, isMobile }) => {
  const nodes = [node("nas-a", null, ["env:prod", "team:infra"]), node("nas-b", null, ["env:prod"]),
    node("web-a", null, ["env:prod"]), node("web-b", null, ["env:preprod"]), node("nas-c")];
  const books = ["nas 점검", "#1 점검"].map((title, i) => ({
    id: "book-" + i, title, summary: "", markdown: "", category: "task",
    status: "planned", nodeRefs: [], meta: {}, updatedAt: new Date().toISOString(),
  }));
  await page.route("**/api/inventory", route => route.fulfill({ json: { nodes, edges: [] } }));
  await page.route("**/api/runbooks", route => route.fulfill({ json: books }));
  await login(page);
  const input = page.locator(".search-input");
  const chips = page.locator(".search-field .tag-chip");
  // On a desktop the closed field in the top bar keeps showing the filter.
  const opener = page.locator(".topbar-search");
  const kept = opener.locator(".tag-chip");
  const canvas = await page.locator(".map-canvas").boundingBox();
  const labels = (group: string) => page.getByTestId("search-" + group).locator(".search-row-label");
  await opener.click();

  // The button does what typing # does, for those who do not know the sign.
  await page.getByTestId("search-tag-add").click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("#");
  await expect(labels("tag")).toHaveText(["env:preprod", "env:prod", "team:infra"]);
  await expect(page.getByTestId("search-tag").getByRole("option").nth(1)).toContainText("노드 3개");
  // A whole value comes before a longer one that only contains it.
  await input.pressSequentially("prod");
  await expect(labels("tag")).toHaveText(["env:prod", "env:preprod"]);
  await input.press("Enter");
  await expect(chips).toHaveText([/env:prod/]);
  await expect(input).toHaveValue("");
  await expect(labels("node")).toHaveText(["nas-a", "nas-b", "web-a"]);
  await expect(labels("runbook")).toHaveCount(0);
  if (!isMobile) {
    await expect(kept).toHaveText("env:prod");
    expect(await page.locator(".map-canvas").boundingBox()).toEqual(canvas);
  }

  // Text narrows further. A space after a whole tag picks it like Enter.
  await input.pressSequentially("nas ");
  await expect(labels("node")).toHaveText(["nas-a", "nas-b"]);
  await expect(labels("runbook")).toHaveText(["nas 점검"]);
  await input.pressSequentially("#infra ");
  await expect(chips).toHaveCount(2);
  await expect(input).toHaveValue("nas");
  await expect(labels("node")).toHaveText(["nas-a"]);

  // Backspace first empties the text and then takes the last tag.
  for (let i = 0; i < 3; i++) await input.press("Backspace");
  await expect(chips).toHaveCount(2);
  await input.press("Backspace");
  await expect(chips).toHaveText([/env:prod/]);
  await chips.getByRole("button").click();
  await expect(chips).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect(kept).toHaveCount(0);

  // Without a matching tag, # is ordinary text.
  await input.fill("#1");
  await expect(labels("runbook")).toHaveText(["#1 점검"]);
  await input.fill("#none");
  await expect(page.locator(".search-empty")).toContainText("#none");

  // Two tags without a common node say so instead of showing nothing.
  await input.fill("");
  await input.pressSequentially("#env:preprod #team:infra ");
  await expect(chips).toHaveCount(2);
  await expect(page.locator(".search-empty")).toHaveText("고른 태그를 모두 가진 노드가 없습니다.");
  if (isMobile) {
    // Chips that fill a small phone must not push the text out of the field.
    await page.setViewportSize({ width: 320, height: 520 });
    await input.pressSequentially("#prod ");
    await expect(chips).toHaveCount(3);
    await expect(input).toBeInViewport({ ratio: 0.9 });
  }
  // Tags stay on the map after the search closes.
  await input.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(isMobile ? page.locator(".nt-active") : opener).toContainText("env:preprod");
  if (isMobile) return;
  await expect(kept).toHaveCount(1);
  await expect(opener).toContainText("+1");
  await expect(opener).toHaveAccessibleName(/env:preprod · team:infra/);
  await page.locator(".topbar-tags-clear").click();
  await expect(kept).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(input).toHaveCount(0);
});

test("bulk actions show their targets and drop nodes that are gone", async ({ page }, info) => {
  await login(page);
  const id = "bulk-" + info.project.name + "-" + Date.now();
  const ids = ["-a", "-b", "-c", "-d"].map(part => id + part);
  for (const key of ids) {
    const data = { id: key, name: key, type: "host", tags: key === ids[0] ? ["team:bulk"] : [] };
    expect((await page.request.post("/api/nodes", { data })).ok()).toBeTruthy();
  }
  try {
    await page.reload();
    for (const key of ids) {
      await page.locator(`.react-flow__node[data-id="${key}"]`).dispatchEvent("click", { shiftKey: true });
    }
    const bar = page.locator(".bulk-bar");
    const rows = bar.locator(".bulk-list li");
    await expect(bar).toContainText("4개 선택");
    await expect(rows).toHaveCount(0);
    await page.getByTestId("bulk-targets").click();
    await expect(rows).toHaveCount(4);
    for (const key of ids) await expect(rows.filter({ hasText: key })).toHaveCount(1);
    const box = (await bar.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);

    await bar.getByRole("button", { name: ids[3] + " 선택 해제" }).click();
    await expect(rows).toHaveCount(3);
    // Another session archives one of the three.
    expect((await page.request.delete("/api/nodes/" + ids[2])).ok()).toBeTruthy();
    await expect(bar.getByRole("status")).toContainText("없어진 노드 1개", { timeout: 20_000 });
    await expect(rows).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(rows).toHaveCount(0);
    await expect(page.getByTestId("bulk-targets")).toBeFocused();

    await bar.getByRole("combobox").first().click();
    await page.getByRole("option", { name: "team:bulk" }).click();
    const tags = async (key: string) => (await (await page.request.get("/api/nodes/" + key)).json()).tags;
    await expect.poll(() => tags(ids[1])).toEqual(["team:bulk"]);
    expect(await tags(ids[3])).toEqual([]);
    await bar.getByRole("button", { name: "노드 보관" }).click();
    const dialog = page.locator("dialog.node-archive");
    await expect(dialog).toContainText(ids[0]);
    await expect(dialog).toContainText(ids[1]);
    await expect(dialog).not.toContainText(ids[2]);
  } finally {
    for (const key of ids) await page.request.delete("/api/nodes/" + key);
    const archived = await (await page.request.get("/api/nodes/archive/list")).json();
    for (const data of archived.filter((entry: { id: string }) => ids.includes(entry.id))) {
      await page.request.post("/api/nodes/archive/purge", { data });
    }
  }
});

test("a phone map counts cards beyond the edges and returns from the full view", async ({ page, isMobile }) => {
  const nodes = [node("root"), ...Array.from({ length: 6 }, (_, i) => node("branch-" + i, "root")),
    ...Array.from({ length: 6 }, (_, i) => node("leaf-" + i, "branch-" + i))];
  await page.addInitScript(() => localStorage.setItem("sorack-map-collapse-v1",
    JSON.stringify(Object.fromEntries(Array.from({ length: 6 }, (_, i) => ["branch-" + i, false])))));
  await page.route("**/api/inventory", route => route.fulfill({ json: { nodes, edges: [] } }));
  await login(page);
  const edges = page.locator(".map-edge");
  const fit = page.getByTestId("map-fit");
  await expect(page.locator(".react-flow__node")).toHaveCount(13);
  const start = await settled(page);
  if (!isMobile) {
    // A wide screen keeps its own controls and has no edge counts.
    await expect(edges).toHaveCount(0);
    await expect(fit).toHaveCount(0);
    await expect(page.locator(".react-flow__controls-fitview")).toBeVisible();
    return;
  }
  const outside = () => page.evaluate(() => {
    const area = document.querySelector(".map-canvas")!.getBoundingClientRect();
    return [...document.querySelectorAll(".react-flow__node")].filter(el => {
      const box = el.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
      return x < area.left || x > area.right || y < area.top || y > area.bottom;
    }).length;
  });
  const counted = async () => (await edges.allTextContents()).reduce((sum, text) => sum + Number(text.replace(/\D/g, "")), 0);
  expect(await outside()).toBeGreaterThan(0);
  expect(await counted()).toBe(await outside());

  const all = await outside();
  await fit.tap();
  await expect(fit).toHaveText("이전 위치");
  await expect.poll(outside).toBeLessThan(all);
  await fit.tap();
  await expect(fit).toHaveText("전체 보기");
  const back = await settled(page);
  back.forEach((value, i) => expect(Math.abs(value - start[i])).toBeLessThan(1));

  // An edge leads to a card, so something is always at the centre afterwards.
  await edges.first().tap();
  await settled(page);
  expect(await page.evaluate(() => {
    const area = document.querySelector(".map-canvas")!.getBoundingClientRect();
    return [...document.querySelectorAll(".react-flow__node")].some(el => {
      const box = el.getBoundingClientRect();
      return Math.hypot(box.left + box.width / 2 - area.left - area.width / 2, box.top + box.height / 2 - area.top - area.height / 2) < 2;
    });
  })).toBe(true);
  expect(await counted()).toBe(await outside());

  // The same two controls stay above the sheet while a node is selected.
  await page.goto("/?node=root");
  await expect(page.locator(".sheet-head-name")).toHaveText("root");
  await settled(page);
  const sheet = (await page.locator(".sheet").boundingBox())!;
  for (const control of [fit, page.locator(".map-mini-toggle")]) {
    const box = (await control.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(sheet.y);
  }
  await expect(page.getByTestId("map-undo")).toBeHidden();
  await fit.tap();
  await expect(fit).toHaveText("이전 위치");
});
