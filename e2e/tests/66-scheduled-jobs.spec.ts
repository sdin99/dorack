import type { Page } from "@playwright/test";
import { setup } from "./agent.js";
import { expect, login, test } from "./fixtures.js";
import { misfits, openLonger } from "./longer.js";

// Checks are off here, so nobody is told of anything. What the server makes of
// signals, and of none, is tried by scripts/test-jobs.mjs and test-jobs-api.mjs.
const MIN = 60_000, HOUR = 60 * MIN;
const made: Awaited<ReturnType<typeof setup>>[] = [];
const node = async (page: Page) => { const one = await setup(page.request); made.push(one); return one; };
const panel = (page: Page) => page.getByTestId("job-panel"), section = (page: Page) => page.getByTestId("jobs");
const act = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true }).click();
const pick = async (page: Page, id: string, option: string) => { await panel(page).getByTestId(id).click(); await page.getByRole("option", { name: option, exact: true }).click(); };
async function openNode(page: Page, id: string) {
  await page.goto("/?node=" + id);
  await page.locator('.sheet-tabs [data-tab="monitor"]').waitFor();
  // On a phone the sheet opens halfway.
  if (await page.locator(".sheet-expand").isVisible()) await page.locator(".sheet-expand").click();
  await page.locator('.sheet-tabs [data-tab="monitor"]').click();
}
/** The address in the command on the screen. */
async function addressOf(page: Page) {
  const text = (await panel(page).locator("pre").textContent())!, found = text.match(/https?:\/\/[^\s"]+?\/api\/agent\/job\/[a-z0-9]+/);
  expect(found, text).not.toBeNull();
  return new URL(found![0]).pathname;
}
const signal = async (page: Page, address: string, what = "") => (await page.request.post(address + what)).status();

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  for (const one of made.splice(0)) expect((await one.remove()).ok(), "could not remove " + one.id).toBe(true);
});

test.describe("scheduled jobs", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
    await login(page);
  });

  test("a job is added, says how it went, and is changed and deleted", async ({ page }) => {
    const one = await node(page);
    await openNode(page, one.id);
    await expect(section(page)).toContainText("Checks whether what runs at set times is completed in time.");
    await section(page).getByRole("button", { name: "Add", exact: true }).click();
    await act(page, "Save and connect");
    await expect(panel(page).getByRole("alert")).toHaveText("Enter a name.");
    await panel(page).getByTestId("job-name").fill("Certificate renewal");
    // What it says about the time is what the server makes of it.
    await pick(page, "job-every", "Cron expression");
    await expect(panel(page)).toContainText("Minute, hour, day, month and weekday.");
    await panel(page).getByTestId("job-line").fill("* * * * *");
    await expect(panel(page).getByRole("alert")).toHaveText("There must be 5 minutes or more between two runs.");
    await panel(page).getByTestId("job-line").fill("30 4 * * 1");
    await expect(panel(page).getByRole("status").first()).toContainText(/^Next: .*04:30.*04:30.*04:30/);
    await pick(page, "job-every", "Weekly");
    await pick(page, "job-day", "Monday");
    await panel(page).getByTestId("job-at").fill("04:30");
    await pick(page, "job-zone", "UTC");
    await pick(page, "job-grace", "2 hours after it is due");
    await act(page, "Save and connect");

    // The address is there once, and a signal to it shows at once.
    await expect(panel(page)).toContainText("Connect the signal");
    const first = await addressOf(page), heard = panel(page).getByTestId("job-heard");
    await expect(heard).toContainText("Waiting for a signal");
    await expect(panel(page).locator("pre")).toContainText(/^; curl .*\/\$\?$/);
    await panel(page).getByTestId("job-start").check();
    await expect(panel(page).locator("pre")).toContainText(/^curl .*\/start; your-command; curl .*\/\$\?$/);
    await panel(page).getByRole("button", { name: "Windows" }).click();
    await expect(panel(page).locator("pre")).toContainText("curl.exe ");
    await panel(page).getByRole("button", { name: "Address only" }).click();
    await expect(panel(page).locator("pre")).toHaveText(new RegExp(first + "$"));
    expect(await signal(page, first, "/0")).toBe(200);
    await expect(heard).toContainText("Signal received");
    await expect(heard).toContainText("Completed");
    await panel(page).locator("footer").getByRole("button", { name: "Close" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp("node=" + one.id + "$"));
    const row = section(page).locator("[data-job]");
    await expect(row).toContainText("Every Monday 04:30");
    await expect(row).toContainText("Completed");

    // It fails, and the list hears of it by itself.
    expect(await signal(page, first, "/3")).toBe(200);
    await expect(row).toContainText("Failed");
    await expect(row).toContainText("Exit code 3");
    await row.click();
    await expect(panel(page).getByTestId("job-now")).toContainText("Ended with exit code 3");
    await expect(panel(page).getByTestId("job-now")).toContainText("Last completed");
    await expect(panel(page).getByTestId("job-runs").getByRole("listitem")).toHaveCount(2);
    await expect(panel(page)).toContainText("Every Monday 04:30 (UTC)");

    // What was typed is not lost by going back.
    await act(page, "Change settings");
    await panel(page).getByTestId("job-name").fill("Certificates");
    await page.keyboard.press("Escape");
    await expect(panel(page)).toContainText("Discard the changes?");
    await act(page, "Keep editing");
    await expect(panel(page).getByTestId("job-name")).toHaveValue("Certificates");
    await panel(page).locator("footer .nf-btn--primary").click();
    await expect(panel(page).getByTestId("job-now")).toBeVisible();
    await expect(panel(page)).toContainText("Certificates");

    await act(page, "Pause");
    await expect(panel(page).getByTestId("job-now")).toContainText("Paused since");
    await act(page, "Resume");
    await expect(panel(page).getByTestId("job-now")).not.toContainText("Paused since");

    // A new address takes the place of the old one.
    await act(page, "New address");
    await expect(panel(page)).toContainText("Make a new address?");
    await act(page, "New address");
    await expect(panel(page).getByTestId("job-heard")).toContainText("Waiting for a signal");
    const second = await addressOf(page);
    expect(second).not.toBe(first);
    expect(await signal(page, first, "/0")).toBe(404);
    await expect(panel(page).getByTestId("job-heard")).toContainText("Waiting for a signal");
    expect(await signal(page, second, "/0")).toBe(200);
    await expect(panel(page).getByTestId("job-heard")).toContainText("Signal received");
    await panel(page).getByRole("button", { name: "Back" }).click();
    await expect(panel(page).getByTestId("job-now")).toContainText("Completed");

    await act(page, "Delete");
    await expect(panel(page)).toContainText("Delete “Certificates”?");
    await act(page, "Delete");
    await expect(panel(page)).toHaveCount(0);
    await expect(row).toHaveCount(0);
    expect(await signal(page, second, "/0")).toBe(404);
  });

  test("what went wrong is under the bell and on the monitoring page", async ({ page }) => {
    const one = await node(page), two = await node(page), now = Date.now(), daily = { schedule: { every: "day", at: "02:00" }, zone: "UTC", grace: 60, code: null, took: null, dueAt: now - 3 * HOUR, nextAt: now + 21 * HOUR };
    const of = (id: string, at: typeof one, name: string, more: object) => ({ id: `00000000-0000-4000-8000-00000000000${id}`, nodeUid: at.uid, nodeId: at.id, nodeName: at.id, name, ...daily, at: now - 2 * HOUR, doneAt: now - 26 * HOUR, troubleSince: null, ...more });
    const jobs = [of("1", one, "Image clean-up", { state: "ok", doneAt: now - 2 * HOUR }), of("2", one, "Certificate renewal", { state: "missed", troubleSince: now - 2 * HOUR }), of("3", two, "Database dump", { state: "failed", code: 1, troubleSince: now - 30 * MIN }), of("4", two, "Report", { state: "paused" })];
    await page.route("**/api/jobs", route => route.fulfill({ json: { enabled: true, jobs } }));
    await page.route("**/api/jobs/*/runs", route => route.fulfill({ json: { runs: [{ id: "r", dueAt: now - 3 * HOUR, startedAt: null, endedAt: now - 30 * MIN, state: "failed", code: 1 }] } }));
    await page.goto("/");
    await expect(page.locator("#alert-bell")).toContainText("2");
    await page.locator("#alert-bell").click();
    const notices = page.getByRole("dialog", { name: "alerts" }).getByTestId("job-notice");
    await expect(notices).toHaveCount(2);
    await expect(notices.first()).toContainText(two.id + " · “Database dump” failed");
    await expect(notices.last()).toContainText("“Certificate renewal” sent no signal");
    await notices.first().click();
    await expect(panel(page)).toContainText("Ended with exit code 1");
    await expect(page).toHaveURL(new RegExp(`node=${two.id}&job=`));
    await panel(page).locator("footer").getByRole("button", { name: "Close" }).click();
    await expect(panel(page)).toHaveCount(0);

    await page.goto("/monitoring");
    const mon = page.getByTestId("monitoring"), list = mon.getByTestId("job-list");
    await expect(list).toContainText("Completed 1 · Failed 1 · No signal 1 · Paused 1");
    await expect(list.locator("[data-job]").first()).toContainText("Database dump");
    // There is no server that sends values here. What went wrong is on the page all the same.
    const first = mon.getByTestId("attention").getByRole("listitem").first();
    await expect(mon.getByTestId("attention")).toContainText(two.id + "“Database dump” failed");
    await expect(first).toContainText("Exit code 1");
    expect(await mon.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    // Back is where it was asked for.
    await list.getByRole("button", { name: /^Certificate renewal/ }).click();
    await expect(panel(page)).toContainText("no completion within 1 hour");
    await page.goBack();
    await expect(panel(page)).toHaveCount(0);
    await expect(list).toBeVisible();

    // A message links to the job. Closing it leaves the node.
    await page.goto(`/?node=${two.id}&job=${jobs[2].id}`);
    await expect(panel(page)).toContainText("Database dump");
    await panel(page).locator("footer").getByRole("button", { name: "Close" }).click();
    await expect(page).toHaveURL(new RegExp("node=" + two.id + "$"));
    await expect(section(page).locator("[data-job]")).toHaveCount(2);
    await page.goto(`/?node=${two.id}&job=00000000-0000-4000-8000-000000000009`);
    await expect(section(page).locator("[data-job]")).toHaveCount(2);
    await expect(panel(page)).toHaveCount(0);
  });
});

test.describe("in another time zone", () => {
  test.use({ timezoneId: "Asia/Seoul" });
  test("a run right before its time is not shown at a time that is still to come", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
    await login(page);
    const one = await node(page), midnight = new Date().setUTCHours(0, 0, 0, 0), at = (hour: number, minute = 0) => midnight - 24 * HOUR + hour * HOUR + minute * MIN;
    const job = { id: "00000000-0000-4000-8000-000000000001", nodeUid: one.uid, nodeId: one.id, nodeName: one.id, name: "Backup", schedule: { every: "day", at: "03:00" }, zone: "UTC", grace: 60, code: null, took: null, state: "ok", at: at(2, 59), dueAt: at(3), doneAt: at(2, 59), nextAt: at(27), troubleSince: null };
    await page.route("**/api/jobs", route => route.fulfill({ json: { enabled: true, jobs: [job] } }));
    await page.route("**/api/jobs/*/runs", route => route.fulfill({ json: { runs: [{ id: "b", dueAt: at(3), startedAt: null, endedAt: at(2, 59), state: "ok", code: 0 }, { id: "a", dueAt: at(-21), startedAt: null, endedAt: at(-21, 6), state: "ok", code: 0 }] } }));
    await page.goto(`/?node=${one.id}&job=${job.id}`);
    const runs = panel(page).getByTestId("job-runs").getByRole("listitem");
    await expect(runs.first()).toContainText("11:59");
    await expect(runs.last()).toContainText("12:00");
    await expect(panel(page)).toContainText(/12:00 \(in your time zone\)/);
    await act(page, "Change settings");
    await expect(panel(page).getByRole("status").first()).toContainText(/^Next: .*12:00.* \(in your time zone\)$/);
    await pick(page, "job-zone", "Asia/Seoul");
    await expect(panel(page).getByRole("status").first()).toContainText(/^Next: .*03:00[^(]*$/);
  });
});

test("the windows of a job have room for longer words", async ({ page }) => {
  await openLonger(page);
  const one = await node(page);
  await openNode(page, one.id);
  await section(page).locator("header button").click();
  await panel(page).getByTestId("job-name").fill("Certificate renewal of every site");
  for (const kind of [1, 2, 3, 4, 0]) {
    await panel(page).getByTestId("job-every").click();
    await page.getByRole("option").nth(kind).click();
    expect(await misfits(page), "kind " + kind).toEqual([]);
  }
  await panel(page).locator("footer .nf-btn--primary").click();
  await expect(panel(page).getByTestId("job-heard")).toBeVisible();
  const address = await addressOf(page);
  await panel(page).getByTestId("job-start").check();
  expect(await misfits(page), "signal").toEqual([]);
  expect(await signal(page, address, "/start")).toBe(200);
  expect(await signal(page, address, "/137")).toBe(200);
  await expect(panel(page).getByTestId("job-heard")).toHaveAttribute("data-state", "err");
  await panel(page).locator("footer button").click();
  await section(page).locator("[data-job]").click();
  await expect(panel(page).getByTestId("job-runs")).toBeVisible();
  expect(await misfits(page), "details").toEqual([]);
  await panel(page).locator(".job-acts button").last().click();
  expect(await misfits(page), "question").toEqual([]);
});
