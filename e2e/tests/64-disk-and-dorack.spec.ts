import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

// What a connection sends, the signal that tells when Dorack itself stops, and
// the newer version. Nothing here reaches Discord, GitHub or a service outside.
const api = "/api/notifications", hook = "https://discord.com/api/webhooks/123456789012345678/" + "e2eExampleOnly_".repeat(4) + "00000000";
type Saved = { channels: { id: string; name: string; gets: string[] }[]; pulse: { host: string } | null };
const read = async (page: Page) => await (await page.request.get(api)).json() as Saved;
async function clean(page: Page) {
  for (const { id, name } of (await read(page)).channels) if (name.startsWith("e2e-")) await page.request.delete(`${api}/${id}`);
  await page.request.delete(api + "/pulse");
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  await clean(page);
});
test.afterEach(async ({ page }) => clean(page));

test("a new connection hears of nodes, jobs and disks, and one from before only of nodes until somebody says so", async ({ page }) => {
  // Without a word about it, as a connection was saved before there was a choice.
  expect((await page.request.post(api, { data: { kind: "discord", name: "e2e-전부터", address: hook, tags: null, lang: "ko" } })).ok()).toBe(true);
  await page.goto("/settings/notifications");
  const old = page.locator('[data-channel="e2e-전부터"]'), form = page.getByTestId("channel-form"), save = page.getByTestId("channel-save");
  const alerts = page.getByTestId("gets-alerts"), jobs = page.getByTestId("gets-jobs"), disk = page.getByTestId("gets-disk");
  await expect(old).toContainText("Discord · 노드 상태 · 모든 노드");

  await page.getByTestId("channel-add").click();
  await page.getByTestId("messenger-discord").click();
  for (const one of [alerts, jobs, disk]) await expect(one).toBeChecked();
  await expect(page.getByTestId("gets-week")).toHaveCount(0);
  await expect(form).toContainText("모든 노드를 알림에 담습니다.");
  await form.getByLabel("이름").fill("e2e-새 연결");
  await page.getByTestId("channel-address").fill(hook);
  for (const one of [alerts, jobs, disk]) await one.uncheck();
  await expect(save).toBeDisabled();
  await disk.check();
  await save.click();
  await expect(page.locator('[data-channel="e2e-새 연결"]')).toContainText("Discord · 디스크 용량 · 모든 노드");

  await old.getByRole("button").click();
  await expect(alerts).toBeChecked();
  await expect(jobs).not.toBeChecked();
  await expect(disk).not.toBeChecked();
  await disk.check();
  await save.click();
  await expect(old).toContainText("Discord · 노드 상태, 디스크 용량 · 모든 노드");
  expect((await read(page)).channels.find(one => one.name === "e2e-전부터")!.gets).toEqual(["alerts", "disk"]);
});

test("the signal is tried first, its address is not shown again, and it can be taken away", async ({ page, baseURL }) => {
  await page.goto("/settings/notifications");
  const form = page.getByTestId("pulse"), address = page.getByTestId("pulse-address"), connect = page.getByTestId("pulse-connect");
  // It needs no connection to a messenger.
  await expect(form).toContainText("도락이 멈췄을 때");
  await expect(form.getByRole("link", { name: /설정 방법/ })).toHaveAttribute("href", /^https:\/\/dorack\.dev\/ko\/docs\/notifications\/#/);
  await expect(connect).toBeDisabled();
  await expect(address).toHaveAttribute("type", "password");
  await address.fill("hc-ping.com/abc");
  await connect.click();
  await expect(form.getByRole("alert")).toContainText("http:// 또는 https://로 시작하는 URL을 입력하세요.");
  // Nothing listens there.
  await address.fill("http://127.0.0.1:9/e2e-secret");
  await connect.click();
  await expect(form.getByRole("alert")).toContainText("연결할 수 없습니다.");
  await expect(address).toHaveValue("http://127.0.0.1:9/e2e-secret");
  expect((await read(page)).pulse).toBeNull();
  // Dorack itself answers here, but does not know the address.
  await address.fill(`${baseURL}/api/e2e-secret`);
  await connect.click();
  await expect(form.getByRole("alert")).toBeVisible();
  expect((await read(page)).pulse).toBeNull();
  await address.fill(`${baseURL}/api/health?token=e2e-secret`);
  await connect.click();
  await expect(form).toContainText(new URL(baseURL!).host);
  await expect(form).toContainText("1분마다 신호를 보내고 있습니다 · 마지막 전송");
  await expect(page.getByTestId("pulse-remove")).toBeFocused();
  expect(await (await page.request.get(api)).text()).not.toContain("e2e-secret");
  await page.reload();
  await page.getByTestId("pulse-remove").click();
  await expect(address).toBeFocused();
  await expect(address).toHaveValue("");
  expect((await read(page)).pulse).toBeNull();
});

const plain = { available: true, baseUrl: null, mail: null, reports: { on: true, hour: 8 }, channels: [], pulse: null, version: { on: false, own: "0.17.1", newer: null } };
test("a signal that does not arrive says since when and why", async ({ page }) => {
  await page.route("**" + api, route => route.fulfill({ json: { ...plain, pulse: { host: "hc-ping.com", sentAt: null, failing: { since: new Date().toISOString(), error: "timeout" } } } }));
  await page.goto("/settings/notifications");
  await expect(page.getByTestId("pulse").getByRole("alert")).toHaveText(/^\d\d:\d\d부터 신호를 보내지 못했습니다 · 응답이 없습니다\.$/);
});

test("a newer version is a dot at the bell and a line in the list, until Dorack is updated", async ({ page }) => {
  // An image that was built for a test has no version.
  await page.goto("/settings/notifications");
  await expect(page.getByTestId("version-check")).toBeDisabled();
  await expect(page.locator(".nc-version")).toContainText("버전 번호가 없어");

  let version: { on: boolean; own: string; newer: { version: string; publishedAt: string } | null } = { on: false, own: "0.17.1", newer: null };
  const asked: unknown[] = [];
  await page.route("**" + api, route => route.fulfill({ json: { ...plain, version } }));
  await page.route("**" + api + "/settings", route => {
    asked.push(route.request().postDataJSON());
    version = { on: true, own: "0.17.1", newer: { version: "0.18.0", publishedAt: "2026-12-30T01:00:00.000Z" } };
    return route.fulfill({ json: { version } });
  });
  await page.goto("/settings/notifications");
  const check = page.getByTestId("version-check");
  await expect(page.locator(".nc-version")).toContainText("지금 버전은 0.17.1입니다.");
  await expect(check).toHaveAttribute("aria-checked", "false");
  await check.click();
  await expect(check).toHaveAttribute("aria-checked", "true");
  expect(asked).toEqual([{ versionCheck: true }]);

  await page.route("**/api/alerts*", route => route.fulfill({ json: [] }));
  await page.goto("/");
  const bell = page.locator("#alert-bell"), dot = page.getByTestId("news");
  await expect(dot).toBeVisible();
  await expect(bell).toHaveAttribute("aria-label", /안내/);
  await bell.click();
  const row = page.getByTestId("version-notice");
  await expect(row).toContainText("도락 0.18.0 버전이 나왔습니다");
  await expect(row).toContainText("지금 버전 0.17.1");
  await expect(row).toHaveAttribute("href", "https://github.com/sdin99/dorack/releases/tag/v0.18.0");
  await expect(page.locator('[data-alert-group="info"] h3')).toHaveText("안내");
  // The keyboard gets to it and does not leave the list.
  await page.keyboard.press("Shift+Tab");
  await expect(row).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator(".fs-overlay--alerts header button")).toBeFocused();
  await expect(dot).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.reload();
  await bell.click();
  await expect(row).toBeVisible();
  await expect(dot).toHaveCount(0);
});
