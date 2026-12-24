import { test, expect, login } from "./fixtures.js";

// The flow a first-time operator hits, on both viewports.
//
// v0.1.4 shipped with the empty canvas offering nothing but a right-click,
// which does not exist on a phone: the product was unusable from its own
// first screen on the device its operator actually uses. CI was green. This
// test is the thing that would have said otherwise.
//
// ‼ The wipe below is not tidiness, it is the point. The first version of
// this file asked "is the map empty?" and skipped if it was not — which meant
// the desktop project ran first, created a node, and the mobile project
// skipped. The run reported "11 passed, 1 skipped" and the single test that
// justifies this whole suite had not executed on the viewport it exists for.
// A conditional skip is a green result that means "did not look".
test.describe("first node", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    // page.request shares the browser's cookies, so this is the session
    // acting on its own data — no key needed.
    const res = await page.request.get("/api/nodes");
    expect(res.ok(), "could not read nodes to reset the map").toBeTruthy();
    for (const node of await res.json()) {
      const del = await page.request.delete(`/api/nodes/${encodeURIComponent(node.id)}`);
      expect(del.ok(), `could not delete node ${node.id}`).toBeTruthy();
    }
    await page.goto("/");
  });

  test("empty map offers a way in, the way in works, and it persists", async ({ page }) => {
    await expect(page.getByTestId("map-empty")).toBeVisible();
    await expect(page.locator(".drawer-tree-empty")).toHaveCount(1);

    const cta = page.getByTestId("map-empty-cta");
    await expect(cta).toBeVisible();
    // On the mobile project this goes through the touch path, which is the
    // one that was broken.
    await cta.click();

    const name = page.getByTestId("create-name");
    await expect(name).toBeVisible();
    await name.fill("First host");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("create-discard")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(name).toHaveValue("First host");
    await page.keyboard.press("Escape");
    await page.getByTestId("create-discard").click();
    await expect(cta).toBeVisible();
    expect(await (await page.request.get("/api/nodes")).json()).toEqual([]);
    await cta.click();
    await name.fill("First host");

    // Archived IDs remain reserved across test projects.
    const archived = await (await page.request.get("/api/nodes/archive/list")).json();
    let id = "first-host";
    for (let suffix = 1; archived.some((n: { id: string }) => n.id === id); suffix++) id = "first-host-" + suffix;
    await expect(page.getByTestId("create-auto-id")).toHaveText(id);
    let creates = 0;
    page.on("request", request => {
      if (request.method() === "POST" && request.url().endsWith("/api/topology/changes")) creates++;
    });
    await page.getByTestId("create-submit").dblclick();
    const node = page.locator(`.react-flow__node[data-id="${id}"]`);
    await expect(node).toBeVisible();
    await expect(page.getByTestId("map-empty")).toBeHidden();
    expect(creates).toBe(1);

    // Undo creation archives the exact UUID. Redo restores the same node.
    const read = async () => (await page.request.get("/api/nodes/" + id)).json();
    const original = await read();
    expect(original.name).toBe("First host");
    expect(original.meta?.idAuto).toBeFalsy();
    // The first host goes straight on to the command that connects its agent.
    const command = page.locator(".check-settings pre");
    await expect(command).toContainText("--code ");
    await page.keyboard.press("Escape");
    await expect(command).toHaveCount(0);
    await expect(page.locator(".sheet-tabs")).toBeVisible();
    await page.locator(".sheet-close").click();
    const undo = page.getByTestId("map-undo");
    const redo = page.getByTestId("map-empty-redo");
    await undo.click();
    await expect(node).toHaveCount(0);
    await expect(redo).toBeEnabled();
    await redo.click();
    await expect(node).toBeVisible();
    await expect(undo).toBeEnabled();
    expect((await read()).uid).toBe(original.uid);

    // It was written, not just drawn.
    await page.reload();
    await expect(node).toBeVisible();
  });
});
