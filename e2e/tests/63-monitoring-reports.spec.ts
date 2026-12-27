import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";
import { openLonger, misfits } from "./longer.js";

// Reports are made up here, because one is made once a week. The servers, the runbooks and the files are real.
// How a report is made is in scripts/test-reports.mjs and scripts/test-reports-api.mjs.
const HOUR = 3_600_000, DAY = 24 * HOUR, monday = Date.parse("2026-11-02T00:00:00Z"), made: string[] = [], books: string[] = [];
type Host = { id: string; uid: string };
async function host(page: Page, name: string): Promise<Host> {
  const id = `${name}-${randomUUID().slice(0, 6)}`, answer = await page.request.post("/api/nodes", { data: { id, name: id, type: "vm", meta: { probe: { type: "system", transport: "agent" } } } });
  expect(answer.ok(), await answer.text()).toBe(true);
  made.push(id);
  return { id, uid: (await answer.json()).uid };
}
const level = (mean: number, by: number) => ({ mean, max: mean + 20, by });
function report(nas: Host, web: Host) {
  const place = ({ id, uid }: Host) => ({ uid, name: id }), event = randomUUID(), from = monday + 2 * DAY;
  const server = (one: Host, cpu: number, by: number) => ({ ...place(one), id: one.id, depth: 0, cpu: level(cpu, by), mem: level(40, 0), disk: { name: "/", used: 91, by: 2 }, share: 1, away: 0 });
  return { event, content: {
    servers: [server(nas, 10, 0), server(web, 40, 22)], eventCount: 1, deaf: 0,
    events: [{ id: event, ...place(nas), kind: "lost", from, to: from + 2 * HOUR, others: [], cause: { key: "memory", sure: false }, label: null }],
    changes: [
      { ...place(nas), what: "full", disk: null, used: 91, left: 80, perDay: 0.3, full: monday + 37 * DAY, line: Array.from({ length: 31 }, (_, i) => 82 + i * 0.3) },
      { ...place(web), what: "usage", of: "cpu", from: 18, mean: 40, usual: { mean: 18, of: 4 }, since: null, top: "encoder", now: Array(56).fill(40), before: Array(56).fill(18) },
      { ...place(nas), what: "event", why: "long", id: event, rows: [{ ...place(nas), kind: "lost", from, to: from + 2 * HOUR }] },
    ],
  } };
}
interface World { reports: { id: string; day: string; count: number; content: object }[]; mailed: unknown[]; refuse?: string }
async function serve(page: Page, world: World) {
  await page.route("**/api/monitoring/reports**", route => {
    const [, id, mail] = new URL(route.request().url()).pathname.split("/reports")[1].split("/"), method = route.request().method();
    if (!id) return route.fulfill({ json: { on: true, hour: 8, zone: "UTC", enabled: true, making: false, reports: world.reports.map(({ id, day, count }) => ({ id, day, count, kind: "week" })) } });
    const one = world.reports.find(some => some.id === id);
    if (!one) return route.fulfill({ status: 404, json: { error: "not found" } });
    if (mail) {
      if (world.refuse) return route.fulfill({ status: 409, json: { error: world.refuse } });
      world.mailed.push([id, route.request().postDataJSON()]);
      return route.fulfill({ json: { ok: true } });
    }
    if (method === "DELETE") world.reports = world.reports.filter(some => some !== one);
    return route.fulfill({ json: method === "DELETE" ? { ok: true } : { id, kind: "week", day: one.day, zone: "UTC", madeAt: monday + 7 * DAY + 8 * HOUR, content: one.content } });
  });
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
  await login(page);
});
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  for (const id of books.splice(0)) await page.request.delete("/api/runbooks/" + encodeURIComponent(id));
  for (const id of made.splice(0)) await page.request.delete("/api/nodes/" + id);
});
const act = async (page: Page, name: "mail" | "runbook") => {
  const buttons = page.getByTestId("report-" + name);
  if (!await buttons.first().isVisible()) await page.getByTestId("report-more").click();
  await buttons.filter({ visible: true }).click();
};

test("a report says what changed, leads to the history and becomes a runbook that leads back", async ({ page, isMobile }) => {
  const nas = await host(page, "nas"), web = await host(page, "web"), { event, content } = report(nas, web), id = randomUUID(), older = randomUUID();
  await serve(page, { mailed: [], reports: [{ id, day: "2026-11-02", count: 3, content }, { id: older, day: "2026-10-26", count: 0, content: { ...content, changes: [], events: [], eventCount: 0 } }] });
  await page.goto("/monitoring");
  await page.getByRole("navigation", { name: "Monitoring" }).getByRole("link", { name: "Reports" }).click();
  await expect(page).toHaveURL(/\/monitoring\/reports$/);
  const changes = page.getByTestId("report-changes");
  await expect(changes.locator("article")).toHaveCount(3);
  // A day that has not come yet is always called an estimate.
  await expect(changes.locator('[data-what="full"]')).toContainText(/estimated to be full/);
  await expect(changes.locator('[data-what="full"]')).toContainText(/est\./);
  await expect(changes.locator('[data-what="usage"]')).toContainText(/18%.*40%.*encoder/s);
  await expect(changes.locator('[data-what="event"]')).toContainText("Likely");
  await expect(page.getByTestId("report-servers").locator("tbody tr")).toHaveCount(2);
  expect(await page.getByTestId("reports").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  await changes.locator('[data-what="usage"]').getByRole("button", { name: "See the CPU history" }).click();
  await expect(page).toHaveURL(new RegExp("/monitoring/history\\?.*server=" + web.id));
  await page.goBack();
  await changes.locator('[data-what="event"]').getByRole("button", { name: "See the event" }).click();
  await expect(page).toHaveURL(new RegExp("event=" + event));
  await page.goBack();

  await act(page, "runbook");
  const text = page.getByTestId("record-text"), title = "Report " + id.slice(0, 8);
  await expect(text).toHaveValue(/estimated to be full/);
  await page.getByTestId("record-title").fill(title);
  const saved = page.waitForResponse(answer => answer.url().endsWith("/api/runbooks") && answer.request().method() === "POST");
  await page.getByTestId("record-save").click();
  const book = (await (await saved).json()).id as string;
  books.push(book);
  expect(await (await page.request.get("/api/runbooks/" + book)).json()).toMatchObject({ title, category: "task", meta: { report: id }, nodeRefs: expect.arrayContaining([nas.id, web.id]) });
  await page.getByRole("status").getByRole("button").click();
  await expect(page).toHaveURL(new RegExp("/runbooks/" + book));
  if (isMobile) await page.locator(".rw-mobile button").first().click();
  await page.getByTestId("runbook-report").last().click();
  await expect(page).toHaveURL(new RegExp("/monitoring/reports\\?report=" + id));
  await expect(changes.locator("article")).toHaveCount(3);

  await page.goto("/monitoring/reports?report=" + older);
  await expect(changes).toContainText("No server changed much.");
  await page.goto("/monitoring/reports?report=" + randomUUID());
  await expect(page.getByTestId("reports")).toContainText("This report was deleted.");
});

test("a report goes to a mail connection that is there, and is gone for good when it is deleted", async ({ page }) => {
  const nas = await host(page, "nas"), web = await host(page, "web"), { content } = report(nas, web), ids = [randomUUID(), randomUUID()];
  const world: World = { mailed: [], refuse: "nothing", reports: ids.map((id, i) => ({ id, day: i ? "2026-10-26" : "2026-11-02", count: 3, content })) };
  await serve(page, world);
  let channels: object[] = [];
  await page.route("**/api/notifications", async route => { const answer = await route.fetch(); await route.fulfill({ response: answer, json: { ...await answer.json(), channels } }); });
  await page.goto("/monitoring/reports");
  await act(page, "mail");
  await expect(page.getByTestId("mail-none")).toBeVisible();
  await expect(page.getByTestId("report-send")).toHaveCount(0);
  await page.keyboard.press("Escape");

  const channel = { kind: "mail", lang: "en", tags: null, gets: ["week"], on: true, state: null };
  channels = [{ ...channel, id: randomUUID(), name: "Everyone", mail: { to: ["ada@example.com"] } }, { ...channel, id: randomUUID(), name: "Storage", tags: ["nas"], mail: { to: ["lin@example.com"] } }];
  await page.reload();
  await act(page, "mail");
  await page.getByRole("radio", { name: /Storage/ }).check();
  await page.getByTestId("report-send").click();
  await expect(page.getByRole("alert")).toContainText("no node in this report");
  world.refuse = undefined;
  await page.getByRole("radio", { name: /Everyone/ }).check();
  await page.getByTestId("report-send").click();
  await expect(page.getByRole("status").filter({ hasText: "Everyone" })).toBeVisible();
  expect(world.mailed).toEqual([[ids[0], { channel: (channels[0] as { id: string }).id }]]);

  await page.getByTestId("report-more").click();
  await page.getByTestId("report-delete").click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  expect(world.reports).toHaveLength(2);
  await page.getByTestId("report-more").click();
  await page.getByTestId("report-delete").click();
  await page.getByTestId("report-delete-yes").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("report").locator("header h2")).toContainText("October 26");
  expect(world.reports.map(one => one.id)).toEqual([ids[1]]);
});

test("the history leaves as a file with the time and the conditions of the page", async ({ page }) => {
  const web = await host(page, "web"), other = await host(page, "other");
  await page.goto("/monitoring/history?server=" + web.id);
  await expect(page.getByTestId("lanes").locator(`[data-lane="${web.uid}"]`)).toBeVisible();
  for (const [kind, column] of [["usage", "CPU average (%)"], ["disks", "Disk"], ["events", "Event"]]) {
    await page.getByTestId("history-export").click();
    const link = page.getByTestId("export-" + kind);
    expect(await link.getAttribute("href")).toContain("server=" + web.uid);
    const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
    expect(file.suggestedFilename()).toMatch(/^dorack-.*\.csv$/);
    const text = (await (await file.createReadStream()).toArray()).join("");
    // Excel takes a file for UTF-8 only if it begins like this.
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text.split("\r\n")[0]).toContain(column);
    expect(text).not.toContain(other.id);
  }
});

test("a report has room for longer words", async ({ page, isMobile }) => {
  const nas = await host(page, "nas"), web = await host(page, "web"), { content } = report(nas, web), id = randomUUID();
  await serve(page, { mailed: [], reports: [{ id, day: "2026-11-02", count: 3, content }] });
  // It signs in by itself, to see those words too.
  await page.context().clearCookies();
  await openLonger(page);
  await page.goto("/monitoring/reports");
  await expect(page.getByTestId("report-servers")).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(await misfits(page), "the report").toEqual([]);
  if (isMobile) await page.getByTestId("report-more").click();
  expect(await misfits(page), "what to do with it").toEqual([]);
});
