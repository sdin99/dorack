import { test, expect, login } from "./fixtures.js";

test("lost replies, failed undo, repeated keys and stale edits preserve the correct stack", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await login(page);
  const id = "undo-" + info.project.name + "-" + Date.now();
  const path = "/api/nodes/" + id;
  const read = async () => (await (await page.request.get(path)).json()).name;
  const created = await page.request.post("/api/nodes", { data: { id, name: "Original", type: "host" } });
  expect(created.ok()).toBeTruthy();
  const keys: string[] = [];
  await page.route("**" + path, async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    const headers = route.request().headers();
    keys.push(headers["idempotency-key"]);
    if (keys.length === 1) {
      // The server commits. Only the response is lost.
      const result = await route.fetch();
      expect(result.ok()).toBeTruthy();
      return route.abort("failed");
    }
    if (keys.length === 3 || keys.length === 4) return route.fulfill({ status: 503 });
    return route.continue();
  });
  await page.goto("/?node=" + id);
  const undo = page.locator('button[aria-label="Undo"]');
  const redo = page.locator('button[aria-label="Redo"]');
  const notice = page.locator(".node-write-notice");
  await page.locator(".sheet-head-name").dblclick();
  const editor = page.locator(".sheet-head-name-input");
  await editor.fill("Changed");
  await editor.press("Enter");
  await expect(undo).toBeEnabled();
  await expect(page.locator(".sheet-head-name")).toHaveText("Changed");
  await page.locator(".sheet-close").click();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toEqual(keys[0]);
  if (mobile) await undo.tap();
  else await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect(notice).toContainText("저장 결과");
  expect(keys).toHaveLength(4);
  expect(keys[2]).toEqual(keys[3]);
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  expect(await read()).toBe("Changed");
  await undo.click();
  await expect(redo).toBeEnabled();
  expect(keys[4]).toEqual(keys[2]);
  expect(await read()).toBe("Original");
  await redo.click();
  await expect(undo).toBeEnabled();
  expect(await read()).toBe("Changed");
  expect(keys[5]).not.toEqual(keys[2]);

  // Another session edited this same UUID after our redo.
  expect((await page.request.patch(path, { data: { name: "External" } })).ok()).toBeTruthy();
  await undo.click();
  await expect(notice).toContainText("설정이 변경");
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  expect(keys).toHaveLength(7);
  expect(await read()).toBe("External");
  await notice.getByRole("button", { name: "최신 상태 확인" }).click();
  await expect(notice).toHaveCount(0);
  // A normal poll must not silently upgrade an open editor's precondition.
  await page.goto("/?node=" + id);
  await page.locator(".sheet-head-name").dblclick();
  await editor.fill("Local draft");
  const poll = page.waitForResponse(r => r.url().endsWith("/api/inventory"));
  expect((await page.request.patch(path, { data: { name: "Newer" } })).ok()).toBeTruthy();
  await poll;
  await expect(editor).toHaveValue("Local draft");
  await editor.press("Enter");
  await expect(notice).toContainText("설정이 변경");
  expect(await read()).toBe("Newer");
  await page.reload();
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  expect(await read()).toBe("Newer");
  expect(errors).toEqual([]);
  expect((await page.request.delete(path)).ok()).toBeTruthy();
  const rows = await (await page.request.get("/api/nodes/archive/list")).json();
  const data = rows.find((n: { id: string }) => n.id === id);
  expect((await page.request.post("/api/nodes/archive/purge", {data})).ok()).toBeTruthy();
});

test("one undo for a multi-selection, no partial changes after a conflict", async ({ page }, info) => {
  await login(page);
  const id = "batch-" + info.project.name + "-" + Date.now();
  const ids = [id + "-a", id + "-b", id + "-c"];
  for (const key of ids) {
    const response = await page.request.post("/api/nodes", {
      data: { id: key, name: key, type: "host", tags: key === ids[2] ? ["team:infra"] : [] },
    });
    expect(response.ok()).toBeTruthy();
  }
  const read = async () => Promise.all(ids.slice(0, 2).map(async key =>
    (await (await page.request.get("/api/nodes/" + key)).json()).tags));
  await page.reload();
  for (const key of ids.slice(0, 2)) {
    await page.locator(`.react-flow__node[data-id="${key}"]`).click({ modifiers: ["Shift"] });
  }
  await page.locator(".bulk-bar [role=combobox]").first().click();
  await page.getByRole("option", { name: "team:infra" }).click();
  const undo = page.locator('button[aria-label="Undo"]');
  const redo = page.locator('button[aria-label="Redo"]');
  await expect(undo).toBeEnabled();
  expect(await read()).toEqual([["team:infra"], ["team:infra"]]);
  await page.locator(".bulk-bar-clear").click();
  await undo.click();
  await expect(redo).toBeEnabled();
  expect(await read()).toEqual([[], []]);
  const remote = await page.request.patch("/api/nodes/" + ids[1], { data: { tags: ["other"] } });
  expect(remote.ok()).toBeTruthy();
  await redo.click();
  await expect(page.locator(".node-write-notice")).toBeVisible();
  await expect(redo).toBeEnabled();
  await expect(undo).toBeDisabled();
  expect(await read()).toEqual([[], ["other"]]);
  for (const key of ids) {
    expect((await page.request.delete("/api/nodes/" + key)).ok()).toBeTruthy();
  }
  const archived = await (await page.request.get("/api/nodes/archive/list")).json();
  for (const data of archived.filter((entry: {id: string}) => ids.includes(entry.id))) {
    expect((await page.request.post("/api/nodes/archive/purge", {data})).ok()).toBeTruthy();
  }
});
