import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

// Nothing here reaches Discord. The test message is answered by the browser.
const hook = "https://discord.com/api/webhooks/123456789012345678/" + "e2eExampleOnly_".repeat(4) + "00000000";
const api = "/api/notifications";
type Channel = { id: string; name: string };

async function clean(page: Page) {
  const { channels } = await (await page.request.get(api)).json() as { channels: Channel[] };
  for (const { id, name } of channels) if (name.startsWith("e2e-")) await page.request.delete(`${api}/${id}`);
  await page.request.patch(api + "/settings", { data: { baseUrl: null } });
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  await clean(page);
});
test.afterEach(async ({ page }) => clean(page));

test("Discord is chosen, tested, connected without showing its address again, changed and deleted", async ({ page }, info) => {
  const tried: unknown[] = [];
  let answer = { status: 502, json: { error: "gone" } as object };
  await page.route("**" + api + "/test", route => { tried.push(route.request().postDataJSON()); return route.fulfill(answer); });
  // A deleted node keeps its id, so each run needs its own.
  const id = "e2e-notify-" + Date.now();
  const node = { id, name: id, type: "host", tags: ["e2e-core", "e2e-lab"] };
  expect((await page.request.post("/api/nodes", { data: node })).ok()).toBe(true);
  try {
    await page.goto("/settings/notifications");
    await expect(page.getByRole("heading", { name: "외부 알림", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "알림을 받을 곳을 선택하세요" })).toBeVisible();
    const discord = page.getByTestId("messenger-discord"), add = page.getByTestId("channel-add");
    const back = info.project.name === "desktop" ? page.locator(".nc-back") : page.locator(".settings-subpage button");
    await expect(add).toHaveCount(0);
    await discord.click();
    const form = page.getByTestId("channel-form"), save = page.getByTestId("channel-save"), address = page.getByTestId("channel-address");
    await expect(form.getByRole("heading", { name: "Discord 연결" })).toBeFocused();
    await expect(form.getByRole("link", { name: "Discord 열기" })).toHaveAttribute("href", /^https:\/\/discord\.com\//);
    // Nothing is typed yet, so nothing is asked on the way back.
    await back.click();
    await expect(discord).toBeFocused();
    await discord.click();
    await form.getByLabel("이름").fill("e2e-홈랩 채널");
    await expect(save).toBeDisabled();
    await expect(address).toHaveAttribute("type", "password");
    await address.fill("https://example.com/hook");
    await save.click();
    await expect(form.getByRole("alert")).toContainText("Discord 웹후크 URL이 아닙니다");
    await expect(address).toBeFocused();
    await address.fill(hook);
    await page.getByTestId("channel-test").click();
    await expect(form.getByRole("alert")).toContainText("거부했습니다");
    answer = { status: 200, json: { ok: true } };
    await page.getByTestId("channel-test").click();
    await expect(form.getByRole("status")).toContainText("테스트 메시지를 보냈습니다");
    expect(tried).toEqual(Array(2).fill({ kind: "discord", address: hook, lang: "ko" }));

    // The result stays while the rest is filled in, and goes with the address it was for.
    await form.getByRole("button", { name: "태그 선택" }).click();
    await expect(form.getByRole("status")).toBeVisible();
    await expect(save).toBeDisabled();
    await form.getByRole("button", { name: "#e2e-core" }).click();
    await address.fill(hook + "0");
    await expect(form.getByRole("status")).toHaveCount(0);
    await save.click();
    await expect(form).toHaveCount(0);
    const row = page.locator('[data-channel="e2e-홈랩 채널"]');
    await expect(row).toContainText("Discord · 노드 상태, 정기 작업, 디스크 용량 · #e2e-core · 전송 기록 없음");
    await expect(add).toBeFocused();
    await add.click();
    await expect(discord).toBeVisible();
    await back.click();
    await expect(row).toBeVisible();
    const seen = await (await page.request.get(api)).text();
    expect(seen).not.toContain("123456789012345678");
    expect(seen).not.toContain("secret");

    // A draft is not lost by accident, and the saved address stays when it is left empty.
    await row.getByRole("button", { name: "e2e-홈랩 채널 편집" }).click();
    await expect(address).toHaveValue("");
    await form.getByLabel("이름").fill("e2e-운영 채널");
    await page.keyboard.press("Escape");
    await expect(page.getByText("저장하지 않은 내용을 버릴까요?")).toBeVisible();
    await page.keyboard.press("Escape");
    await back.click();
    await expect(page.getByText("저장하지 않은 내용을 버릴까요?")).toBeVisible();
    await page.keyboard.press("Escape");
    await form.getByRole("button", { name: "모든 노드" }).click();
    await form.getByRole("combobox", { name: "메시지 언어" }).click();
    await page.getByRole("option", { name: "English" }).click();
    await page.getByTestId("channel-test").click();
    await expect(form.getByRole("status")).toBeVisible();
    expect(tried.at(-1)).toMatchObject({ kind: "discord", lang: "en", id: expect.any(String) });
    expect(tried.at(-1)).not.toHaveProperty("address");
    await save.click();
    const changed = page.locator('[data-channel="e2e-운영 채널"]');
    await expect(changed).toContainText("모든 노드");
    await expect(changed.getByRole("button")).toBeFocused();
    await changed.getByRole("button", { name: "e2e-운영 채널 편집" }).click();
    await expect(form.getByRole("combobox", { name: "메시지 언어" })).toHaveText(/English/);
    await form.getByRole("button", { name: "연결 삭제" }).click();
    await page.getByTestId("channel-delete").click();
    await expect(changed).toHaveCount(0);
    await expect(discord).toBeFocused();
  } finally {
    await page.request.delete("/api/nodes/" + node.id);
  }
});

test("the address of Dorack is checked and a channel that fails shows in the bell", async ({ page }) => {
  // The address is asked once there is something to put it in.
  const saved = await page.request.post(api, { data: { kind: "discord", name: "e2e-주소", address: hook, tags: null, lang: "ko" } });
  expect(saved.ok()).toBe(true);
  await page.goto("/settings/notifications");
  const base = page.getByTestId("base-url"), line = page.locator(".nc-address").filter({ has: base });
  await base.fill("https://dorack.example.com/settings");
  await line.getByRole("button").click();
  await expect(line.getByRole("alert")).toContainText("경로 없이");
  await base.fill("https://dorack.example.com/");
  await line.getByRole("button").click();
  await expect(line.getByRole("status")).toBeVisible();
  await expect(base).toHaveValue("https://dorack.example.com");

  await page.route("**" + api, route => route.fulfill({ json: { available: true, baseUrl: null, pulse: null, version: { on: false, own: null, newer: null }, channels: [
    { id: "00000000-0000-4000-8000-000000000001", kind: "discord", name: "e2e-홈랩 채널", tags: null, lang: "ko", lastSentAt: null,
      failing: { error: "gone", since: new Date().toISOString(), stopped: true } }] } }));
  await page.goto("/");
  await page.locator("#alert-bell").click();
  const row = page.getByTestId("channel-notice");
  await expect(row).toContainText("e2e-홈랩 채널 전송 실패");
  await expect(row).toContainText("웹후크를 새로 만들어");
  await row.click();
  await expect(page).toHaveURL(/settings\/notifications$/);
  await expect(page.locator('[data-channel="e2e-홈랩 채널"]').getByRole("alert")).toContainText("부터 전송 실패");
});

// After going back to an older version, a connection of the newer one is still saved.
test("a connection that only a newer version knows is explained and can be deleted", async ({ page }) => {
  const id = "00000000-0000-4000-8000-000000000002", deleted: string[] = [], shown = { tags: null, lang: "ko", lastSentAt: null };
  await page.route("**" + api, route => route.fulfill({ json: { available: true, baseUrl: null, pulse: null, version: { on: false, own: null, newer: null }, channels: [
    { ...shown, id: "00000000-0000-4000-8000-000000000001", kind: "discord", name: "e2e-디스코드", failing: null },
    ...(deleted.length ? [] : [{ ...shown, id, kind: "pigeon", name: "e2e-비둘기", failing: { error: "unsupported", since: new Date().toISOString(), stopped: true } }])] } }));
  await page.route("**" + api + "/" + id, route => {
    deleted.push(route.request().method());
    return route.fulfill(deleted.length === 1 ? { status: 500, json: {} } : { json: { ok: true } });
  });
  await page.goto("/");
  await page.locator("#alert-bell").click();
  await expect(page.getByTestId("channel-notice")).toContainText("이 버전의 도락에서 지원하지 않는 연결");
  await page.getByTestId("channel-notice").click();
  const row = page.locator('[data-channel="e2e-비둘기"]'), remove = row.getByRole("button", { name: "e2e-비둘기 연결 삭제" });
  await expect(row).toContainText("pigeon · 모든 노드");
  await expect(row.getByRole("alert")).toHaveText("이 버전의 도락에서 지원하지 않는 연결이라 알림을 보내지 않습니다. 도락을 업데이트하면 다시 보냅니다.");
  await expect(row.getByRole("button")).toHaveCount(1);
  await expect(page.locator('[data-channel="e2e-디스코드"]').getByRole("button", { name: "편집" })).toBeVisible();
  await remove.click();
  await expect(row.getByRole("dialog")).toContainText("다시 나타나지 않습니다");
  await row.getByRole("dialog").getByRole("button", { name: "취소" }).click();
  expect(deleted).toEqual([]);
  await remove.click();
  await page.getByTestId("channel-delete").click();
  await expect(row.getByText("요청을 처리하지 못했습니다")).toBeVisible();
  await remove.click();
  await page.getByTestId("channel-delete").click();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId("channel-add")).toBeFocused();
  expect(deleted).toEqual(["DELETE", "DELETE"]);
});
