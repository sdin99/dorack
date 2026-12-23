import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

async function setup(page: Page, mobile: boolean) {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
  await login(page);
  const id = "worker-" + Date.now(), client = id + "-client";
  const post = async (path: string, data: object) => {
    const res = await page.request.post("/api/" + path, { data });
    expect(res.ok(), path).toBeTruthy();
    return res.json();
  };
  const endpoint = { type: "tcp", host: "192.0.2.12", port: 2375 };
  await post("nodes", { id: client, name: client, type: "host" });
  await post("nodes", { id, name: id, type: "vm", meta: {
    iconKind: "pvc", manual: { pgVersion: "16.4" }, software: ["docker", "postgresql"],
    softwareProbes: { docker: { ...endpoint, intervalMs: 30000, failureThreshold: 3 } },
  } });
  const edge = await post("edges", { sourceId: client, targetId: id, type: "depends" });
  const docker = { edgeIds: [edge.id], memo: "private note" };
  const postgresql = { memo: "original", fieldModes: { pgVersion: "manual" } };
  const path = "/api/nodes/" + id;
  expect((await page.request.patch(path, { data: { meta: { softwareSettings: { docker, postgresql } } } })).ok()).toBeTruthy();
  const get = async () => (await page.request.get(path)).json();
  const unlink = async () => expect((await page.request.delete("/api/edges/" + edge.id)).ok()).toBeTruthy();
  const finish = async (linked = true) => {
    if (linked) await unlink();
    for (const name of [id, client]) expect((await page.request.delete("/api/nodes/" + name)).ok()).toBeTruthy();
    const rows = await (await page.request.get("/api/nodes/archive/list")).json();
    for (const row of rows) if ([id, client].includes(row.id)) await post("nodes/archive/purge", row);
  };
  await page.goto("/?node=" + id);
  if (mobile) await page.locator(".sheet-expand").click();
  const open = (name: string) => page.locator(".sw-summary-item [data-check]").filter({ hasText: name }).click();
  const undo = page.getByTestId("map-undo"), redo = page.getByTestId("map-redo");
  const remove = async () => {
    await open("Docker");
    await page.locator(".sw-product").getByRole("button", { name: "등록 해제" }).click();
    await expect(page.locator(".ic-confirm")).toContainText("상태 검사");
    await page.locator(".ic-confirm .nf-btn--danger").click();
    await expect(page.locator(".ic-panel")).toBeHidden();
    await page.locator(".sheet-close").click();
  };
  return { id, get, open, finish, docker, postgresql, endpoint, undo, redo, remove, unlink };
}

test("restore pruned software and custom icon on type undo, without restarting checks", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  const { id, get, finish, docker, postgresql, endpoint, undo, redo } = await setup(page, mobile);
  await page.locator(".sheet-head-kind--pick").click();
  await page.locator('.ic-panel [data-type="container"]').click();
  await page.locator(".ic-panel .nf-btn--primary").click();
  await page.locator(".ic-confirm .nf-btn--danger").click();
  await expect(page.locator(".ic-panel")).toBeHidden();
  await page.locator(".sheet-close").click();
  expect((await get()).meta.softwareSettings).toEqual({ postgresql });
  await expect(undo).toHaveAccessibleName("실행 취소");
  const tip = page.getByRole("tooltip");
  if (mobile) {
    const cdp = await page.context().newCDPSession(page);
    const box = (await undo.boundingBox())!;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 15, y: box.y + 15 }] });
    await expect(tip).toContainText("Docker");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(tip).toBeHidden();
    await expect(redo).toBeDisabled();
  } else {
    await undo.hover();
    await expect(tip).toBeInViewport();
    await expect(tip).toContainText(id);
    await expect(tip).toContainText("유형 변경");
    await expect(tip).toContainText("Docker");
    await expect(tip).not.toContainText("private note");
  }
  expect((await get()).type).toBe("container");
  await undo.click();
  await expect(redo).toBeEnabled();
  const restored = await get();
  expect(restored.type).toBe("vm");
  expect(restored.meta.iconKind).toBe("pvc");
  expect(restored.meta.software).toEqual(["docker", "postgresql"]);
  expect(restored.meta.softwareSettings).toEqual({ docker: { ...docker, endpoint }, postgresql });
  expect(restored.meta.softwareProbes).toBeUndefined();
  await expect(redo).toHaveAttribute("aria-description", /Docker/);
  await redo.click();
  await expect(undo).toBeEnabled();
  expect((await get()).meta.softwareSettings).toEqual({ postgresql });
  await finish();
});

test("undo unregistration, reject a missing binding on a later undo", async ({ page }, info) => {
  const { get, finish, docker, endpoint, undo, redo, remove, unlink } = await setup(page, info.project.name === "mobile");
  await remove();
  await expect(undo).toHaveAttribute("aria-description", /등록 해제.*Docker/);
  await page.keyboard.press("Control+z");
  await expect(redo).toBeEnabled();
  expect((await get()).meta.softwareSettings.docker).toEqual({ ...docker, endpoint });
  await redo.click();
  await expect(undo).toBeEnabled();
  await unlink();
  await undo.click();
  await expect(page.locator(".node-write-notice")).toContainText("설정이 변경");
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  expect((await get()).meta.software).toEqual(["postgresql"]);
  await finish(false);
});

test("walk through manual fields, software profile and registration independently", async ({ page }, info) => {
  const { get, open, finish, postgresql, undo, redo } = await setup(page, info.project.name === "mobile");
  const panel = page.locator(".sw-overlay .ic-panel");
  await open("PostgreSQL");
  await panel.getByLabel("메모").fill("changed");
  await panel.getByLabel("데이터베이스 이름", { exact: true }).fill("app");
  await panel.locator(".nf-btn--primary").click();
  await expect(panel).toBeHidden();
  const edited = await get();
  expect(edited.meta.manual.pgDatabase).toBe("app");
  await page.locator(".sw-open").click();
  await panel.locator('[data-software="redis"]').click();
  await panel.locator(".nf-btn--primary").click();
  await expect(panel).toBeHidden();
  await page.locator(".sheet-close").click();
  const registered = await get();
  expect(registered.meta.software).toContain("redis");
  await undo.click();
  await expect(redo).toBeEnabled();
  expect((await get()).meta).toEqual(edited.meta);
  await undo.click();
  // Both controls are disabled while a request is pending. Wait for idle.
  await expect(redo).toBeEnabled();
  await expect(undo).toBeDisabled();
  const original = await get();
  expect(original.meta.softwareSettings.postgresql).toEqual(postgresql);
  expect(original.meta.manual).toEqual({ pgVersion: "16.4" });
  await redo.click();
  await expect(undo).toBeEnabled();
  await redo.click();
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  await expect.poll(async () => (await get()).meta).toEqual(registered.meta);
  await finish();
});

test("explicit monitoring changes stay outside history", async ({ page }, info) => {
  const { open, finish, get, undo, redo } = await setup(page, info.project.name === "mobile");
  await open("Docker");
  const panel = page.locator(".sw-overlay .ic-panel");
  await panel.locator("#sw-tab-monitor").click();
  await panel.getByRole("switch").click();
  await expect(panel.getByText(/실행 취소할 수 없습니다/)).toBeVisible();
  await panel.locator(".nf-btn--primary").click();
  await page.locator(".ic-confirm .nf-btn--danger").click();
  await expect(panel).toBeHidden();
  await page.locator(".sheet-close").click();
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await page.keyboard.press("Control+z");
  expect((await get()).meta.softwareProbes).toBeUndefined();
  await finish();
});
