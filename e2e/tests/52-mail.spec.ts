import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

// No mail is sent. The test message is answered by the browser.
const api = "/api/notifications", secret = "e2eExampleOnly";
const google = { host: "smtp.gmail.com", port: 587, security: "starttls" };
type Channel = { id: string; name: string };
test.use({ timezoneId: "Asia/Seoul" });

const read = async (page: Page) => await (await page.request.get(api)).json() as { channels: Channel[]; mail: object | null };
// The account goes away with the last connection that uses it.
async function clean(page: Page) {
  for (const { id, name } of (await read(page)).channels) if (name.startsWith("e2e-")) await page.request.delete(`${api}/${id}`);
}
const saved = async (page: Page, name: string) => (await read(page)).channels.find(one => one.name === name);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  await clean(page);
});
test.afterEach(async ({ page }) => clean(page));

const parts = (page: Page) => ({
  form: page.getByTestId("channel-form"), save: page.getByTestId("channel-save"), test: page.getByTestId("channel-test"), name: page.getByTestId("channel-name"),
  address: page.getByTestId("mail-address"), password: page.getByTestId("mail-password"), host: page.getByTestId("mail-host"), port: page.getByTestId("mail-port"),
  user: page.getByTestId("mail-user"), to: page.getByTestId("mail-to"),
});

test("an address and an app password are enough, and the next connection needs only an address", async ({ page }) => {
  const tried: unknown[] = [], answer = { status: 502, json: { error: "login" } as object };
  await page.route("**" + api + "/test", route => { tried.push(route.request().postDataJSON()); return route.fulfill(answer); });
  await page.goto("/settings/notifications");
  const { form, save, test, name, address, password, host, to } = parts(page);
  await page.getByTestId("messenger-mail").click();
  await expect(form.getByRole("heading", { name: "메일 연결" })).toBeFocused();
  await expect(form.getByText("처음 한 번만 등록합니다.")).toBeVisible();
  await expect(password).toHaveCount(0);
  await address.fill("e2e@gmail.com");
  await expect(form.getByText("Google 계정 비밀번호가 아닌 앱 비밀번호를 입력하세요.")).toBeVisible();
  await expect(form.getByRole("link", { name: /앱 비밀번호 만들기/ })).toHaveAttribute("href", "https://myaccount.google.com/apppasswords");
  await expect(host).toHaveCount(0);
  await expect(to).toHaveValue("e2e@gmail.com");
  await expect(test).toBeDisabled();
  await expect(password).toHaveAttribute("type", "password");
  // Google shows it in groups of four.
  await password.fill("abcd efgh ijkl mnop");
  await test.click();
  await expect(form.getByRole("alert")).toContainText("메일 서버가 로그인을 거부했습니다");
  await password.fill(secret);
  answer.status = 200; answer.json = { ok: true, refused: ["e2e@gmail.com"] };
  await test.click();
  await expect(form.getByRole("alert")).toHaveText("메일 서버가 다음 주소를 거부했습니다: e2e@gmail.com");
  answer.json = { ok: true };
  await test.click();
  await expect(form.getByText("테스트 메일을 보냈습니다.")).toBeVisible();
  const sent = (password: string) => ({ kind: "mail", account: { address: "e2e@gmail.com", ...google, password }, to: ["e2e@gmail.com"], zone: "Asia/Seoul", lang: "ko", name: "내 메일" });
  expect(tried).toEqual([sent("abcdefghijklmnop"), sent(secret), sent(secret)]);
  await expect(form.getByText("메일의 시각은 Asia/Seoul 시간대로 표시합니다.")).toBeVisible();
  await name.fill("e2e-내 메일");
  await save.click();
  const row = page.locator('[data-channel="e2e-내 메일"]');
  await expect(row).toContainText("메일 · 모든 노드 · 전송 기록 없음");
  expect(await saved(page, "e2e-내 메일")).toMatchObject({ kind: "mail", mail: { to: ["e2e@gmail.com"], zone: "Asia/Seoul" } });
  expect((await read(page)).mail).toEqual({ address: "e2e@gmail.com", ...google, user: "e2e@gmail.com" });
  expect(await (await page.request.get(api)).text()).not.toContain(secret);

  await page.getByTestId("channel-add").click();
  await page.getByTestId("messenger-mail").click();
  await expect(form.getByText("메일 연결은 모두 이 계정으로 보냅니다.")).toBeVisible();
  await expect(address).toHaveCount(0);
  await expect(to).toHaveValue("");
  await expect(test).toBeDisabled();
  await to.fill("ada@example.com, lin@example.com ada@example.com");
  await test.click();
  await expect(form.getByText("테스트 메일을 보냈습니다.")).toBeVisible();
  expect(tried.at(-1)).toEqual({ kind: "mail", to: ["ada@example.com", "lin@example.com"], zone: "Asia/Seoul", lang: "ko", name: "내 메일" });
  await name.fill("e2e-담당자");
  await save.click();
  const second = page.locator('[data-channel="e2e-담당자"]');
  await expect(second).toBeVisible();

  // The saved password stays with its server and its user.
  await second.getByRole("button").click();
  await expect(to).toHaveValue("ada@example.com, lin@example.com");
  await form.getByRole("button", { name: "변경", exact: true }).click();
  await expect(address).toHaveValue("e2e@gmail.com");
  await expect(password).toHaveAttribute("placeholder", "저장된 비밀번호를 그대로 사용합니다");
  await expect(save).toBeEnabled();
  // The server of the saved account is not the one of another address.
  await address.fill("e2e@example.com");
  await expect(host).toHaveValue("");
  await address.fill("e2e@naver.com");
  await expect(password).toHaveAttribute("placeholder", "");
  await expect(form.getByText("애플리케이션 비밀번호를 입력하세요")).toBeVisible();
  await expect(save).toBeDisabled();
  await form.getByRole("button", { name: "저장된 계정 사용" }).click();
  await expect(address).toHaveCount(0);
  await expect(save).toBeEnabled();

  await form.getByRole("button", { name: "연결 삭제" }).click();
  await expect(page.getByRole("dialog").getByText("보내는 메일 계정도 함께 삭제합니다")).toBeVisible();
  await page.getByTestId("channel-delete").click();
  await expect(second).toHaveCount(0);
  expect((await read(page)).mail).not.toBeNull();
  await row.getByRole("button").click();
  await form.getByRole("button", { name: "연결 삭제" }).click();
  await page.getByTestId("channel-delete").click();
  await expect(page.getByTestId("messenger-mail")).toBeVisible();
  expect((await read(page)).mail).toBeNull();
});

test("any other server is entered by hand, and Outlook.com is refused before anyone tries", async ({ page }) => {
  await page.goto("/settings/notifications");
  const { form, save, name, address, password, host, port, user, to } = parts(page);
  await page.getByTestId("messenger-mail").click();
  await address.fill("e2e@outlook.com");
  await expect(form.getByText("Outlook.com 계정은 앱 비밀번호로 메일을 보낼 수 없어 연결할 수 없습니다.")).toBeVisible();
  await expect(password).toHaveCount(0);
  await expect(save).toBeDisabled();
  // What Dorack knows about a service is where changing it starts.
  await address.fill("e2e@naver.com");
  await form.getByRole("button", { name: "서버 직접 입력" }).click();
  await expect(host).toHaveValue("smtp.naver.com");
  await expect(port).toHaveValue("465");
  await form.getByRole("button", { name: "자동 설정 사용" }).click();
  await expect(host).toHaveCount(0);
  await address.fill("e2e@outlook.com");
  // It may still become gmail.com.
  await address.fill("e2e@gmail.co");
  await expect(host).toHaveCount(0);
  await address.blur();
  await expect(host).toBeVisible();
  await address.fill("e2e@example.com");
  await expect(form.getByText("로그인이 필요 없는 서버라면 비밀번호도 비워 둡니다.")).toBeVisible();
  await expect(port).toHaveValue("587");
  await form.getByRole("button", { name: "TLS", exact: true }).click();
  await expect(port).toHaveValue("465");
  await port.fill("2525");
  await form.getByRole("button", { name: "없음" }).click();
  await expect(port).toHaveValue("2525");
  await expect(form.getByText("비밀번호와 메일 내용이 그대로 전송됩니다.")).toBeVisible();
  await expect(save).toBeDisabled();
  await host.fill("mail.example.com");
  await user.fill("relay");
  await name.fill("e2e-내부 서버");
  await save.click();
  await expect(form.getByRole("alert")).toContainText("비밀번호를 입력하세요.");
  await user.fill("");
  await to.fill("e2e");
  await save.click();
  await expect(form.getByRole("alert")).toContainText("받는 주소를 확인하세요.");
  await to.fill("e2e@example.com");
  await save.click();
  const row = page.locator('[data-channel="e2e-내부 서버"]');
  await expect(row).toBeVisible();
  expect((await read(page)).mail).toEqual({ address: "e2e@example.com", host: "mail.example.com", port: 2525, security: "none", user: null });
  // What was entered by hand is shown that way again.
  await row.getByRole("button").click();
  await form.getByRole("button", { name: "변경", exact: true }).click();
  await expect(host).toHaveValue("mail.example.com");
  await expect(port).toHaveValue("2525");
});

test("the server refuses wrong accounts, and does not send a saved password elsewhere", async ({ page }) => {
  const account = { address: "e2e@example.com", host: "smtp.example.com", port: 587, security: "starttls", password: secret };
  const mail = { kind: "mail", name: "e2e-메일", to: ["ada@example.com"], zone: "Asia/Seoul", tags: null, lang: "ko" };
  const send = async (method: "post" | "patch", path: string, data: object) => {
    const got = await page.request[method](api + path, { data });
    return [got.status(), (await got.json()).error];
  };
  expect(await send("post", "", mail)).toEqual([400, "account"]);
  expect(await send("post", "/test", mail)).toEqual([400, "account"]);
  for (const [change, error] of [[{ address: "e2e" }, "sender"], [{ host: "smtp.example.com/x" }, "smtp"], [{ port: 0 }, "smtp"], [{ security: "ssl" }, "smtp"], [{ password: "a\r\nQUIT" }, "password"]] as const) {
    expect(await send("post", "", { ...mail, account: { ...account, ...change } }), JSON.stringify(change)).toEqual([400, error]);
  }
  expect(await send("post", "", { ...mail, account, to: ["ada@example.com\r\nBcc: x@example.com"] })).toEqual([400, "to"]);
  expect(await send("post", "", { ...mail, account, zone: "Mars/Base" })).toEqual([400, "zone"]);
  expect((await read(page)).mail, "a refused connection saves no account").toBeNull();
  const made = await page.request.post(api, { data: { ...mail, account } });
  expect(made.status()).toBe(201);
  const text = await made.text(), { id } = JSON.parse(text), { password, ...rest } = account;
  expect(text).not.toContain(password);
  for (const change of [{ host: "smtp.other.example" }, { port: 25 }, { security: "none" }, { address: "other@example.com" }, { user: "other" }]) {
    expect(await send("post", "/test", { ...mail, id, account: { ...rest, ...change } }), JSON.stringify(change)).toEqual([400, "again"]);
    expect(await send("patch", "/" + id, { ...mail, account: { ...rest, ...change } }), JSON.stringify(change)).toEqual([400, "again"]);
  }
  // Another sender with the same sign-in is fine. Null removes the sign-in.
  expect(await send("patch", "/" + id, { ...mail, account: { ...rest, address: "other@example.com", user: "e2e@example.com" } })).toEqual([200, undefined]);
  expect((await read(page)).mail).toMatchObject({ address: "other@example.com", user: "e2e@example.com" });
  expect(await send("patch", "/" + id, { ...mail, account: { ...rest, password: null } })).toEqual([200, undefined]);
  expect((await read(page)).mail).toMatchObject({ address: "e2e@example.com", user: null });
});
