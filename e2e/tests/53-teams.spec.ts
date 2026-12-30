import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

// Nothing here reaches Microsoft. The test message is answered by the browser.
const api = "/api/notifications", place = "https://example.westeurope.environment.api.powerplatform.com/workflows/e2e/run?sig=e2eExampleOnly";
type Channel = { id: string; name: string };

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

test("Teams is connected with the URL of a workflow, which is never shown again", async ({ page }) => {
  const tried: unknown[] = [], answer = { status: 502, json: { error: "absent" } as object };
  await page.goto("/settings/notifications");
  const form = page.getByTestId("channel-form"), save = page.getByTestId("channel-save"), test = page.getByTestId("channel-test"), address = page.getByTestId("channel-address");
  await page.getByTestId("messenger-teams").click();
  await expect(form.getByRole("heading", { name: "Microsoft Teams 연결" })).toBeFocused();
  await expect(form.getByRole("link", { name: /Teams 열기/ })).toHaveAttribute("href", "https://teams.microsoft.com/");
  await expect(form.getByText("45일 동안 보낸 메시지가 없으면")).toBeVisible();
  await expect(address).toHaveAttribute("type", "password");
  await expect(test).toBeDisabled();

  // The server tells these apart before it sends anything.
  await address.fill("https://example.webhook.office.com/webhookb2/e2eExampleOnly");
  await test.click();
  await expect(form.getByRole("alert")).toContainText("종료된 방식의 URL");
  await address.fill("https://example.com/hook");
  await expect(form.getByRole("alert")).toHaveCount(0);
  await test.click();
  await expect(form.getByRole("alert")).toContainText("Teams 워크플로의 URL이 아닙니다");

  await page.route("**" + api + "/test", route => { tried.push(route.request().postDataJSON()); return route.fulfill(answer); });
  await address.fill(place);
  await test.click();
  await expect(form.getByRole("alert")).toContainText("워크플로가 꺼졌거나 삭제되었습니다");
  answer.json = { error: "denied" };
  await test.click();
  await expect(form.getByRole("alert")).toContainText("Teams가 이 URL을 거부했습니다");
  answer.status = 200; answer.json = { ok: true };
  await test.click();
  await expect(form.getByRole("status")).toContainText("Teams가 테스트 메시지를 접수했습니다");
  expect(tried.at(-1)).toEqual({ kind: "teams", address: place, lang: "ko" });
  await page.getByTestId("channel-name").fill("e2e-인프라팀");
  await save.click();
  const row = page.locator('[data-channel="e2e-인프라팀"]');
  await expect(row).toContainText("Microsoft Teams · 노드 상태, 정기 작업, 디스크 용량 · 모든 노드 · 전송 기록 없음");
  const list = await (await page.request.get(api)).text();
  expect(list).toContain('"kind":"teams"');
  expect(list).not.toMatch(/e2eExampleOnly|powerplatform/);

  await row.getByRole("button").click();
  await expect(address).toHaveValue("");
  await expect(address).toHaveAttribute("placeholder", "저장된 주소를 그대로 사용합니다");
  await test.click();
  await expect(form.getByRole("status")).toContainText("접수했습니다");
  expect(tried.at(-1)).toEqual({ kind: "teams", lang: "ko", id: expect.any(String) });
  await form.getByRole("button", { name: "연결 삭제" }).click();
  await expect(page.getByRole("dialog").getByText("Teams의 워크플로는 그대로 남습니다.")).toBeVisible();
  await page.getByTestId("channel-delete").click();
  await expect(row).toHaveCount(0);
});
