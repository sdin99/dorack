import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

// Nothing here reaches ntfy or another program. The test message is answered by the browser.
const api = "/api/notifications", token = "tk_e2eExampleOnly", hook = "https://n8n.example.com/webhook/e2eExampleOnly";
type Channel = { id: string; name: string };

async function clean(page: Page) {
  const { channels } = await (await page.request.get(api)).json() as { channels: Channel[] };
  for (const { id, name } of channels) if (name.startsWith("e2e-")) await page.request.delete(`${api}/${id}`);
}
const saved = async (page: Page, name: string) =>
  (await (await page.request.get(api)).json()).channels.find((one: Channel) => one.name === name);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  await clean(page);
});
test.afterEach(async ({ page }) => clean(page));

async function tests(page: Page) {
  const tried: unknown[] = [], answer = { status: 200, json: { ok: true } as object };
  await page.route("**" + api + "/test", route => { tried.push(route.request().postDataJSON()); return route.fulfill(answer); });
  return { tried, answer };
}

test("ntfy gets a topic that is hard to guess, and a token stays with its server", async ({ page }, info) => {
  const { tried, answer } = await tests(page), wide = info.project.name === "desktop";
  await page.goto("/settings/notifications");
  const form = page.getByTestId("channel-form"), save = page.getByTestId("channel-save"), test = page.getByTestId("channel-test");
  const server = page.getByTestId("ntfy-server"), topic = page.getByTestId("ntfy-topic"), key = page.getByTestId("ntfy-token"), web = page.getByTestId("ntfy-web");
  await page.getByTestId("messenger-ntfy").click();
  await expect(form.getByRole("heading", { name: "ntfy 연결" })).toBeFocused();
  await expect(server).toHaveValue("https://ntfy.sh");
  await expect(topic).toHaveValue(/^dorack-[a-z2-9]{16}$/);
  const made = await topic.inputValue();
  await expect(web).toHaveAttribute("href", "https://ntfy.sh/" + made);
  await expect(form.getByRole("img", { name: /QR/ })).toHaveCount(wide ? 1 : 0);
  // The link opens the Android app only.
  await expect(page.getByTestId("ntfy-app")).toHaveCount(!wide && /Android/.test(await page.evaluate(() => navigator.userAgent)) ? 1 : 0);
  await form.getByRole("button", { name: "복사", exact: true }).click();
  await expect(form.getByRole("status")).toContainText(/주제를 복사했습니다|복사하지 못했습니다/);

  // What cannot be a topic or a server has nothing to subscribe to.
  await topic.fill("홈랩 알림");
  await expect(form.getByText("서버와 주제를 먼저 입력하세요.")).toBeVisible();
  await expect(save).toBeDisabled();
  await topic.fill("e2e-homelab");
  await server.fill("http://192.0.2.7:8080/");
  await expect(web).toHaveAttribute("href", "http://192.0.2.7:8080/e2e-homelab");
  answer.status = 502; answer.json = { error: "denied" };
  await test.click();
  await expect(form.getByRole("alert")).toContainText("이 주제에 보낼 권한이 없습니다");
  await form.getByRole("button", { name: "로그인이 필요한 서버" }).click();
  await expect(test).toBeDisabled();
  await expect(key).toHaveAttribute("type", "password");
  await key.fill(token);
  answer.status = 200; answer.json = { ok: true };
  await test.click();
  await expect(form.getByText("테스트 메시지를 보냈습니다. ntfy에서 확인하세요.")).toBeVisible();
  const place = { server: "http://192.0.2.7:8080", topic: "e2e-homelab" };
  expect(tried).toEqual([{ kind: "ntfy", ...place, lang: "ko" }, { kind: "ntfy", ...place, token, lang: "ko" }]);
  await expect(page.getByTestId("channel-name")).toHaveValue("내 휴대폰");
  await page.getByTestId("channel-name").fill("e2e-휴대폰");
  await save.click();
  const row = page.locator('[data-channel="e2e-휴대폰"]');
  await expect(row).toContainText("ntfy · 노드 상태, 정기 작업, 디스크 용량 · 모든 노드 · 전송 기록 없음");
  expect(await saved(page, "e2e-휴대폰")).toMatchObject({ kind: "ntfy", ntfy: { ...place, signedIn: true } });
  expect(await (await page.request.get(api)).text()).not.toContain("e2eExampleOnly");

  await row.getByRole("button").click();
  await expect(server).toHaveValue(place.server);
  await expect(topic).toHaveValue(place.topic);
  await expect(key).toHaveAttribute("placeholder", "저장된 토큰을 그대로 사용합니다");
  await test.click();
  await expect(form.getByText("테스트 메시지를 보냈습니다.")).toBeVisible();
  expect(tried.at(-1)).toEqual({ kind: "ntfy", lang: "ko", id: expect.any(String) });
  await server.fill("https://ntfy.example.com");
  await expect(key).toHaveAttribute("placeholder", "tk_…");
  await expect(test).toBeDisabled();
  await expect(save).toBeDisabled();
  await form.getByRole("button", { name: "로그인 없이 연결" }).click();
  await save.click();
  await expect(row).toBeVisible();
  expect(await saved(page, "e2e-휴대폰")).toMatchObject({ ntfy: { server: "https://ntfy.example.com", topic: place.topic, signedIn: false } });
  await row.getByRole("button").click();
  await form.getByRole("button", { name: "연결 삭제" }).click();
  await expect(page.getByRole("dialog").getByText("ntfy 앱의 구독은 그대로 남습니다.")).toBeVisible();
  await page.getByTestId("channel-delete").click();
  await expect(row).toHaveCount(0);
});

test("a webhook is tested with its header, and neither is shown again", async ({ page }) => {
  const { tried, answer } = await tests(page);
  await page.goto("/settings/notifications");
  const form = page.getByTestId("channel-form"), save = page.getByTestId("channel-save"), test = page.getByTestId("channel-test");
  const address = page.getByTestId("webhook-address"), header = page.getByTestId("webhook-header"), value = page.getByTestId("webhook-value");
  await page.getByTestId("messenger-webhook").click();
  await expect(form.getByRole("heading", { name: "Webhook 연결" })).toBeFocused();
  await expect(form.getByRole("link", { name: /보내는 JSON 형식/ })).toHaveAttribute("href", "https://dorack.dev/ko/docs/notifications/#보내는-json-형식");
  await expect(address).toHaveAttribute("type", "password");
  await expect(test).toBeDisabled();
  await address.fill(hook.replace("/webhook/", "/webhook-test/"));
  await expect(form.getByRole("status")).toContainText("n8n의 Test URL입니다");
  await address.fill(hook);
  await expect(form.getByRole("status")).toHaveCount(0);
  answer.status = 502; answer.json = { error: "absent" };
  await test.click();
  await expect(form.getByRole("alert")).toContainText("워크플로를 게시했는지 확인하세요");
  await form.getByRole("button", { name: "인증 헤더 추가" }).click();
  await expect(header).toHaveValue("Authorization");
  await expect(test).toBeDisabled();
  await expect(value).toHaveAttribute("type", "password");
  await value.fill("Bearer e2eExampleOnly");
  answer.status = 200; answer.json = { ok: true, status: 202 };
  await test.click();
  await expect(form.getByText("테스트 요청을 보냈습니다. 응답: HTTP 202")).toBeVisible();
  expect(tried).toEqual([{ kind: "webhook", address: hook, lang: "ko" },
    { kind: "webhook", address: hook, header: { name: "Authorization", value: "Bearer e2eExampleOnly" }, lang: "ko" }]);
  await page.getByTestId("channel-name").fill("e2e-흐름");
  await save.click();
  const row = page.locator('[data-channel="e2e-흐름"]');
  await expect(row).toContainText("Webhook · 노드 상태, 정기 작업, 디스크 용량 · 모든 노드 · 전송 기록 없음");
  expect(await saved(page, "e2e-흐름")).toMatchObject({ kind: "webhook", webhook: { host: "n8n.example.com", header: "Authorization" } });
  expect(await (await page.request.get(api)).text()).not.toContain("e2eExampleOnly");

  await row.getByRole("button").click();
  await expect(address).toHaveValue("");
  await expect(address).toHaveAttribute("placeholder", "저장된 URL을 그대로 사용합니다");
  await expect(form.getByText("지금 보내는 곳: n8n.example.com")).toBeVisible();
  await expect(value).toHaveAttribute("placeholder", "저장된 값을 그대로 사용합니다");
  await test.click();
  await expect(form.getByText("응답: HTTP 202")).toBeVisible();
  expect(tried.at(-1)).toEqual({ kind: "webhook", lang: "ko", id: expect.any(String) });
  // The same server keeps the value, another one does not get it.
  await address.fill(hook + "/two");
  await expect(save).toBeEnabled();
  await address.fill("https://other.example.com/hook");
  await expect(value).toHaveAttribute("placeholder", "");
  await expect(save).toBeDisabled();
  await form.getByRole("button", { name: "인증 헤더 빼기" }).click();
  await save.click();
  await expect(row).toBeVisible();
  expect(await saved(page, "e2e-흐름")).toMatchObject({ webhook: { host: "other.example.com", header: null } });
});

test("the server refuses wrong places, and does not send a saved secret elsewhere", async ({ page }) => {
  const phone = { kind: "ntfy", name: "e2e-휴대폰", server: "https://ntfy.example.com", topic: "e2e-homelab", token, tags: null, lang: "ko" };
  const flow = { kind: "webhook", name: "e2e-흐름", address: hook, header: { name: "X-Api-Key", value: "e2eExampleOnly" }, tags: null, lang: "ko" };
  const send = async (method: "post" | "patch", path: string, data: object) => {
    const got = await page.request[method](api + path, { data });
    return [got.status(), (await got.json()).error];
  };
  expect(await send("post", "", { ...phone, server: "https://ntfy.example.com/topic" })).toEqual([400, "host"]);
  expect(await send("post", "", { ...phone, server: undefined })).toEqual([400, "host"]);
  expect(await send("post", "", { ...phone, topic: "a/b" })).toEqual([400, "topic"]);
  expect(await send("post", "", { ...phone, token: "a b" })).toEqual([400, "access"]);
  expect(await send("post", "", { ...flow, address: "ftp://example.com/x" })).toEqual([400, "url"]);
  expect(await send("post", "", { ...flow, address: "https://a:b@example.com/x" })).toEqual([400, "url"]);
  for (const header of [{ name: "Host", value: "x" }, { name: "X-Api-Key", value: "a\r\nX-Other: b" }, { name: "X-Api-Key" }, "x"]) {
    expect(await send("post", "", { ...flow, header }), JSON.stringify(header)).toEqual([400, "header"]);
  }
  const ids = [];
  for (const data of [phone, flow]) {
    const made = await page.request.post(api, { data });
    expect(made.status()).toBe(201);
    const text = await made.text();
    expect(text).not.toContain("e2eExampleOnly");
    ids.push(JSON.parse(text).id);
  }
  const away = { kind: "ntfy", server: "https://other.example.com", lang: "ko" }, elsewhere = { kind: "webhook", address: "https://other.example.com/x", lang: "ko" };
  expect(await send("post", "/test", { ...away, id: ids[0] })).toEqual([400, "again"]);
  expect(await send("post", "/test", { ...elsewhere, id: ids[1] })).toEqual([400, "again"]);
  expect(await send("patch", "/" + ids[0], { ...away, name: phone.name, tags: null })).toEqual([400, "again"]);
  expect(await send("patch", "/" + ids[1], { ...elsewhere, name: flow.name, tags: null, header: { name: "X-Other" } })).toEqual([400, "again"]);
});
