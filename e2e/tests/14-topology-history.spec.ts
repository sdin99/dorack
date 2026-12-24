import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

async function post(page: Page, path: string, data: object) {
  const response = await page.request.post("/api/" + path, { data });
  expect(response.ok(), path).toBeTruthy();
  return response.json();
}
async function cleanup(page: Page, ids: string[]) {
  for (const id of ids) expect((await page.request.delete("/api/nodes/" + id)).ok()).toBeTruthy();
  const rows = await (await page.request.get("/api/nodes/archive/list")).json();
  for (const row of rows) if (ids.includes(row.id)) await post(page, "nodes/archive/purge", row);
}

test.beforeEach(async ({page}) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});

test("multiple tag additions and removals form one reversible change", async ({ page, isMobile }) => {
  const id = "tag-edit-" + Date.now();
  const read = async () => (await (await page.request.get("/api/nodes/" + id)).json()).tags;
  await post(page, "nodes", { id, type: "vm", name: id, tags: ["env:lab", "old"] });
  try {
    await page.goto("/?node=" + id);
    if (isMobile) await page.locator(".sheet-expand").tap();
    await page.locator(".nd-tags-add").click();
    await page.getByRole("button", { name: "old 태그 제거" }).click();
    await page.locator(".nd-tags-input").fill("운영, team:ops, 운영");
    await page.locator(".nt-search button").click();
    expect(await read()).toEqual(["env:lab", "old"]);
    await page.locator(".nd-tags-submit").click();
    await expect(page.locator(".nt-editor")).toBeHidden();
    expect(await read()).toEqual(["env:lab", "운영", "team:ops"]);
    await page.locator(".sheet-close").click();
    await page.getByTestId("map-undo").click();
    await expect(page.getByTestId("map-redo")).toBeEnabled();
    expect(await read()).toEqual(["env:lab", "old"]);
    await page.getByTestId("map-redo").click();
    await expect(page.getByTestId("map-undo")).toBeEnabled();
    expect(await read()).toEqual(["env:lab", "운영", "team:ops"]);
  } finally {
    await cleanup(page, [id]);
  }
});

test("duplicate and automatic sibling order form one reversible change", async ({page}) => {
  const parent = "group-" + Date.now(), a = parent + "-a", b = parent + "-b", copy = a + "-copy";
  await post(page, "nodes", {id:parent, type:"host", name:parent});
  await post(page, "nodes", {id:a, name:a, type:"vm", parentId:parent, tags:["alpha"], meta:{orderIdx:17,manual:{version:"1"}}});
  await post(page, "nodes", {id:b, name:b, type:"vm", parentId:parent});
  const get = async (id:string) => (await page.request.get("/api/nodes/" + id)).json();
  await page.goto("/?node=" + a);
  await page.locator(".sheet-kebab").click();
  await page.getByRole("menuitem", {name:"노드 복제"}).click();
  await expect(page.locator(".sheet-head-name")).toHaveText(a + " (copy)");
  const first = await get(copy);
  expect(first.parentId).toBe(parent);
  expect(first.tags).toEqual(["alpha"]);
  expect(first.meta).toMatchObject({orderIdx:3000,manual:{version:"1"}});
  expect((await get(a)).meta.orderIdx).toBe(1000);
  expect((await get(b)).meta.orderIdx).toBe(2000);
  await page.locator(".sheet-close").click();
  const undo = page.getByTestId("map-undo");
  const redo = page.getByTestId("map-redo");
  await undo.click();
  await expect(redo).toBeEnabled();
  await expect(undo).toBeDisabled();
  expect((await page.request.get("/api/nodes/" + copy)).status()).toBe(404);
  expect((await get(a)).meta.orderIdx).toBe(17);
  expect((await get(b)).meta.orderIdx).toBeUndefined();
  await redo.click();
  await expect(undo).toBeEnabled();
  expect(await get(copy)).toMatchObject({uid:first.uid, parentId:parent, meta:first.meta});
  expect((await get(a)).meta.orderIdx).toBe(1000);
  expect((await get(b)).meta.orderIdx).toBe(2000);
  await cleanup(page, [copy,b,a,parent]);
});

test("deletion restores edge UUID and both software assignments after a lost reply", async ({page}, info) => {
  const a = "source-" + Date.now(), b = "db-" + Date.now();
  for (const id of [a,b]) await post(page, "nodes", {id, type:"host", name:id});
  const edge = await post(page, "edges", {sourceId:a, targetId:b, type:"depends", meta:{label:"test"}});
  const settings = {postgresql:{edgeIds:[edge.id],memo:"keep"},redis:{edgeIds:[edge.id]}};
  const response = await page.request.patch("/api/nodes/" + b, {data:{meta:{softwareSettings:settings}}});
  expect(response.ok()).toBeTruthy();
  const read = async () => (await (await page.request.get("/api/nodes/" + b)).json()).meta.softwareSettings;
  const find = async () => (await (await page.request.get("/api/edges")).json()).find((e:{id:string}) => e.id === edge.id);
  const keys:string[] = [];
  await page.route("**/api/topology/changes", async route => {
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length === 2) {
      const committed = await route.fetch();
      expect(committed.ok()).toBeTruthy();
      return route.abort("failed");
    }
    return route.continue();
  });
  await page.goto("/?node=" + a);
  if (info.project.name === "mobile") await page.locator(".sheet-expand").click();
  await page.locator('.sheet-tabs [data-tab="links"]').click();
  await page.locator(".nd-rel-del").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("소프트웨어 2개");
  await dialog.getByRole("button", {name:"연결 삭제"}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".nd-rel")).toHaveCount(0);
  expect(await find()).toBeUndefined();
  expect((await read()).postgresql.edgeIds).toEqual([]);
  await page.locator(".sheet-close").click();
  const undo = page.getByTestId("map-undo");
  const redo = page.getByTestId("map-redo");
  await undo.click();
  await expect(redo).toBeEnabled();
  expect(keys).toHaveLength(3);
  expect(keys[1]).toEqual(keys[2]);
  expect(await find()).toEqual(edge);
  expect(await read()).toEqual(settings);
  await redo.click();
  await expect(undo).toBeEnabled();
  expect(await find()).toBeUndefined();
  expect((await read()).redis.edgeIds).toEqual([]);
  await cleanup(page, [a,b]);
});

test("create and retype a connection, then walk back and forward", async ({page}, info) => {
  const a = "client-" + Date.now(), b = "storage-" + Date.now();
  for (const id of [a,b]) await post(page, "nodes", {id, type:"host", name:id});
  const links = async () => (await (await page.request.get("/api/edges")).json())
    .filter((e:{sourceId:string}) => e.sourceId === a);
  await page.goto("/?node=" + a);
  if (info.project.name === "mobile") await page.locator(".sheet-expand").click();
  await page.locator('.sheet-tabs [data-tab="links"]').click();
  await page.locator(".nd-link-action").click();
  await page.locator(".cx-select").first().click();
  await page.getByRole("searchbox").fill(b);
  await page.locator(".cx-option").click();
  await page.locator(".cx-footer .nf-btn--primary").click();
  await expect(page.locator(".nd-rel")).toHaveCount(1);
  await page.locator(".sheet-close").click();
  const [original] = await links();
  expect(original.type).toBe("depends");
  const undo = page.getByTestId("map-undo");
  const redo = page.getByTestId("map-redo");
  const edge = page.locator(`.react-flow__edge[data-id="db-${original.id}"]`);
  await edge.dispatchEvent("contextmenu", {button:2, clientX:150, clientY:240});
  await page.getByRole("menuitem",{name:"연결 편집"}).click();
  await page.locator(".cx-editor [role=combobox]").click();
  await page.getByRole("option", { name: "마운트" }).click();
  await page.locator(".cx-footer .nf-btn--primary").click();
  await expect(page.locator(".cx-editor")).toHaveCount(0);
  await page.locator(".sheet-close").click();
  await expect.poll(async () => (await links())[0]?.type).toBe("mounts");
  await undo.click();
  await expect(redo).toBeEnabled();
  expect(await links()).toEqual([original]);
  await undo.click();
  // Both controls are disabled while a request is still in flight.
  await expect(redo).toBeEnabled();
  await expect(undo).toBeDisabled();
  await expect(edge).toHaveCount(0);
  expect(await links()).toEqual([]);
  await redo.click();
  await expect(undo).toBeEnabled();
  expect(await links()).toEqual([original]);
  await redo.click();
  await expect(redo).toBeDisabled();
  await expect(undo).toBeEnabled();
  expect(await links()).toEqual([{...original,type:"mounts"}]);
  expect((await page.request.delete("/api/edges/" + original.id)).ok()).toBeTruthy();
  await cleanup(page,[a,b]);
});
