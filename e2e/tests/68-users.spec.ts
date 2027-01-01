import type { Browser, Page } from "@playwright/test";
import { setup } from "./agent.js";
import { ADMIN_PASS, ADMIN_USER, expect, expectSignedIn, login, test } from "./fixtures.js";
import { misfits, openLonger } from "./longer.js";

// Who may ask the server for what is tried by scripts/test-access.mjs. Here is
// what people see of it.
const PASS = "a-password-for-the-tests";
type Role = "admin" | "editor" | "viewer";
const nodes: Awaited<ReturnType<typeof setup>>[] = [], people: string[] = [];
const english = (page: Page) => page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
const node = async (page: Page) => { const one = await setup(page.request); nodes.push(one); return one; };
const row = (page: Page, name: string) => page.locator(`[data-user="${name}"]`);
const settings = (page: Page) => page.getByTestId("settings-window");

/** Somebody else, on a browser of their own. */
async function stranger(browser: Browser) {
  const page = await (await browser.newContext()).newPage();
  await english(page);
  return page;
}
async function invite(page: Page, username: string, role: Role) {
  const r = await page.request.post("/api/users", { data: { username, role, password: ADMIN_PASS } });
  expect(r.status()).toBe(201);
  const { id, token } = await r.json();
  people.push(id);
  return { id: id as string, token: token as string };
}
async function join(browser: Browser, admin: Page, username: string, role: Role) {
  const { id, token } = await invite(admin, username, role), page = await stranger(browser);
  expect((await page.request.post("/api/auth/invite/accept", { data: { token, password: PASS } })).ok()).toBe(true);
  return { id, page };
}
async function openNode(page: Page, id: string, tab?: string) {
  await page.goto("/?node=" + id);
  await page.locator(".sheet-tabs").waitFor();
  // On a phone the sheet opens halfway.
  if (await page.locator(".sheet-expand").isVisible()) await page.locator(".sheet-expand").click();
  if (tab) await page.locator(`.sheet-tabs [data-tab="${tab}"]`).click();
}

test.beforeEach(async ({ page }) => english(page));
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  for (const id of people.splice(0)) expect([200, 404], "could not delete a user").toContain((await page.request.post(`/api/users/${id}/delete`, { data: { password: ADMIN_PASS } })).status());
  for (const one of nodes.splice(0)) expect((await one.remove()).ok(), "could not remove " + one.id).toBe(true);
});

test("somebody is invited, looks around, may do more, and is locked out", async ({ page, browser }, info) => {
  const name = "visitor-" + info.project.name;
  await login(page);
  const one = await node(page);
  await page.goto("/settings/users");
  await expect(row(page, ADMIN_USER)).toContainText("Administrator");
  await page.getByTestId("user-add").click();
  await page.getByTestId("user-name").fill("two words");
  await page.getByTestId("role-viewer").click();
  await page.getByTestId("user-submit").click();
  await expect(page.getByTestId("user-dialog").getByRole("alert")).toContainText("without spaces");
  await page.getByTestId("user-name").fill(name);
  await page.getByTestId("user-submit").click();
  const link = await page.getByTestId("user-link").innerText();
  await page.getByTestId("user-done").click();
  await expect(row(page, name)).toContainText("Invited");
  const { users } = await (await page.request.get("/api/users")).json();
  people.push(users.find((one: { username: string }) => one.username === name).id);

  // The link signs them in, once.
  const guest = await stranger(browser);
  await guest.goto(link);
  await expect(guest.getByRole("heading", { name: "Choose a password for " + name })).toBeVisible();
  await guest.getByTestId("invite-password").fill(PASS);
  await guest.getByTestId("invite-again").fill(PASS + "!");
  await expect(guest.getByTestId("invite-submit")).toBeDisabled();
  await guest.getByTestId("invite-again").fill(PASS);
  await guest.getByTestId("invite-submit").click();
  await expect(guest.locator(".map-toolbar")).toBeVisible();
  await expect(guest).toHaveURL(/:\d+\/$/);
  await expectSignedIn(guest);
  const late = await stranger(browser);
  await late.goto(link);
  await expect(late.getByTestId("invite-over")).toBeVisible();

  // Nothing to change, and no way to it by address either.
  await openNode(guest, one.id);
  await expect(guest.locator(".sheet-head-name")).toHaveText(one.id);
  await expect(guest.locator(".sheet-kebab, .nd-tags-add")).toHaveCount(0);
  await guest.locator(".sheet-head-name").dblclick();
  await expect(guest.locator(".sheet-head-name-input")).toHaveCount(0);
  await guest.locator('.sheet-tabs [data-tab="monitor"]').click();
  await expect(guest.locator(".sheet").getByRole("button", { name: /^Add|maintenance/i })).toHaveCount(0);
  await guest.locator('.sheet-tabs [data-tab="links"]').click();
  await expect(guest.locator(".cx-list")).toBeVisible();
  await expect(guest.locator(".cx-list button")).toHaveCount(0);
  await guest.goto("/runbooks");
  await expect(guest.locator(".rb-fs")).toBeVisible();
  await expect(guest.getByRole("button", { name: /new runbook/i })).toHaveCount(0);
  await guest.goto("/settings/users");
  await expect(settings(guest).locator(".settings-nav-item")).toHaveText(["Appearance & language", "Account"]);
  await expect(guest.getByTestId("users")).toHaveCount(0);
  expect((await guest.request.get("/api/users")).status()).toBe(403);
  expect((await guest.request.delete("/api/nodes/" + one.id)).status()).toBe(403);

  // Another role is there without a new page.
  await openNode(guest, one.id);
  await row(page, name).getByTestId("user-change").click();
  await page.getByTestId("role-editor").click();
  await page.getByTestId("user-save").click();
  await expect(row(page, name)).toContainText("Editor");
  await expect(guest.locator(".sheet-kebab")).toBeVisible();
  await expect(guest.locator(".nd-tags-add")).toBeVisible();

  // More rights take the password of whoever gives them.
  await row(page, name).getByTestId("user-change").click();
  await page.getByTestId("role-admin").click();
  await page.getByTestId("user-save").click();
  await page.getByTestId("user-password").fill("not-the-password");
  await page.getByTestId("user-confirm").click();
  await expect(page.getByTestId("user-dialog").getByRole("alert")).toHaveText("Your password is not correct.");
  await page.keyboard.press("Escape");

  // Out at once, and not in again.
  await page.getByTestId("user-suspend").click();
  await page.getByTestId("user-confirm").click();
  await expect(row(page, name)).toContainText("Suspended since");
  await expect(guest.getByTestId("login-username")).toBeVisible();
  await guest.getByTestId("login-username").fill(name);
  await guest.getByTestId("login-password").fill(PASS);
  await guest.getByTestId("login-submit").click();
  await expect(guest.getByRole("alert")).toContainText("This account is suspended.");

  await page.getByTestId("user-resume").click();
  await expect(page.getByTestId("user-suspend")).toBeVisible();
  await guest.getByTestId("login-password").fill(PASS);
  await guest.getByTestId("login-submit").click();
  await expect(guest.locator(".map-toolbar")).toBeVisible();

  await page.getByTestId("user-delete").click();
  await page.getByTestId("user-password").fill(ADMIN_PASS);
  await page.getByTestId("user-confirm").click();
  await expect(row(page, name)).toHaveCount(0);
  await expect(guest.getByTestId("login-username")).toBeVisible();

  // All of it is on record, by name.
  await page.getByTestId("users-log").click();
  const log = page.getByTestId("activity-row");
  await expect(log.first()).toContainText("Deleted user");
  await expect(log.filter({ hasText: "Accepted invite" }).first()).toContainText(name);
  await page.getByTestId("activity-group").click();
  await page.getByRole("option", { name: "Nodes, agents", exact: true }).click();
  await expect(log.filter({ hasText: "Added node" }).first()).toContainText(one.id);
  await expect(log.filter({ hasText: "Signed in" })).toHaveCount(0);
});

test("another device is signed out from the account page", async ({ page, browser }) => {
  await login(page);
  const other = await stranger(browser);
  await login(other);
  await page.goto("/settings/account");
  await expect(page.getByTestId("account-role")).toHaveText("Administrator");
  const devices = page.getByTestId("device");
  await expect(devices.first()).toContainText("This device");
  await expect(devices.first().getByTestId("device-end")).toHaveCount(0);
  await devices.nth(1).getByTestId("device-end").click();
  await expect.poll(async () => (await other.request.get("/api/auth/me")).status()).toBe(401);
  await expect(other.getByTestId("login-username")).toBeVisible();
  await expectSignedIn(page);
});

test("two people with the same thing open do not overwrite each other", async ({ page, browser }, info) => {
  await login(page);
  const one = await node(page), { page: second } = await join(browser, page, "second-" + info.project.name, "editor");
  const job = { name: "Backup", schedule: { every: "day", at: "02:00" }, zone: "UTC", grace: 60 };
  const made = await page.request.post("/api/jobs", { data: { nodeId: one.id, ...job } });
  expect(made.status()).toBe(201);
  const { id } = await made.json(), jobs = async () => (await (await page.request.get("/api/jobs")).json()).jobs.find((it: { id: string }) => it.id === id);

  await second.goto(`/?node=${one.id}&job=${id}`);
  const panel = second.getByTestId("job-panel");
  await panel.getByRole("button", { name: "Change settings", exact: true }).click();
  await panel.getByTestId("job-name").fill("Theirs");
  expect((await page.request.patch("/api/jobs/" + id, { data: { ...job, grace: 120 } })).ok()).toBe(true);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("This job was changed elsewhere");
  expect(await jobs()).toMatchObject({ name: "Backup", grace: 120 });

  // A field of the node, while the page hears of the change.
  await openNode(second, one.id);
  await second.locator(".sheet-head-name").dblclick();
  await second.locator(".sheet-head-name-input").fill("theirs");
  expect((await page.request.patch("/api/nodes/" + one.id, { data: { name: "ours", tags: ["seen"] } })).ok()).toBe(true);
  await expect(second.locator(".nd-tags")).toContainText("seen");
  await second.locator(".sheet-head-name-input").press("Enter");
  await expect(second.locator(".node-write-notice")).toBeVisible();
  expect((await one.node()).name).toBe("ours");
});

test("what another administrator connected can be stopped, not used", async ({ page }) => {
  await login(page);
  const link = { books: true, app: "Claude", uids: ["a"], nodesOn: true, monitoringOn: true, booksOn: true, expires: new Date(Date.now() + 60_000).toISOString() };
  await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: "https://mcp.example.com/mcp", missing: [], locked: false, generation: 0, rows: [
    { ...link, id: "own-link", mine: true, maker: ADMIN_USER }, { ...link, id: "their-link", mine: false, maker: "sujin" }, { ...link, id: "gone-link", mine: false, maker: null, suspended: new Date().toISOString() }] } }));
  await page.goto("/settings/mcp");
  const rows = page.getByTestId("ai-row"), dialog = page.getByTestId("ai-manage");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText("sujin");
  await expect(rows.nth(2)).toContainText("Deleted user · Stopped because a node was archived");
  // The question to try it with, three kinds of rights, stopping it, and the way out.
  for (const [i, buttons] of [[/change/i, /change/i, /change/i, /copy/i, /stop/i, /revoke/i, /close/i], [/stop/i, /revoke/i, /close/i], [/revoke/i, /close/i]].entries()) {
    await rows.nth(i).getByRole("button").click();
    await expect(dialog.getByRole("button")).toHaveText(buttons);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
});

test("the pages for users have room for longer words", async ({ page, browser }, info) => {
  await openLonger(page);
  await invite(page, "waiting-" + info.project.name, "viewer");
  await join(browser, page, "a-rather-long-name.of-somebody@example.com-" + info.project.name, "editor");
  await page.goto("/settings/users");
  await expect(page.getByTestId("user-row")).toHaveCount(3);
  expect(await misfits(page), "list").toEqual([]);
  await page.getByTestId("user-add").click();
  await page.getByTestId("role-admin").click();
  expect(await misfits(page), "add").toEqual([]);
  await page.keyboard.press("Escape");
  await page.getByTestId("user-change").last().click();
  expect(await misfits(page), "change").toEqual([]);
  await page.getByTestId("user-delete").click();
  expect(await misfits(page), "delete").toEqual([]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.getByTestId("users-log").click();
  await expect(page.getByTestId("activity-row").first()).toBeVisible();
  expect(await misfits(page), "activity").toEqual([]);
  await page.goto("/settings/account");
  await expect(page.getByTestId("device").first()).toBeVisible();
  await page.getByTestId("devices").scrollIntoViewIfNeeded();
  expect(await misfits(page), "devices").toEqual([]);
});
