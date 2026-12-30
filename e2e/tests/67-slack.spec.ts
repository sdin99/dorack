import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

// Nothing here reaches Slack. The test message is answered by the browser.
const api = "/api/notifications", place = "https://hooks.slack.com/services/T00000000/B00000000/e2eExampleOnly";
type Channel = { id: string; name: string; kind: string };

async function clean(page: Page) {
  const { channels } = await (await page.request.get(api)).json() as { channels: Channel[] };
  for (const { id, name } of channels) if (name.startsWith("e2e-")) await page.request.delete(`${api}/${id}`);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  await clean(page);
});
test.afterEach(async ({ page }) => clean(page));

test("Slack is connected with the webhook of an app, which is never shown again", async ({ page }) => {
  const tried: unknown[] = [], answer = { status: 502, json: { error: "archived" } as object };
  await page.goto("/settings/notifications");
  const form = page.getByTestId("channel-form"), save = page.getByTestId("channel-save"), test = page.getByTestId("channel-test"), address = page.getByTestId("channel-address"), alert = form.getByRole("alert");
  await page.getByTestId("messenger-slack").click();
  await expect(form.getByRole("heading", { name: "Slack 연결" })).toBeFocused();
  // The link brings the name and the description of the app with it, and nothing about this Dorack.
  const link = new URL((await form.getByRole("link", { name: /Slack 앱 만들기/ }).getAttribute("href"))!);
  expect(link.origin + link.pathname + link.searchParams.get("new_app")).toBe("https://api.slack.com/apps1");
  expect(JSON.parse(link.searchParams.get("manifest_json")!)).toEqual({ display_information: { name: "Dorack", description: "노드 상태와 정기 작업, 디스크 용량 알림을 보냅니다." } });
  await expect(address).toHaveAttribute("type", "password");
  await expect(test).toBeDisabled();

  // The server tells these apart before it sends anything.
  await address.fill("https://hooks.slack.com/triggers/T00000000/1/e2eExampleOnly");
  await test.click();
  await expect(alert).toContainText("Slack 워크플로의 URL은 사용할 수 없습니다");
  await address.fill("https://discord.com/api/webhooks/1/x");
  await expect(alert).toHaveCount(0);
  await test.click();
  await expect(alert).toContainText("Slack 웹후크 URL이 아닙니다");

  await page.route("**" + api + "/test", route => { tried.push(route.request().postDataJSON()); return route.fulfill(answer); });
  await address.fill(place);
  for (const [error, words] of [["archived", "받을 채널이 보관되었습니다"], ["gone", "웹후크가 삭제되었거나"], ["denied", "Slack 관리자에게 확인하세요"], ["unreachable", "Slack에 연결할 수 없습니다"]]) {
    answer.json = { error };
    await test.click();
    await expect(alert).toContainText(words);
  }
  answer.status = 200; answer.json = { ok: true };
  await test.click();
  await expect(form.getByRole("status")).toContainText("테스트 메시지를 보냈습니다. Slack에서 확인하세요.");
  expect(tried.at(-1)).toEqual({ kind: "slack", address: place, lang: "ko" });
  await page.getByTestId("channel-name").fill("e2e-서버-알림");
  await save.click();
  const row = page.locator('[data-channel="e2e-서버-알림"]');
  await expect(row).toContainText("Slack · 노드 상태, 정기 작업, 디스크 용량 · 모든 노드 · 전송 기록 없음");
  const list = await (await page.request.get(api)).text();
  expect(list).toContain('"kind":"slack"');
  expect(list).not.toMatch(/e2eExampleOnly|hooks\.slack/);

  await row.getByRole("button").click();
  await expect(form.getByRole("link", { name: /Slack 앱 만들기/ })).toHaveCount(0);
  await expect(address).toHaveValue("");
  await expect(address).toHaveAttribute("placeholder", "저장된 주소를 그대로 사용합니다");
  await test.click();
  await expect(form.getByRole("status")).toContainText("테스트 메시지를 보냈습니다");
  expect(tried.at(-1)).toEqual({ kind: "slack", lang: "ko", id: expect.any(String) });
  await form.getByRole("button", { name: "연결 삭제" }).click();
  await expect(page.getByRole("dialog").getByText("Slack의 앱과 웹후크는 그대로 남습니다.")).toBeVisible();
  await page.getByTestId("channel-delete").click();
  await expect(row).toHaveCount(0);
});

test("the list says what a channel in Slack needs", async ({ page }) => {
  await page.request.post(api, { data: { kind: "slack", name: "e2e-백업", address: place, tags: null, lang: "ko", gets: ["jobs"] } });
  let error = "archived";
  await page.route("**" + api, async route => {
    if (route.request().method() !== "GET") return route.fallback();
    const saved = await (await route.fetch()).json() as { channels: Channel[] };
    return route.fulfill({ json: { ...saved, channels: saved.channels.map(one => one.name === "e2e-백업" ? { ...one, failing: { error, since: new Date().toISOString(), stopped: error === "gone" } } : one) } });
  });
  const row = page.locator('[data-channel="e2e-백업"]');
  for (const [code, words] of [["archived", "채널 보관을 해제하거나 다른 채널의 URL을 입력하세요."], ["limited", "요청이 많아 잠시 제한되었습니다. 자동으로 다시 보냅니다."], ["gone", "Slack에서 새 URL을 만들어 입력하세요."]]) {
    error = code;
    await page.goto("/settings/notifications");
    await expect(row.getByRole("alert")).toContainText(words);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
