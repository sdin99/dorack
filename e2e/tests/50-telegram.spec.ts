import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

// Nothing here reaches Telegram. What it would say is answered by the browser.
const token = "123456789:" + "e2eExampleOnly_".repeat(2) + "00000";
const api = "/api/notifications";
const home = { id: -1001234567890, title: "e2e-홈랩 알림방", type: "group" }, me = { id: 42, title: "Ada Kim", type: "private" };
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

// Answers in the place of Telegram, and remembers what was asked.
async function telegram(page: Page) {
  const asked: { bot: unknown[]; chat: { code?: string; chat?: string }[]; test: unknown[] } = { bot: [], chat: [], test: [] };
  const answers = { bot: { status: 200, json: { username: "example_homelab_bot" } as object }, chat: { status: 200, json: { chat: null } as object }, test: { status: 200, json: { ok: true } as object } };
  for (const [name, path] of [["bot", "/telegram/bot"], ["chat", "/telegram/chat"], ["test", "/test"]] as const) {
    await page.route("**" + api + path, route => { asked[name].push(route.request().postDataJSON()); return route.fulfill(answers[name]); });
  }
  return { asked, answers };
}

test("a bot is checked, a group is found by its link, and the token is never shown again", async ({ page }, info) => {
  const { asked, answers } = await telegram(page);
  await page.goto("/settings/notifications");
  const tile = page.getByTestId("messenger-telegram"), form = page.getByTestId("channel-form"), save = page.getByTestId("channel-save");
  const field = page.getByTestId("telegram-token"), check = page.getByTestId("telegram-check"), found = page.getByTestId("telegram-chat"), open = page.getByTestId("telegram-open");
  await tile.click();
  await expect(form.getByRole("heading", { name: "Telegram 연결" })).toBeFocused();
  await expect(form.getByRole("link", { name: "BotFather 열기" })).toHaveAttribute("href", "https://t.me/BotFather");
  await expect(form.getByText("봇 토큰을 먼저 확인하세요.")).toBeVisible();
  await expect(check).toBeDisabled();
  await expect(field).toHaveAttribute("type", "password");

  answers.bot = { status: 502, json: { error: "token" } };
  await field.fill(token);
  await field.press("Enter");
  await expect(form.getByRole("alert")).toContainText("토큰을 거부했습니다");
  await expect(field).toBeFocused();
  answers.bot = { status: 200, json: { username: "example_homelab_bot" } };
  await check.click();
  await expect(form.getByText("@example_homelab_bot 봇을 확인했습니다.")).toBeVisible();
  expect(asked.bot).toEqual(Array(2).fill({ token }));

  // Each way has a link of its own. The page asks with its code until somebody has pressed Start.
  await expect(open).toHaveAttribute("href", /^https:\/\/t\.me\/example_homelab_bot\?start=[\w-]{24}$/);
  const first = new URL((await open.getAttribute("href"))!).searchParams.get("start");
  await expect(form.getByRole("img", { name: /QR/ })).toHaveCount(info.project.name === "desktop" ? 1 : 0);
  await expect.poll(() => asked.chat.at(-1)).toEqual({ token, code: first });
  await expect(form.getByText("시작을 기다리는 중…")).toBeVisible();
  await form.getByRole("button", { name: "그룹", exact: true }).click();
  await expect(open).toHaveAttribute("href", /\?startgroup=[\w-]{24}$/);
  const second = new URL((await open.getAttribute("href"))!).searchParams.get("startgroup");
  expect(second).not.toBe(first);
  answers.chat = { status: 502, json: { error: "busy" } };
  await expect(form.getByRole("alert")).toContainText("다른 프로그램이 이 봇을 사용하고 있어");
  await expect(save).toBeDisabled();
  answers.chat = { status: 200, json: { chat: home } };
  await expect(found).toContainText("e2e-홈랩 알림방그룹");
  expect(asked.chat.at(-1)).toEqual({ token, code: second });
  const count = asked.chat.length;

  // The group brings its name. It can be tested before anything is saved.
  await expect(form.getByTestId("channel-name")).toHaveValue("e2e-홈랩 알림방");
  answers.test = { status: 502, json: { error: "blocked" } };
  await page.getByTestId("channel-test").click();
  await expect(form.getByRole("alert")).toContainText("메시지를 보낼 수 없습니다");
  answers.test = { status: 200, json: { ok: true } };
  await page.getByTestId("channel-test").click();
  await expect(form.getByText("테스트 메시지를 보냈습니다. Telegram에서 확인하세요.")).toBeVisible();
  expect(asked.test.at(-1)).toEqual({ kind: "telegram", token, chat: home, lang: "ko" });
  await page.waitForTimeout(2_500);
  expect(asked.chat.length, "nobody is waiting any more").toBe(count);
  await save.click();
  const row = page.locator('[data-channel="e2e-홈랩 알림방"]');
  await expect(row).toContainText("Telegram · 노드 상태, 정기 작업, 디스크 용량 · 모든 노드 · 전송 기록 없음");
  const seen = await (await page.request.get(api)).text();
  expect(seen).toContain("e2e-홈랩 알림방");
  expect(seen).not.toContain("e2eExampleOnly");

  // The saved bot opens another chat without its token being typed again.
  await row.getByRole("button").click();
  await expect(field).toHaveValue("");
  await expect(found).toContainText("e2e-홈랩 알림방");
  await page.getByTestId("channel-test").click();
  await expect(form.getByText("테스트 메시지를 보냈습니다.")).toBeVisible();
  expect(asked.test.at(-1)).toEqual({ kind: "telegram", lang: "ko", id: expect.any(String) });
  answers.chat = { status: 200, json: { chat: null } };
  await found.getByRole("button", { name: "변경" }).click();
  await expect(open).toBeVisible();
  expect(asked.bot.at(-1)).toEqual({ id: expect.any(String) });
  await form.locator(".nc-links").getByRole("button", { name: "취소" }).click();
  await expect(found).toContainText("e2e-홈랩 알림방");
  await found.getByRole("button", { name: "변경" }).click();
  await form.getByRole("button", { name: "채팅 ID 직접 입력" }).click();
  const byId = page.getByTestId("telegram-id");
  await expect(byId).toBeFocused();
  answers.chat = { status: 502, json: { error: "chat" } };
  await byId.fill("@e2e_alerts");
  await byId.press("Enter");
  await expect(form.getByRole("alert")).toContainText("접근할 수 있는 채팅이 아닙니다");
  answers.chat = { status: 200, json: { chat: me } };
  await page.getByTestId("telegram-id-check").click();
  await expect(found).toContainText("Ada Kim개인 대화");
  expect(asked.chat.at(-1)).toEqual({ id: expect.any(String), chat: "@e2e_alerts" });
  await expect(form.getByTestId("channel-name")).toHaveValue("e2e-홈랩 알림방");
  // A token that was typed but not checked is not left behind silently.
  await field.fill(token);
  await expect(save).toBeDisabled();
  await field.fill("");
  await save.click();
  await expect(row).toBeVisible();
  const { channels } = await (await page.request.get(api)).json();
  expect(channels.find((one: Channel) => one.name === "e2e-홈랩 알림방")).toMatchObject({ kind: "telegram", chat: me });
  await row.getByRole("button").click();
  await form.getByRole("button", { name: "연결 삭제" }).click();
  await expect(page.getByRole("dialog").getByText("Telegram의 봇은 그대로 남습니다.")).toBeVisible();
  await page.getByTestId("channel-delete").click();
  await expect(row).toHaveCount(0);
});

test("the messengers have cards of one height at every width", async ({ page }) => {
  await page.goto("/settings/notifications");
  const tiles = page.locator(".nc-tile");
  await expect(tiles).toHaveCount(6);
  const heights = () => tiles.evaluateAll(all => new Set(all.map(one => Math.round(one.getBoundingClientRect().height))).size);
  for (const width of [320, 375, 620, 760, 900, 1024, 1280, 1600]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await heights(), `${width}px`).toBe(1);
  }
  // Also when one of them has more to say than the one next to it.
  await page.locator(".nc-tile small").nth(1).evaluate(text => { text.textContent = "가나다라 ".repeat(20); });
  const pair = async () => [(await tiles.nth(0).boundingBox())!, (await tiles.nth(1).boundingBox())!];
  for (const width of [620, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(async () => { const [one, two] = await pair(); return one.y === two.y; }, `side by side at ${width}px`).toBe(true);
    const [one, two] = await pair();
    expect(Math.round(one.height), `long text at ${width}px`).toBe(Math.round(two.height));
  }
});

test("the server refuses what is no bot, no chat or another messenger", async ({ page }) => {
  const made = { kind: "telegram", name: "e2e-봇", token, chat: home, tags: null, lang: "ko" };
  const send = async (method: "post" | "patch", path: string, data: object) => {
    const got = await page.request[method](api + path, { data });
    return [got.status(), (await got.json()).error];
  };
  expect(await send("post", "", { ...made, token: "123456789:short" })).toEqual([400, "token"]);
  expect(await send("post", "", { ...made, token: token + "/../x" })).toEqual([400, "token"]);
  expect(await send("post", "", { ...made, chat: { id: "x" } })).toEqual([400, "chat"]);
  expect(await send("post", "", { ...made, chat: undefined })).toEqual([400, "chat"]);
  expect(await send("post", "", { ...made, kind: "pigeon" })).toEqual([400, "kind"]);
  expect(await send("post", "/telegram/bot", {})).toEqual([400, "token"]);
  expect(await send("post", "/telegram/chat", { token, chat: "e2e" })).toEqual([400, "chat"]);
  expect(await send("post", "/telegram/chat", { token, code: "short" })).toEqual([400, "chat"]);
  const saved = await page.request.post(api, { data: made });
  expect(saved.status()).toBe(201);
  const body = await saved.json();
  expect(body).toMatchObject({ kind: "telegram", chat: home });
  expect(JSON.stringify(body)).not.toContain("e2eExampleOnly");
  expect(await send("patch", "/" + body.id, { kind: "discord", name: "e2e-봇", tags: null, lang: "ko" })).toEqual([400, "kind"]);
  // Only what is sent changes. The rest stays as it was.
  const changed = await page.request.patch(`${api}/${body.id}`, { data: { kind: "telegram", name: "e2e-새 이름", chat: me, tags: null, lang: "en" } });
  expect(await changed.json()).toMatchObject({ name: "e2e-새 이름", lang: "en", chat: me });
});
