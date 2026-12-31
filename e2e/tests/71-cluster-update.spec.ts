import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

// A newer version where Dorack runs on Kubernetes: the update is a pull request in
// the repository that the cluster is deployed from. The answers are made up here,
// because this Dorack does not run on Kubernetes. Nothing here reaches GitHub. What
// the workflow does is tried by scripts/test-update-overlay.mjs.
const api = "**/api/notifications", OWN = "0.23.0", NEXT = "0.24.0", commit = "0a".repeat(20), digest = "sha256:" + "4c".repeat(32);
type Overlay = { repo: string; path: string };

async function made(page: Page, { signed = true, overlay = null as Overlay | null, backup = "on" } = {}) {
  const now = { overlay, backup, status: 200, sent: [] as unknown[] };
  await page.route(api, route => route.fulfill({ json: { available: true, baseUrl: null, mail: null, reports: { on: true, hour: 8 }, channels: [], pulse: null,
    version: { on: true, own: OWN, installation: "kubernetes", commit, overlay: now.overlay, backup: now.backup, newer: { version: NEXT, publishedAt: "2027-01-20T01:00:00.000Z", digest, ...(signed && { signed }) } } } }));
  await page.route(api + "/version/overlay", route => {
    const body = route.request().method() === "DELETE" ? null : route.request().postDataJSON() as Overlay;
    now.sent.push(body);
    if (now.status === 200) now.overlay = body;
    return route.fulfill({ status: now.status, json: { overlay: body } });
  });
  // An update through an agent is for a server with Docker.
  await page.route(api + "/version/update", () => { throw new Error("nobody should ask for an agent"); });
  return now;
}
const saved: Overlay = { repo: "example/cluster", path: "apps/dorack" };
const row = (page: Page) => page.getByTestId("overlay"), form = (page: Page) => page.getByTestId("overlay-setup");
async function notice(page: Page) {
  await page.goto("/");
  await page.locator("#alert-bell").click();
  await page.getByTestId("version-notice").click();
  return page.getByRole("dialog", { name: "새 버전 " + NEXT });
}
const fits = async (page: Page) => expect(await page.locator("dialog[open]").last().evaluate(box => box.scrollWidth <= box.clientWidth)).toBe(true);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});

test("the settings give the file for the repository and keep only where that is", async ({ page }) => {
  const now = await made(page);
  await page.goto("/settings/notifications");
  await expect(row(page)).toContainText("새 버전이 나올 때 업데이트 PR을 자동으로 만들 수 있습니다.");
  await row(page).getByRole("button", { name: "연결" }).click();
  const repo = form(page).getByLabel("GitHub 저장소"), path = form(page).getByLabel("오버레이 폴더"), file = form(page).locator("pre"), save = form(page).getByRole("button", { name: "저장" });
  await expect(repo).toBeFocused();
  await expect(file).toContainText(`uses: sdin99/dorack/packaging/update-overlay@${commit} # v${OWN}`);
  await expect(file).not.toContainText("overlay:");
  await fits(page);

  // What is wrong is said where it was typed.
  await repo.fill("https://gitlab.com/example/cluster");
  await save.click();
  await expect(form(page).getByRole("alert")).toHaveText("GitHub 저장소 주소를 확인하세요.");
  await expect(repo).toBeFocused();
  await repo.fill("https://github.com/example/cluster.git");
  await expect(form(page).getByRole("alert")).toHaveCount(0);
  await path.fill("../elsewhere");
  await save.click();
  await expect(form(page).getByRole("alert")).toContainText("폴더 경로를 확인하세요.");
  await expect(path).toBeFocused();
  expect(now.sent).toEqual([]);

  await path.fill("/apps/dorack/");
  await expect(file).toContainText('overlay: "apps/dorack"');
  await expect(form(page).getByRole("link", { name: "Actions 설정 열기" })).toHaveAttribute("href", "https://github.com/example/cluster/settings/actions");
  await page.evaluate(() => { document.execCommand = () => true; });
  await form(page).getByRole("button", { name: "파일 내용 복사" }).click();
  await expect(form(page).getByRole("status").first()).not.toBeEmpty();

  // It stays open when it could not be saved.
  now.status = 500;
  await save.click();
  await expect(form(page).getByRole("alert")).toBeVisible();
  now.status = 200;
  await save.click();
  await expect(form(page)).toHaveCount(0);
  expect(now.sent).toEqual([saved, saved]);
  await expect(row(page)).toContainText("github.com/example/cluster의 apps/dorack");
  const change = row(page).getByRole("button", { name: "변경" });
  await expect(change).toBeFocused();

  await change.click();
  await expect(repo).toHaveValue("https://github.com/example/cluster");
  await expect(path).toHaveValue("apps/dorack");
  await fits(page);
  await form(page).getByRole("button", { name: "연결 해제" }).click();
  await expect(form(page)).toHaveCount(0);
  expect(now.sent[2]).toBeNull();
  await expect(row(page).getByRole("button", { name: "연결" })).toBeFocused();
});

test("a new version leads to its pull request, and says what happens to the data", async ({ page }) => {
  const now = await made(page, { overlay: saved });
  let window = await notice(page);
  await expect(window.locator("dd")).toHaveText(["github.com/example/cluster의 apps/dorack", "적용하는 동안 잠시 끊깁니다.", "새 버전을 시작하기 직전에 클러스터에 저장합니다. 최근 3개를 보관합니다.",
    `이 화면도 열리지 않습니다. GitHub에서 PR을 되돌리면 ${OWN} 버전으로 돌아옵니다.`]);
  const open = window.getByRole("link", { name: "업데이트 PR 열기" });
  await expect(open).toHaveAttribute("href", /^https:\/\/github\.com\/example\/cluster\/pulls\?q=/);
  expect(new URL((await open.getAttribute("href"))!).searchParams.get("q")).toBe(`is:pr is:open in:title "Update Dorack to ${NEXT}"`);
  await expect(window.getByRole("link", { name: "지금 만들기" })).toHaveAttribute("href", "https://github.com/example/cluster/actions/workflows/dorack-update.yml");
  await expect(window).not.toContainText("digest");
  await fits(page);
  await window.getByRole("button", { name: "닫기" }).click();
  await expect(page.locator("#alert-bell")).toBeFocused();

  // An update without a backup is said, and one that would stop at it as well.
  now.backup = "off";
  window = await notice(page);
  await expect(window).toContainText("자동으로 백업하지 않습니다.");
  await expect(window.getByRole("link", { name: "백업 방법" })).toHaveAttribute("href", "https://dorack.dev/ko/docs/backup/#업데이트-직전-백업");
  now.backup = "unable";
  window = await notice(page);
  await expect(window).toContainText("이대로 업데이트하면 새 버전이 시작되지 않습니다.");
  await expect(window.getByRole("link", { name: "백업 설정 확인" })).toHaveAttribute("href", "https://dorack.dev/ko/docs/backup/#업데이트-직전-백업");
});

test("without a repository, or without a signature, it shows the values to change by hand", async ({ page }) => {
  const now = await made(page, { signed: false, overlay: saved, backup: "off" });
  let window = await notice(page);
  await expect(window).toContainText("공식 서명이 없는 버전이라 업데이트 PR을 만들지 않습니다.");
  await expect(window.locator("dd")).toHaveText(["v" + NEXT, digest]);
  await expect(window.getByRole("link", { name: "업데이트 PR 열기" })).toHaveCount(0);

  now.overlay = null;
  window = await notice(page);
  await expect(window.locator("dd")).toHaveText(["v" + NEXT, digest]);
  await fits(page);
  // Connecting leads back to the window, now with what it can do.
  await window.getByRole("button", { name: "배포 저장소 연결" }).click();
  await form(page).getByRole("button", { name: "취소" }).click();
  await expect(window).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("#alert-bell")).toBeFocused();
});
