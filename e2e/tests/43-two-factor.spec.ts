import { createHmac } from "node:crypto";
import { request as rawRequest } from "node:http";
import type { APIRequestContext, Page } from "@playwright/test";
import { ADMIN_PASS, ADMIN_USER, expect, expectSignedIn, login, test } from "./fixtures.js";

// Everything here changes how the shared admin signs in, so each test must
// leave it off again. These hold what is needed to do that after a failure.
let secret = "";
let spare: string[] = [];

const now = () => Math.floor(Date.now() / 30_000);
function codeAt(step: number, key = secret) {
  const bits = [...key].map(c => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const bytes = Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", bytes).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}
const wrongCode = () => {
  const near = [-2, -1, 0, 1, 2].map(away => codeAt(now() + away));
  return ["000000", "111111", "222222", "333333", "444444", "555555"].find(code => !near.includes(code))!;
};
const post = (api: APIRequestContext, action: string, data: object) => api.post("/api/auth/two-factor/" + action, { data });
const signIn = (api: APIRequestContext, second: object = {}) =>
  api.post("/api/auth/login", { data: { username: ADMIN_USER, password: ADMIN_PASS, ...second } });

/** Turn it on without the screens. Leaves this context signed in. */
async function turnOn(api: APIRequestContext) {
  expect((await signIn(api)).status()).toBe(200);
  const { key, setup } = await (await post(api, "setup", { password: ADMIN_PASS })).json();
  const { codes, ready } = await (await post(api, "verify", { setup, code: codeAt(now() - 1, key) })).json();
  expect((await post(api, "enable", { ready })).status()).toBe(200);
  secret = key;
  spare = codes;
}

async function passwordStep(page: Page) {
  await page.goto("/");
  await page.getByTestId("login-username").fill(ADMIN_USER);
  await page.getByTestId("login-password").fill(ADMIN_PASS);
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("login-code")).toBeFocused();
}

test.afterEach(async ({ playwright, baseURL }) => {
  if (!spare.length) return;
  const api = await playwright.request.newContext({ baseURL });
  expect((await signIn(api, { recovery: spare.pop() })).status()).toBe(200);
  expect((await post(api, "disable", { password: ADMIN_PASS, recovery: spare.pop() })).status()).toBe(200);
  spare = [];
  await api.dispose();
});

test("turning it on needs the password, a code and saved recovery codes", async ({ page, playwright, baseURL }) => {
  const other = await playwright.request.newContext({ baseURL });
  await signIn(other);
  await login(page);
  await page.goto("/settings/account");
  const box = page.getByTestId("two-factor"), steps = page.getByTestId("two-factor-steps");
  const next = page.getByTestId("two-factor-next");
  await expect(box.locator("[data-on=false]")).toBeVisible();
  await page.getByTestId("two-factor-switch").click();

  await expect(page.getByTestId("two-factor-password")).toBeFocused();
  await page.getByTestId("two-factor-password").fill("not-the-password");
  await next.click();
  await expect(steps.getByRole("alert")).toBeVisible();
  await page.getByTestId("two-factor-password").fill(ADMIN_PASS);
  await next.click();

  const key = (await page.getByTestId("two-factor-key").innerText()).replace(/\s/g, "");
  expect(key).toMatch(/^[A-Z2-7]{32}$/);
  await expect(steps.locator("svg.tf-qr")).toBeVisible();
  // A phone whose clock is ten minutes off is told so instead of "wrong code".
  await page.getByTestId("two-factor-code").fill(codeAt(now() + 20, key));
  await expect(steps.getByRole("alert")).toContainText("10");
  await page.getByTestId("two-factor-code").fill(codeAt(now() - 1, key));

  const codes = await page.getByTestId("two-factor-list").locator("li").allInnerTexts();
  expect(codes).toHaveLength(8);
  await expect(next).toBeDisabled();
  // Installations on plain http have no Clipboard API.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    document.addEventListener("copy", () => { (window as any).copied = (document.activeElement as HTMLTextAreaElement).value; });
  });
  await steps.locator(".tf-tools button").first().click();
  expect(await page.evaluate(() => (window as any).copied)).toBe(codes.join("\n"));
  await expect(steps.locator(".tf-tools .settings-ok")).not.toBeEmpty();
  // Leaving here leaves it off.
  expect((await signIn(other)).status()).toBe(200);
  const saved = page.waitForEvent("download");
  await steps.locator(".tf-tools button").last().click();
  expect((await saved).suggestedFilename()).toBe("dorack-recovery-codes.txt");
  await page.getByTestId("two-factor-kept").check();
  secret = key;
  spare = codes;
  await next.click();
  await expect(steps).toHaveCount(0);
  await expect(box.locator("[data-on=true]")).toBeVisible();
  await expect(page.getByTestId("two-factor-left")).toContainText("8");

  // This browser stays, every other one is out and needs the code.
  await expectSignedIn(page);
  expect((await other.get("/api/auth/me")).status()).toBe(401);
  const asked = await signIn(other);
  expect([asked.status(), (await asked.json()).error]).toEqual([401, "code_required"]);
  expect((await other.get("/api/auth/me")).status()).toBe(401);
  await other.dispose();
});

test("closing the window before the end leaves it off", async ({ page }) => {
  await login(page);
  await page.goto("/settings/account");
  await page.getByTestId("two-factor-switch").click();
  await page.getByTestId("two-factor-password").fill(ADMIN_PASS);
  await page.getByTestId("two-factor-next").click();
  const key = (await page.getByTestId("two-factor-key").innerText()).replace(/\s/g, "");
  await page.getByTestId("two-factor-code").fill(codeAt(now(), key));
  await expect(page.getByTestId("two-factor-list")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("two-factor-steps")).toHaveCount(0);
  await expect(page.getByTestId("settings-window")).toBeVisible();
  await expect(page.getByTestId("two-factor").locator("[data-on=false]")).toBeVisible();
  expect((await (await page.request.get("/api/auth/two-factor")).json()).enabledAt).toBeNull();
});

test("the sign-in screen asks for the code and accepts it once", async ({ page, request }) => {
  await turnOn(request);
  await passwordStep(page);
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);
  const code = page.getByTestId("login-code");
  await expect(code).toHaveAttribute("inputmode", "numeric");
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  await code.fill(wrongCode());
  await expect(page.getByTestId("login-error")).toBeVisible();
  await expect(code).toHaveValue("");
  const used = now();
  await code.fill(codeAt(used)); // six digits are enough, no button
  await expectSignedIn(page);
  // A typo of one's own is not reported as someone else's attempt.
  await expect(page.getByTestId("failed-sign-ins")).toHaveCount(0);
  expect((await (await page.request.get("/api/auth/me")).json()).failed).toBeNull();

  const again = await signIn(request, { code: codeAt(used) });
  expect([again.status(), (await again.json()).error]).toEqual([401, "code_used"]);
});

test("a recovery code signs in once, also from the screen", async ({ page, request }) => {
  await turnOn(request);
  const mine = spare.shift()!;
  await passwordStep(page);
  await page.getByTestId("login-switch").click();
  await page.getByTestId("login-code").fill(mine.toUpperCase().replaceAll("-", " "));
  await page.getByTestId("login-submit").click();
  await expectSignedIn(page);
  await page.goto("/settings/account");
  await expect(page.getByTestId("two-factor-left")).toContainText("7");
  const again = await signIn(request, { recovery: mine });
  expect([again.status(), (await again.json()).error]).toEqual([401, "recovery_invalid"]);
  // Two at the same moment: only one of them gets in.
  const both = spare.shift()!;
  const answers = await Promise.all([signIn(request, { recovery: both }), signIn(request, { recovery: both })]);
  expect(answers.map(answer => answer.status()).sort()).toEqual([200, 401]);
});

test("wrong codes are limited per account, and a recovery code still works", async ({ page, request }) => {
  await turnOn(request);
  for (let i = 0; i < 5; i++) expect((await signIn(request, { code: wrongCode() })).status()).toBe(401);
  const limited = await signIn(request, { code: codeAt(now()) });
  expect([limited.status(), (await limited.json()).error]).toEqual([429, "code_limited"]);
  expect((await signIn(request, { recovery: spare.shift() })).status()).toBe(200);

  // The next person to sign in properly hears about it, once.
  await passwordStep(page);
  await page.getByTestId("login-switch").click();
  await page.getByTestId("login-code").fill(spare.shift()!);
  await page.getByTestId("login-submit").click();
  const notice = page.getByTestId("failed-sign-ins");
  await expect(notice).toContainText("6");
  const seen = page.waitForResponse(r => r.url().endsWith("/two-factor/seen"));
  await notice.locator("button").last().click();
  expect((await seen).status()).toBe(200);
  await expect(page).toHaveURL(/settings\/account$/);
  await page.reload();
  await expect(page.getByTestId("two-factor-left")).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("new recovery codes replace the old ones only once they are saved", async ({ page, request }) => {
  await turnOn(request);
  await passwordStep(page);
  await page.getByTestId("login-code").fill(codeAt(now()));
  await expectSignedIn(page);
  await page.goto("/settings/account");
  const ask = async () => {
    await page.getByTestId("two-factor-codes").click();
    await page.getByTestId("two-factor-password").fill(ADMIN_PASS);
    await page.getByTestId("two-factor-steps").locator(".tf-link").click();
    await page.getByTestId("two-factor-code").fill(spare.shift()!);
    await page.getByTestId("two-factor-next").click();
    await expect(page.getByTestId("two-factor-list")).toBeVisible();
    return page.getByTestId("two-factor-list").locator("li").allInnerTexts();
  };
  await expect(page.getByTestId("two-factor-left")).toBeVisible();
  const dropped = await ask();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("two-factor-left")).toContainText("7");
  expect((await signIn(request, { recovery: dropped[0] })).status()).toBe(401);

  const fresh = await ask();
  const old = spare[0];
  await page.getByTestId("two-factor-kept").check();
  await page.getByTestId("two-factor-next").click();
  await expect(page.getByTestId("two-factor-left")).toContainText("8");
  spare = fresh;
  expect((await signIn(request, { recovery: old })).status()).toBe(401);
});

test("turning it off needs the password and a code", async ({ page, request }) => {
  await turnOn(request);
  for (const [body, status, error] of [
    [{ password: "not-the-password", recovery: spare[0] }, 403, "password"],
    [{ password: ADMIN_PASS }, 403, "code_invalid"],
    [{ password: ADMIN_PASS, code: wrongCode() }, 403, "code_invalid"],
    [{ password: ADMIN_PASS, recovery: "0000-0000-0000-0000" }, 403, "recovery_invalid"],
  ] as const) {
    const answer = await post(request, "disable", body);
    expect([answer.status(), (await answer.json()).error]).toEqual([status, error]);
  }
  await passwordStep(page);
  await page.getByTestId("login-code").fill(codeAt(now()));
  await expectSignedIn(page);
  await page.goto("/settings/account");
  await page.getByTestId("two-factor-switch").click();
  await page.getByTestId("two-factor-password").fill(ADMIN_PASS);
  await page.getByTestId("two-factor-code").fill(codeAt(now() + 1));
  await page.getByTestId("two-factor-next").click();
  await expect(page.getByTestId("two-factor").locator("[data-on=false]")).toBeVisible();
  spare = [];
  expect((await signIn(request)).status()).toBe(200);
});

test("nothing about it answers without a session, and sealed setups stay with their step", async ({ request }) => {
  expect((await request.get("/api/auth/two-factor")).status()).toBe(401);
  for (const action of ["setup", "verify", "enable", "disable", "codes", "codes-saved", "seen"]) {
    expect((await post(request, action, { password: ADMIN_PASS })).status(), action).toBe(401);
  }
  await signIn(request);
  const { setup } = await (await post(request, "setup", { password: ADMIN_PASS })).json();
  // The first half of a setup must not pass for the second.
  expect((await post(request, "enable", { ready: setup })).status()).toBe(409);
  expect((await post(request, "enable", { ready: setup.slice(0, -4) + "AAAA" })).status()).toBe(409);
  expect((await post(request, "disable", { password: ADMIN_PASS, code: "123456" })).status()).toBe(409);
});

test("a made-up X-Forwarded-For does not buy more attempts", async ({ baseURL }) => {
  test.skip(process.platform !== "linux" || !/127\.0\.0\.1|localhost/.test(baseURL!), "needs a second loopback address");
  // An address of its own, so that using up the limit locks nobody else out.
  const localAddress = "127.77." + Math.floor(Math.random() * 256) + "." + (1 + Math.floor(Math.random() * 250));
  const { port } = new URL(baseURL!);
  const attempt = (i: number) => new Promise<number>((resolve, reject) => {
    const req = rawRequest({ host: "127.0.0.1", port, path: "/api/auth/login", method: "POST", localAddress,
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113." + i } },
    res => { res.resume(); resolve(res.statusCode!); });
    req.on("error", reject);
    req.end(JSON.stringify({ username: ADMIN_USER, password: "not-the-password" }));
  });
  const answers: number[] = [];
  for (let i = 1; i <= 12; i++) answers.push(await attempt(i));
  expect(answers).toEqual([...Array(10).fill(401), 429, 429]);
});
