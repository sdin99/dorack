import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

// Updating Dorack from its page. The answers are made up here, because an image
// for a test has no version. What the server does with a request is tried by
// scripts/test-dorack-update.mjs, and what an agent does by test-agent-dorack.mjs.
const api = "**/api/notifications", OWN = "0.22.0", NEXT = "0.23.0";
type Last = { from: string; to: string; by: string; at: string; state: string; reason?: string; step: number | null; waits: boolean };
const last = (more: Partial<Last> = {}): Last => ({ from: OWN, to: NEXT, by: "admin", at: new Date().toISOString(), state: "sent", step: null, waits: false, ...more });

/** A Dorack with something newer, seen from the page that is open. */
async function made(page: Page, { signed = true, second = true, installation = "compose" } = {}) {
  const now = { own: OWN, ready: true, last: null as Last | null, away: false, answer: { status: 202, json: {} as object }, sent: [] as unknown[] };
  const newer = { version: NEXT, publishedAt: "2026-12-31T01:00:00.000Z", ...(signed && { signed }) };
  await page.route(api, route => route.fulfill({ json: { available: true, baseUrl: null, mail: null, reports: { on: true, hour: 8 }, channels: [], pulse: null,
    version: { on: true, own: now.own, installation, commit: null, overlay: null, backup: "off", newer: now.own === OWN ? newer : null } } }));
  await page.route("**/api/auth/two-factor", route => route.request().method() === "GET" ? route.fulfill({ json: { enabledAt: second ? "2026-12-01T00:00:00.000Z" : null } }) : route.fallback());
  await page.route(api + "/version/update", route => {
    if (now.away) return route.abort("connectionrefused");
    if (route.request().method() === "GET") return route.fulfill({ json: { own: now.own, ready: now.ready, last: now.last } });
    now.sent.push(route.request().postDataJSON());
    if (now.answer.status === 202) now.last = last();
    return route.fulfill(now.answer);
  });
  return now;
}
async function open(page: Page) {
  await page.goto("/");
  await page.locator("#alert-bell").click();
  await page.getByTestId("version-notice").click();
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});

test("the button updates Dorack, and the page finds its way back", async ({ page }) => {
  const now = await made(page);
  await open(page);
  const window = page.getByRole("dialog"), code = window.getByLabel("인증 앱의 6자리 번호"), go = window.getByRole("button", { name: "업데이트" });
  await expect(window.getByRole("heading")).toHaveText("새 버전 0.23.0");
  await expect(window).toContainText("업데이트하는 동안 잠시 끊깁니다.");
  await expect(window.locator("pre")).toHaveCount(0);
  await expect(code).toBeFocused();
  await expect(go).toBeDisabled();
  now.answer = { status: 403, json: { error: "code_invalid", left: 4 } };
  await code.fill("111111");
  await go.click();
  await expect(window.getByRole("alert")).toContainText("4번 더 틀리면 로그아웃됩니다.");
  await expect(code).toBeFocused();
  now.answer = { status: 202, json: {} };
  await code.fill("222222");
  await go.click();
  expect(now.sent).toEqual([{ version: NEXT, code: "111111" }, { version: NEXT, code: "222222" }]);

  const step = (name: string) => window.getByRole("listitem").filter({ hasText: name });
  await expect(window.getByRole("heading")).toHaveText("0.23.0 버전으로 업데이트 중");
  await expect(step("새 버전 받기")).toHaveAttribute("data-state", "now");
  await expect(window.getByRole("button", { name: "닫기" })).toBeFocused();
  now.last = last({ step: 2 });
  await expect(step("백업")).toHaveAttribute("data-state", "now");
  await expect(step("새 버전 받기").getByRole("img", { name: "완료" })).toBeVisible();
  // Nobody answers now. That is a part of it.
  now.away = true;
  await expect(step("새 버전 시작")).toContainText("다시 연결하는 중");
  // What it knows right after its start may be from before the backup.
  now.away = false;
  await expect(window).not.toContainText("다시 연결하는 중");
  await expect(step("새 버전 시작")).toHaveAttribute("data-state", "now");
  now.away = true;
  await expect(window).toContainText("다시 연결하는 중");
  // It goes on without this window.
  await page.keyboard.press("Escape");
  await expect(window).toHaveCount(0);
  await page.locator("#alert-bell").click();
  Object.assign(now, { away: false, last: last({ step: 3 }) });
  await page.getByTestId("version-notice").click();
  await expect(step("새 버전 시작")).toHaveAttribute("data-state", "now");
  await expect(window).not.toContainText("다시 연결하는 중");

  Object.assign(now, { own: NEXT, last: last({ state: "done" }) });
  await expect(window.getByRole("heading")).toHaveText("0.23.0 버전으로 업데이트했습니다");
  await expect(window).toContainText("0.22.0 버전의 백업은 서버의 backups 폴더에 있습니다.");
  // The page is still the one from before.
  const again = page.waitForEvent("load");
  await window.getByRole("button", { name: "새로고침" }).click();
  await again;
  await expect(page.locator("#alert-bell")).toBeVisible();
  await expect(window).toHaveCount(0);
});

test("one that did not work says why, and what can be done", async ({ page }) => {
  // A Linux inside of Windows looks like Windows, and can have an agent.
  const now = await made(page, { installation: "windows" }), window = page.getByRole("dialog"), heading = window.getByRole("heading");
  now.last = last();
  await open(page);
  await expect(heading).toHaveText("0.23.0 버전으로 업데이트 중");
  now.last = last({ state: "failed", reason: "stopped", waits: true });
  await expect(heading).toHaveText("업데이트하지 못했습니다");
  await expect(window).toContainText("0.23.0 버전이 시작되지 않아 0.22.0 버전으로 되돌렸습니다. 데이터는 업데이트 직전 그대로입니다. 24시간 뒤에 다시 시도할 수 있습니다.");
  await expect(window.locator("pre")).toHaveText('sudo journalctl -u "dorack-agent*" -n 50');
  // Until then only by hand.
  await expect(window.getByRole("button", { name: "다시 시도" })).toHaveCount(0);
  await window.getByRole("button", { name: "명령으로 업데이트" }).click();
  await expect(window.locator("pre")).toContainText("docker compose up -d --wait");
  await page.keyboard.press("Escape");

  now.last = last({ state: "failed", reason: "disk" });
  await open(page);
  await expect(window).toContainText("디스크 공간이 부족해");
  await expect(window.locator("pre")).toHaveCount(0);
  await window.getByRole("button", { name: "다시 시도" }).click();
  await expect(window.getByLabel("인증 앱의 6자리 번호")).toBeFocused();
  now.answer = { status: 409, json: { error: "unavailable" } };
  await window.getByLabel("인증 앱의 6자리 번호").fill("333333");
  await window.getByRole("button", { name: "업데이트" }).click();
  await expect(window.getByRole("alert")).toContainText("에이전트가 연결되어 있지 않거나");
  await page.keyboard.press("Escape");

  now.last = last({ state: "failed", reason: "changed" });
  await open(page);
  await expect(window).toContainText("compose.yaml을 직접 수정한 서버여서");
  await expect(window.getByRole("link", { name: "업데이트 방법" })).toHaveAttribute("href", "https://dorack.dev/ko/docs/backup/#업데이트");
  await page.keyboard.press("Escape");
  // One of an earlier version says nothing about this one.
  now.last = last({ to: "0.22.1", state: "failed", reason: "stopped" });
  await open(page);
  await expect(heading).toHaveText("새 버전 0.23.0");
});

test("without what the button needs, there is the command and a word on what is missing", async ({ page }) => {
  const window = page.getByRole("dialog"), command = window.locator("pre");
  const now = await made(page, { second: false });
  await open(page);
  await expect(command).toContainText("sh update.sh");
  await expect(window).toContainText("먼저 2차 인증을 켜야 합니다.");
  await window.getByRole("button", { name: "2차 인증 설정" }).click();
  await expect(page).toHaveURL(/\/settings\/account$/);
  await expect(page.getByTestId("new-version")).toHaveCount(0);

  await page.unrouteAll();
  Object.assign(await made(page), { ready: false });
  await open(page);
  await expect(command).toBeVisible();
  await expect(window.getByRole("link", { name: "허용하는 방법" })).toHaveAttribute("href", "https://dorack.dev/ko/docs/agent/#도락-업데이트");
  await page.unrouteAll();
  // Nobody signed this one, so no agent would take it. There is nothing to set up either.
  await made(page, { signed: false });
  await open(page);
  await expect(command).toBeVisible();
  await expect(window.getByRole("link", { name: "허용하는 방법" })).toHaveCount(0);
  await expect(window.getByLabel("인증 앱의 6자리 번호")).toHaveCount(0);
  await page.unrouteAll();
  // Elsewhere there is no such agent, and nobody asks for one.
  await made(page, { installation: "kubernetes" });
  await open(page);
  await expect(window).toContainText("ref");
  await expect(window.getByRole("link", { name: "허용하는 방법" })).toHaveCount(0);
  expect(now.sent).toEqual([]);
});
