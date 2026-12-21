import { test, expect, login } from "./fixtures.js";

test("archive reviews links, protects referenced nodes and restores identity", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
  await login(page);
  const id = "archive-" + info.project.name + "-" + Date.now();
  const child = id + "-child";
  const post = async (path: string, data: object) => {
    const result = await page.request.post("/api/" + path, { data });
    expect(result.ok(), path).toBeTruthy();
    return result.json();
  };
  const original = await post("nodes", { id, type: "host", name: id });
  await post("nodes", { id: child, type: "vm", name: child, parentId: id });
  await post("edges", { sourceId: child, targetId: id, type: "depends" });
  const book = await post("runbooks", { title: id, nodeRefs: [id], markdown: "[[node:" + id + "]]" });
  await page.goto("/");
  const node = page.locator(`.react-flow__node[data-id="${id}"]`);
  if (info.project.name === "mobile") {
    await node.tap();
    await page.locator(".sheet-kebab").tap();
  } else {
    await node.click({ button: "right" });
  }
  await page.getByRole("menuitem", { name: "노드 보관" }).click();
  const modal = page.locator("dialog.node-archive");
  const confirm = modal.locator("footer .nf-btn--primary");
  await expect(modal.getByRole("checkbox")).toBeVisible();
  await expect(confirm).toBeDisabled();
  await modal.getByRole("checkbox").check();
  await confirm.click();
  await expect(modal).toHaveCount(0);
  await expect(node).toHaveCount(0);
  if (info.project.name === "mobile") await page.locator("button.topbar-menu").click();
  await page.getByTestId("open-archive").click();
  const outside = () => info.project.name === "mobile" ? page.touchscreen.tap(4, 4) : page.mouse.click(4, 4);
  await expect(modal).toBeVisible();
  await modal.locator("header").click();
  await expect(modal).toBeVisible();
  await outside();
  await expect(modal).toHaveCount(0);
  if (info.project.name === "mobile") await page.locator("button.topbar-menu").click();
  await page.getByTestId("open-archive").click();
  const row = modal.locator(".na-group").filter({ hasText: id });
  await expect(row.getByRole("button", { name: "영구 삭제" })).toBeDisabled();
  await row.getByRole("button", { name: "복원" }).click();
  await expect(node).toHaveCount(1);
  const restored = await (await page.request.get("/api/nodes/" + id)).json();
  expect(restored.uid).toEqual(original.uid);
  expect(restored.parentId).toBeNull();

  expect((await page.request.delete("/api/runbooks/" + book.id)).ok()).toBeTruthy();
  expect((await page.request.delete("/api/nodes/" + id)).ok()).toBeTruthy();
  await page.reload();
  if (info.project.name === "mobile") await page.locator("button.topbar-menu").click();
  await page.getByTestId("open-archive").click();
  await row.getByRole("button", { name: "영구 삭제" }).click();
  await expect(modal.locator("h2")).toContainText(id);
  await outside();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "영구 삭제" }).click();
  await modal.locator("footer .nf-btn--danger").click();
  await expect.poll(async () => {
    const rows = await (await page.request.get("/api/nodes/archive/list")).json();
    return rows.some((n: { id: string }) => n.id === id);
  }).toBe(false);
  expect((await page.request.delete("/api/nodes/" + child)).ok()).toBeTruthy();
  const rows = await (await page.request.get("/api/nodes/archive/list")).json();
  await post("nodes/archive/purge", rows.find((n: { id: string }) => n.id === child));
});
