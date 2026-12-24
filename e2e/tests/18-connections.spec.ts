import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

async function seed(page: Page) {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  const stamp = Date.now();
  const post = async (path: string, data: object) => {
    const res = await page.request.post("/api/" + path, { data });
    expect(res.ok(), path).toBeTruthy();
    return res.json();
  };
  const [a,b,c] = ["core-api", "db-01", "db-02"].map(name => name + "-" + stamp);
  for (const [id, name] of [[a,"core-api"],[b,"db-01"],[c,"db-02"]]) {
    await post("nodes", { id, name, type: id === a ? "k8s_service" : "vm", meta: id === a ? {} :
      { software: ["postgresql", "redis", "nginx", "prometheus"] } });
  }
  const edge = await post("edges", {sourceId:a, targetId:b, type:"depends"});
  const read = async (id: string) => (await (await page.request.get("/api/nodes/" + id)).json()).meta.softwareSettings ?? {};
  const link = async () => (await (await page.request.get("/api/edges")).json()).find((e:{id:string}) => e.id === edge.id);
  const patch = async (softwareSettings: object) => {
    expect((await page.request.patch("/api/nodes/" + b, { data: { meta: {softwareSettings} } })).ok()).toBeTruthy();
  };
  await patch({postgresql:{edgeIds:[edge.id],memo:"keep"}});
  const cleanup = async () => {
    await page.request.delete("/api/edges/" + edge.id);
    for (const id of [a,b,c]) expect((await page.request.delete("/api/nodes/" + id)).ok()).toBeTruthy();
    const rows = await (await page.request.get("/api/nodes/archive/list")).json();
    for (const row of rows) if ([a,b,c].includes(row.id)) await post("nodes/archive/purge", row);
  };
  return {a,b,c,edge,read,link,patch,cleanup};
}

test("multiple programs, direction review, undo and redo preserve one connection", async ({page}, info) => {
  const { a,b,edge,read,link,cleanup } = await seed(page);
  const mobile = info.project.name === "mobile";
  await page.goto("/?node=" + a);
  if (mobile) await page.locator(".sheet-expand").click();
  await page.locator('.sheet-tabs [data-tab="links"]').click();
  const row = page.locator(".cx-edit");
  await expect(row).toContainText("PostgreSQL");
  await row.click();
  const save = page.locator(".cx-footer .nf-btn--primary");
  await expect(save).toBeDisabled();
  await page.locator(".cx-select").last().click();
  await page.getByRole("checkbox", { name: /Redis/ }).check();
  await expect(page.locator(".cx-sub")).toContainText("2개 선택");
  await save.click();
  expect((await read(b)).redis).toBeUndefined();
  await save.click();
  await expect(row).toContainText("Redis");
  const both = { postgresql:{edgeIds:[edge.id],memo:"keep"},redis:{edgeIds:[edge.id]} };
  expect(await read(b)).toEqual(both);
  await row.click();
  await page.locator(".cx-reverse").click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".confirm-card")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".confirm-card")).toBeHidden();
  await save.click();
  await expect(page.locator(".cx-before b")).toHaveText(["core-api","db-01"]);
  await expect(page.locator(".cx-after b")).toHaveText(["db-01","core-api"]);
  await expect(page.locator(".cx-loss > div")).toHaveCount(2);
  expect(await link()).toEqual(edge);
  const footer = await page.locator(".cx-footer").boundingBox();
  expect(footer!.y + footer!.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
  await save.click();
  await expect(row).toHaveCount(1);
  expect(await link()).toEqual({...edge,sourceId:b,targetId:a});
  expect((await read(b)).postgresql.edgeIds).toEqual([]);
  await page.locator(".sheet-close").click();
  const undo = page.getByTestId("map-undo"), redo = page.getByTestId("map-redo");
  await undo.click();
  await expect(redo).toBeEnabled();
  expect(await link()).toEqual(edge);
  expect(await read(b)).toEqual(both);
  await undo.click();
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();
  expect((await read(b)).redis).toBeUndefined();
  await redo.click();
  await expect(undo).toBeEnabled();
  expect(await read(b)).toEqual(both);
  await cleanup();
});

test("map entry, target search, duplicate resolution and stale software guards", async ({page}, info) => {
  const {a,b,c,edge,patch,read,link,cleanup} = await seed(page);
  await page.goto("/?node=" + a);
  const mapEdge = page.locator('.react-flow__edge[data-id="db-' + edge.id + '"]');
  await mapEdge.dispatchEvent("click");
  await expect(page.locator(".cx-editor")).toBeVisible();
  await page.locator(".cx-footer .nf-btn").first().click();
  await page.locator(".nd-link-action").click();
  const choose = async (id: string) => {
    await page.locator(".cx-select").first().click();
    await page.getByRole("searchbox").fill(id);
    await page.locator(".cx-option").click();
  };
  await choose(b);
  const save = page.locator(".cx-footer .nf-btn--primary");
  await expect(save).toHaveText("기존 연결 열기");
  await save.click();
  await expect(page.locator(".cx-delete")).toBeVisible();
  await choose(c);
  await page.locator(".cx-select").last().click();
  await page.getByRole("checkbox",{name:/Redis/}).check();
  await save.click();
  await save.click();
  await expect(page.locator(".cx-loss")).toContainText("PostgreSQL");
  if (info.project.name === "mobile") {
    await patch({redis:{edgeIds:[edge.id]}});
    await save.click();
    await expect(page.locator(".cx-editor [role=alert]")).toBeVisible();
    expect(await link()).toEqual(edge);
    expect((await read(b)).redis.edgeIds).toEqual([edge.id]);
    expect((await read(c)).redis).toBeUndefined();
  } else {
    await save.click();
    await expect(page.locator(".cx-edit")).toContainText("db-02");
    expect(await link()).toEqual({...edge,targetId:c});
    expect((await read(b)).postgresql).toEqual({edgeIds:[],memo:"keep"});
    expect((await read(c)).redis.edgeIds).toEqual([edge.id]);
  }
  await cleanup();
});

test("long node names stay inside the deletion review with multiple assignments", async ({page}, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({width:320,height:600});
  const {a,b,edge,patch,cleanup} = await seed(page);
  await patch({redis:{edgeIds:[edge.id]}});
  const name = "example-long-name-".repeat(10);
  expect((await page.request.patch("/api/nodes/" + b, { data: {name} })).ok()).toBeTruthy();
  await page.goto("/?node=" + a);
  if (info.project.name === "mobile") await page.locator(".sheet-expand").click();
  await page.locator('.sheet-tabs [data-tab="links"]').click();
  await page.locator(".nd-rel-del").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".confirm-endpoint").last()).toHaveText(name);
  await expect(dialog.locator(".cx-loss > div")).toHaveCount(2);
  const positions = await dialog.evaluate(root => {
    const end = root.querySelector(".confirm-endpoint:last-child")!.getBoundingClientRect();
    const list = root.querySelector(".cx-loss")!.getBoundingClientRect();
    return { end: end.bottom, list: list.top, overflow: root.scrollWidth - root.clientWidth };
  });
  expect(positions.end).toBeLessThan(positions.list);
  expect(positions.overflow).toBeLessThanOrEqual(1);
  await dialog.getByRole("button",{ name:"취소" }).click();
  await cleanup();
});
