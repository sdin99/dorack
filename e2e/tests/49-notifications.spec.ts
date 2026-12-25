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

test("a Discord channel is tested, saved without showing its address again, changed and deleted", async ({ page }) => {
  const tried: unknown[] = [];
  let answer = { status: 502, json: { error: "gone" } as object };
  await page.route("**" + api + "/test", route => { tried.push(route.request().postDataJSON()); return route.fulfill(answer); });
  const node = { id: "e2e-notify-node", name: "e2e-notify-node", type: "host", tags: ["e2e-core", "e2e-lab"] };
  expect((await page.request.post("/api/nodes", { data: node })).ok()).toBe(true);
  try {
    await page.goto("/settings/notifications");
    await expect(page.getByRole("heading", { name: "외부 알림" })).toBeVisible();
    await expect(page.locator(".nc-none")).toBeVisible();
    await page.getByTestId("channel-add").click();
    const form = page.getByTestId("channel-form"), save = page.getByTestId("channel-save"), address = page.getByTestId("channel-address");
    await expect(form.getByLabel("이름")).toBeFocused();
    await form.getByLabel("이름").fill("e2e-홈랩 채널");
    await expect(save).toBeDisabled();
    await expect(address).toHaveAttribute("type", "password");
    await address.fill("https://example.com/hook");
    await save.click();
    await expect(form.getByRole("alert")).toContainText("Discord Webhook URL이 아닙니다");
    await address.fill(hook);
    await page.getByTestId("channel-test").click();
    await expect(form.getByRole("alert")).toContainText("거부했습니다");
    answer = { status: 200, json: { ok: true } };
    await page.getByTestId("channel-test").click();
    await expect(form.getByRole("status")).toContainText("테스트 메시지를 보냈습니다");
    expect(tried).toEqual(Array(2).fill({ kind: "discord", address: hook, lang: "ko" }));

    await form.getByRole("button", { name: "태그 선택" }).click();
    await expect(save).toBeDisabled();
    await form.getByRole("button", { name: "#e2e-core" }).click();
    await save.click();
    await expect(form).toHaveCount(0);
    const row = page.locator('[data-channel="e2e-홈랩 채널"]');
    await expect(row).toContainText("Discord · #e2e-core · 전송 기록 없음");
    await expect(page.getByTestId("channel-add")).toBeFocused();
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
    await form.getByRole("button", { name: "모든 노드" }).click();
    await page.getByTestId("channel-test").click();
    await expect(form.getByRole("status")).toBeVisible();
    expect(tried.at(-1)).toMatchObject({ kind: "discord", id: expect.any(String) });
    expect(tried.at(-1)).not.toHaveProperty("address");
    await save.click();
    const changed = page.locator('[data-channel="e2e-운영 채널"]');
    await expect(changed).toContainText("모든 노드");
    await changed.getByRole("button", { name: "e2e-운영 채널 편집" }).click();
    await form.getByRole("button", { name: "채널 삭제" }).click();
    await page.getByTestId("channel-delete").click();
    await expect(changed).toHaveCount(0);
  } finally {
    await page.request.delete("/api/nodes/" + node.id);
  }
});

test("the address of Dorack is checked and a channel that fails shows in the bell", async ({ page }) => {
  await page.goto("/settings/notifications");
  const base = page.getByTestId("base-url"), line = page.locator(".nc-address");
  await base.fill("https://dorack.example.com/settings");
  await line.getByRole("button").click();
  await expect(line.getByRole("alert")).toContainText("경로 없이");
  await base.fill("https://dorack.example.com/");
  await line.getByRole("button").click();
  await expect(line.getByRole("status")).toBeVisible();
  await expect(base).toHaveValue("https://dorack.example.com");

  await page.route("**" + api, route => route.fulfill({ json: { available: true, baseUrl: null, channels: [
    { id: "00000000-0000-4000-8000-000000000001", kind: "discord", name: "e2e-홈랩 채널", tags: null, lang: "ko", lastSentAt: null,
      failing: { error: "gone", since: new Date().toISOString(), stopped: true } }] } }));
  await page.goto("/");
  await page.locator("#alert-bell").click();
  const row = page.getByTestId("channel-notice");
  await expect(row).toContainText("e2e-홈랩 채널 전송 실패");
  await expect(row).toContainText("Webhook을 새로 만들어");
  await row.click();
  await expect(page).toHaveURL(/settings\/notifications$/);
  await expect(page.locator('[data-channel="e2e-홈랩 채널"]').getByRole("alert")).toContainText("부터 전송 실패");
});
