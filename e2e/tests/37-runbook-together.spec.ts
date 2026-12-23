import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";

// Two people, or a person and an AI, in the same runbook. A save must not
// undo an edit its author has not seen, whether or not the screen was told.
const DIR = process.env.DORACK_E2E_RUNBOOKS_DIR;
const TEXT = "first paragraph\n\nsecond paragraph\n";

async function create(page: Page, title: string) {
  const r = await page.request.post("/api/runbooks", { data: { title, markdown: TEXT } });
  expect(r.status()).toBe(201);
  return await r.json() as { id: string; revision: string };
}
const read = async (page: Page, id: string) => (await page.request.get("/api/runbooks/" + id)).json();
async function edit(page: Page, id: string) {
  await page.goto("/runbooks/" + id);
  await page.getByTestId("runbook-edit").click();
  await expect(page.locator(".cm-content")).toContainText("first paragraph");
}
async function write(page: Page, text: string) {
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
}
const banner = (page: Page) => page.locator(".rb-editor-conflict");
const status = (page: Page) => page.getByTestId("runbook-save-status");

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});

test("a save names the revision it was based on", async ({ page }) => {
  const { id, revision } = await create(page, "Together revision");
  const save = (data: object, seen?: string) =>
    page.request.patch("/api/runbooks/" + id, { data, headers: seen ? { "If-Match": `"${seen}"` } : {} });

  const first = await save({ markdown: "from the first" }, revision);
  expect(first.status()).toBe(200);
  const next = (await first.json()).revision;
  expect(next).not.toBe(revision);
  const late = await save({ markdown: "from the second" }, revision);
  expect(late.status()).toBe(412);
  expect((await read(page, id)).markdown).toBe("from the first");
  // Saving the same content again does not make it a new one.
  expect((await (await save({ markdown: "from the first" }, next)).json()).revision).toBe(next);
  // Scripts that do not send the header keep working.
  expect((await save({ summary: "by a script" })).status()).toBe(200);
});

test("a save sees a file that changed a moment ago", async ({ page }) => {
  test.skip(!DIR, "needs DORACK_E2E_RUNBOOKS_DIR to write a runbook file");
  const { id, revision } = await create(page, "Together file");
  const file = join(DIR!, id + ".md");
  // A git pull or an outside editor, before the watcher has looked.
  writeFileSync(file, readFileSync(file, "utf8").replace("first paragraph", "changed on disk"));
  const r = await page.request.patch("/api/runbooks/" + id, {
    data: { markdown: "over it" }, headers: { "If-Match": `"${revision}"` } });
  expect(r.status()).toBe(412);
  expect(readFileSync(file, "utf8")).toContain("changed on disk");
  expect((await read(page, id)).markdown).toContain("changed on disk");
});

test("of two saves at the same moment the later one is asked", async ({ page, browser }) => {
  const { id } = await create(page, "Together same text");
  const context = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const other = await context.newPage();
    await other.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
    const people = [page, other];
    for (const p of people) await edit(p, id);
    await write(page, "written by one");
    await write(other, "written by two");
    await Promise.all(people.map(p => p.keyboard.press("ControlOrMeta+s")));

    const asked = async () => (await Promise.all(people.map(p => banner(p).count()))).join();
    await expect.poll(asked).toMatch(/^(0,1|1,0)$/);
    const late = (await banner(page).count()) ? 0 : 1;
    const [mine, theirs] = late ? ["written by two", "written by one"] : ["written by one", "written by two"];
    // The first save is there, and nothing of the second one is gone.
    expect((await read(page, id)).markdown).toBe(theirs);
    await expect(people[late].locator(".cm-content")).toContainText(mine);
    await expect(status(people[late])).not.toContainText("실패");

    await banner(people[late]).getByRole("button", { name: "diff 보기" }).click();
    const diff = people[late].getByRole("dialog");
    await expect(diff.locator(".rb-diff-line--del")).toContainText(theirs);
    await expect(diff.locator(".rb-diff-line--add")).toContainText(mine);
    await people[late].keyboard.press("Escape");
    await banner(people[late]).getByRole("button", { name: "내 변경으로 저장" }).click();
    await expect(banner(people[late])).toHaveCount(0);
    await expect.poll(async () => (await read(page, id)).markdown).toBe(mine);
    await expect(people[1 - late].locator(".cm-content")).toContainText(mine);
  } finally {
    await context.close();
  }
});

test("a screen that missed the change does not undo it", async ({ page }) => {
  const { id } = await create(page, "Together offline");
  // Live updates are down, so nothing tells this page about the other save.
  await page.route("**/api/events", route => route.abort());
  await edit(page, id);
  await page.request.patch("/api/runbooks/" + id, { data: { markdown: "saved by someone else" } });
  await write(page, "typed over the old text");
  await expect(banner(page)).toBeVisible();
  expect((await read(page, id)).markdown).toBe("saved by someone else");
  await banner(page).getByRole("button", { name: "외부 변경 가져오기" }).click();
  await expect(page.locator(".cm-content")).toContainText("saved by someone else");
});

test("changes to different fields go together without a question", async ({ page }) => {
  const { id } = await create(page, "Together fields");
  await page.route("**/api/events", route => route.abort());
  await edit(page, id);
  await page.request.patch("/api/runbooks/" + id, { data: { summary: "summed up by someone else" } });
  await write(page, "typed here meanwhile");
  await expect.poll(async () => {
    const { summary, markdown } = await read(page, id);
    return [summary, markdown];
  }).toEqual(["summed up by someone else", "typed here meanwhile"]);
  await expect(status(page)).toContainText("저장됨");
  await expect(banner(page)).toHaveCount(0);
});
