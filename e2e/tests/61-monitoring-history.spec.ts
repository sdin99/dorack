import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";

// Checks are off here, so what happened is made up. The servers and the runbooks are real.
// The answers of the server itself are in scripts/test-history-api.mjs.
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, KEY = "h" + randomUUID().slice(0, 5);
type Host = { id: string; uid: string };
type Event = { id: string; uid: string; checkKey: null; kind: string; from: number; to: number | null; facts: { name: string; program?: string; reason?: { name: string; value: string }; due?: number; grace?: number; others?: { uid: string; name: string; program?: string }[] }; label: string | null; cause: { key: string; sure: boolean } | null };
type World = { hosts: Host[]; events: Event[]; asked: URL[]; down?: boolean };
const made: string[] = [], books: string[] = [];

async function host(page: Page, name: string, more: Record<string, unknown> = {}): Promise<Host> {
  const id = `${name}-${randomUUID().slice(0, 6)}`, answer = await page.request.post("/api/nodes", { data: { id, name: id, type: "vm", ...more, meta: { probe: { type: "system", transport: "agent" }, orderIdx: made.length } } });
  expect(answer.ok(), await answer.text()).toBe(true);
  made.push(id);
  return { id, uid: (await answer.json()).uid };
}
const event = (one: Host, kind: string, ago: number, length: number | null, more: Partial<Event> = {}): Event => {
  const from = Math.floor((Date.now() - ago) / MIN) * MIN;
  return { id: randomUUID(), uid: one.uid, checkKey: null, kind, from, to: length === null ? null : from + length, facts: { name: one.id }, label: null, cause: null, ...more };
};
/** A small copy of the search: enough to see what the page asks for and does with the answer. */
async function serve(page: Page, world: World) {
  await page.route("**/api/monitoring/**", async route => {
    const url = new URL(route.request().url()), path = url.pathname.replace("/api/monitoring/", ""), all = (key: string) => url.searchParams.getAll(key), from = Number(all("from")[0]), to = Number(all("to")[0]);
    world.asked.push(url);
    if (path === "settings") return route.fallback();
    if (world.down) return route.fulfill({ status: 503, json: { error: "unavailable" } });
    const nameOf = (uid: string) => world.hosts.find(one => one.uid === uid)?.id ?? "";
    const fits = world.events.filter(one => (!all("server").length || all("server").includes(one.uid)) && (!all("kind").length || all("kind").includes(one.kind)) && (!all("cause").length || all("cause").includes(one.cause?.key ?? ""))
      && (!all("label").length || all("label").includes(one.label ?? "")) && !all("tag").length && all("text").every(word => nameOf(one.uid).includes(word.toLowerCase()) || [one.kind, one.cause?.key, one.label].some(key => key && all("means").includes(key)))).sort((a, b) => b.from - a.from);
    const here = fits.filter(one => one.from < to && (one.to ?? Date.now()) >= from);
    if (path === "events/find") return route.fulfill({ json: { events: here.slice(0, Number(all("limit")[0])), count: here.length, beyond: [...url.searchParams.keys()].some(key => !["from", "to", "limit"].includes(key)) ? fits.length - here.length : 0, first: fits.at(-1)?.from ?? null, servers: [...new Set(here.map(one => one.uid))] } });
    if (path === "events/choices") {
      const count = (of: (one: Event) => string | undefined | null) => here.reduce<Record<string, number>>((sum, one) => { const key = of(one); if (key) sum[key] = (sum[key] ?? 0) + 1; return sum; }, {});
      return route.fulfill({ json: { server: count(one => one.uid), tag: {}, kind: count(one => one.kind), cause: count(one => one.cause?.key), label: count(one => one.label), typed: here.filter(one => nameOf(one.uid).includes(all("typed")[0])).length } });
    }
    if (path === "events/days") return route.fulfill({ json: { days: [...new Set(fits.map(one => new Date(one.from).toISOString().slice(0, 10)))], oldest: Date.now() - 200 * DAY } });
    if (path === "history") {
      const every = Number(all("every")[0]), size = Math.ceil((to - from) / MIN / every);
      return route.fulfill({ json: { from, to, every, servers: Object.fromEntries(world.hosts.map((one, i) => [one.uid, Array.from({ length: size }, (_, at) => at === 5 ? null : 10 + i)])),
        marks: world.events.filter(one => one.kind === "lost").map(one => ({ uid: one.uid, kind: "silent", from: one.from, to: one.to })) } });
    }
    const one = world.events.find(some => path === "events/" + some.id);
    if (!one) return path.startsWith("events/") ? route.fulfill({ status: 404, json: { error: "not found" } }) : route.fulfill({ json: path === "now" ? { at: Date.now(), enabled: true, servers: {} } : { from: 0, every: MIN, servers: {}, high: [], events: [] } });
    if (route.request().method() === "PATCH") { one.label = route.request().postDataJSON().label; return route.fulfill({ json: { id: one.id, label: one.label } }); }
    const line = (value: number) => Array.from({ length: 90 }, (_, i) => i > 60 && i < 66 ? null : value + i % 3);
    return route.fulfill({ json: { ...one, machine: null, causes: one.cause ? [{ ...one.cause, why: [{ key: "mem", value: 96, usual: 50 }, { key: "boot" }] }] : [],
      steps: [{ at: one.from - MIN, key: "last", values: { cpu: 20, mem: 96 } }, { at: one.from, key: one.kind }, ...(one.to ? [{ at: one.to, key: one.kind === "lost" ? "back" : "over" }] : [])], own: one.uid, marks: [], before: { count: 0, events: [] }, after: { count: 0, events: [] },
      kept: { servers: [{ uid: one.uid, name: one.facts.name }], spans: [{ from: one.from - HOUR, lines: [{ uid: one.uid, key: "cpu", v: line(20) }, { uid: one.uid, key: "mem", v: line(90) }] }],
        processes: [{ uid: one.uid, at: one.from - MIN, list: [{ name: "photo_index", count: 2, cpu: 31.2, memory: 11 * 2 ** 30 }] }] } } });
  });
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
  await login(page);
});
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  for (const id of books.splice(0)) await page.request.delete("/api/runbooks/" + encodeURIComponent(id));
  for (const id of made.splice(0).reverse()) await page.request.delete("/api/nodes/" + id);
});
const hist = (page: Page) => page.getByTestId("history"), find = (page: Page) => page.getByTestId("history-find"), found = (page: Page) => page.getByTestId("found"), item = (page: Page, one: Event) => hist(page).locator(`.hist-item[data-id="${one.id}"]`);
const chips = (page: Page) => hist(page).locator(".hist-chip"), lane = (page: Page, one: Host) => page.getByTestId("lanes").locator(`[data-lane="${one.uid}"]`);
const fits = (page: Page) => hist(page).evaluate(el => el.scrollWidth <= el.clientWidth);
async function three(page: Page) {
  const nas = await host(page, "nas", { type: "host" }), web = await host(page, "web"), db = await host(page, "db");
  const lost = event(nas, "lost", 2 * HOUR, 6 * MIN, { cause: { key: "memory", sure: false }, facts: { name: nas.id, others: [{ uid: web.uid, name: web.id, program: "Immich" }] } });
  const pause = event(web, "maintenance", 3 * HOUR, 10 * MIN), old = event(db, "boot", 20 * DAY, 0), world: World = { hosts: [nas, web, db], events: [lost, pause, old], asked: [] };
  await serve(page, world);
  return { nas, web, db, lost, pause, old, world };
}

test("an event that says why in its name does not say it again below", async ({ page }) => {
  const web = await host(page, "web"), off = event(web, "stopped", HOUR, 5 * MIN, { cause: { key: "stopped", sure: true } });
  await serve(page, { hosts: [web], events: [off], asked: [] });
  await page.goto("/monitoring/history");
  await expect(item(page, off)).toContainText("Shut down");
  await expect(item(page, off)).not.toContainText("properly");
  await item(page, off).click();
  await expect(page.getByTestId("causes")).toContainText("Shut down properly");
});

test("a job says itself what went wrong, and no other cause is looked for", async ({ page }) => {
  const web = await host(page, "web"), late = event(web, "jobMissed", 2 * HOUR, 5 * MIN, { facts: { name: web.id, program: "Database dump", due: new Date().setHours(4, 30, 0, 0), grace: 60 } }), job = event(web, "jobFailed", HOUR, 5 * MIN, { facts: { name: web.id, program: "Image clean-up", reason: { name: "exit", value: "4" } } });
  await serve(page, { hosts: [web], events: [job, late], asked: [] });
  await page.goto("/monitoring/history");
  await expect(item(page, job)).toContainText("“Image clean-up” failed");
  await expect(item(page, job)).toContainText("Exit code 4");
  await item(page, job).click();
  const seen = page.getByTestId("event");
  await expect(seen.getByRole("heading", { level: 2 })).toHaveText(web.id + " “Image clean-up” failed");
  await expect(seen.locator(".hist-order")).toContainText("“Image clean-up” failed: Exit code 4");
  await expect(seen.locator(".hist-order")).toContainText("Completed");
  await expect(seen).not.toContainText(/cause/i);
  // The list says when it is read. What a runbook keeps has to be right later too.
  await page.goto("/monitoring/history?event=" + late.id);
  await expect(seen.locator(".hist-order")).toContainText(/“Database dump” .*: Due .*04:30 · no completion within 1 hour/);
  await expect(seen.locator(".hist-order")).not.toContainText("today");
});

test("one search narrows the lines and the events, and stays in the address", async ({ page }) => {
  const { nas, web, db, lost, pause, old } = await three(page);
  await page.goto("/monitoring");
  await page.getByRole("navigation", { name: "Monitoring" }).getByRole("link", { name: "History" }).click();
  await expect(page).toHaveURL(/\/monitoring\/history$/);
  for (const one of [nas, web, db]) await expect(lane(page, one)).toBeVisible();
  await expect(item(page, lost)).toContainText(/Disconnected.*6 minutes.*Out of memory/s);
  await expect(item(page, pause)).toBeVisible();
  await expect(item(page, old)).toHaveCount(0);
  expect(await fits(page)).toBe(true);

  // With the keyboard alone: what there is, and how many events each choice leaves.
  await find(page).focus();
  const choice = page.getByRole("option", { name: "Disconnected" });
  await expect(choice).toContainText("1");
  await find(page).fill("disconn");
  await expect(page.getByRole("option").first()).toContainText("Disconnected");
  await find(page).press("ArrowDown");
  await expect(choice).toHaveAttribute("aria-selected", "true");
  await find(page).press("Enter");
  await expect(chips(page)).toHaveText(["Disconnected"]);
  await expect(page).toHaveURL(/kind=lost/);
  await expect(item(page, pause)).toHaveCount(0);
  await expect(lane(page, nas)).toBeVisible();
  await expect(lane(page, web)).toHaveCount(0);
  await page.reload();
  await expect(chips(page)).toHaveText(["Disconnected"]);
  await expect(item(page, lost)).toBeVisible();
  await expect(item(page, pause)).toHaveCount(0);
  await find(page).press("Backspace");
  await expect(chips(page)).toHaveCount(0);
  await expect(item(page, pause)).toBeVisible();

  // What is typed counts before it is confirmed. Found words are marked.
  await find(page).fill(web.id);
  await expect(item(page, lost)).toHaveCount(0);
  await expect(item(page, pause).locator("mark")).toHaveText(web.id);
  await page.getByRole("option", { name: web.id }).first().click();
  await expect(chips(page)).toHaveText([web.id]);
  await expect(page).toHaveURL(new RegExp("server=" + web.id));
  await page.getByRole("button", { name: "Remove " + web.id }).click();

  // What the list calls it can be typed too.
  await find(page).fill("out of mem");
  await expect(item(page, pause)).toHaveCount(0);
  await expect(item(page, lost).locator("mark")).toHaveText("Out of mem");
  await find(page).press("Enter");
  await expect(chips(page)).toHaveText(['"out of mem"']);
  await expect(item(page, lost)).toBeVisible();
  await find(page).press("Backspace");
  await expect(item(page, pause)).toBeVisible();

  // At another time, or nowhere.
  await find(page).fill(db.id);
  await find(page).press("Enter");
  await expect(hist(page)).toContainText("1 more outside this time.");
  await hist(page).getByRole("button", { name: "Search the last year" }).click();
  await expect(item(page, old)).toBeVisible();
  await expect(page).toHaveURL(/range=1y/);
  await page.getByRole("button", { name: "Clear all conditions" }).click();
  await find(page).fill("nothing like this");
  await expect(hist(page)).toContainText("Nothing matches");
  await hist(page).getByRole("button", { name: "Clear", exact: true }).click();
  await expect(find(page)).toHaveValue("");
  await expect(item(page, lost)).toBeVisible();
});

test("a time is one of the usual ones or any days of the calendar", async ({ page, isMobile }) => {
  const { lost, old, world } = await three(page), range = page.getByTestId("history-range"), picker = page.getByRole("dialog", { name: "Time range" });
  await page.goto("/monitoring/history");
  await expect(range).toContainText("Last 24 hours");
  // A phone has no room for the buttons beside it.
  if (!isMobile) await expect(page.getByRole("button", { name: "Later" })).toBeDisabled();
  await range.click();
  await picker.getByRole("button", { name: "Last 30 days" }).click();
  await expect(picker).toHaveCount(0);
  await expect(range).toBeFocused();
  await expect(item(page, old)).toBeVisible();
  await expect(page).toHaveURL(/range=30d/);
  // The coarser the time, the fewer steps are asked for.
  await expect.poll(() => { const last = world.asked.findLast(url => url.pathname.endsWith("/history"))!.searchParams; return (Number(last.get("to")) - Number(last.get("from"))) / MIN / Number(last.get("every")); }).toBeLessThanOrEqual(370);
  if (!isMobile) {
    await page.getByRole("button", { name: "Earlier" }).click();
    await expect(page).toHaveURL(/from=.*&to=/);
    await expect(item(page, old)).toHaveCount(0);
    await expect(found(page)).toContainText("No events in this time.");
    await page.getByRole("button", { name: "To now" }).click();
    await expect(item(page, lost)).toBeVisible();
  }

  // From the day of the old event to the one after, with the keys.
  await range.click();
  await expect(picker.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(range).toBeFocused();
  await range.click();
  const at = await page.evaluate(ago => { const day = new Date(Date.now() - ago); return [0, 1].map(more => new Date(day.getFullYear(), day.getMonth(), day.getDate() + more).getTime()); }, 20 * DAY);
  const cell = (day: number) => picker.locator(`[data-day="${day}"]`);
  if (!await cell(at[0]).count()) await picker.getByRole("button", { name: "Previous month" }).click();
  await expect(cell(at[0])).toHaveAccessibleName(/has events/);
  await cell(at[0]).click();
  await expect(picker).toContainText("Choose the last day");
  await cell(at[0]).focus();
  await page.keyboard.press("ArrowRight");
  await expect(cell(at[1])).toBeFocused();
  await page.keyboard.press("Enter");
  const start = picker.getByLabel("Start time"), go = picker.getByRole("button", { name: "Apply" });
  await start.fill("2561");
  await expect(start).toHaveAttribute("aria-invalid", "true");
  await expect(go).toBeDisabled();
  await start.fill("0000");
  await expect(start).toHaveValue("00:00");
  await go.click();
  await expect(item(page, old)).toBeVisible();
  await expect(item(page, lost)).toHaveCount(0);
  const span = new URL(page.url()).searchParams;
  expect([Date.parse(span.get("from")!), Date.parse(span.get("to")!)]).toEqual([at[0], await page.evaluate(day => { const date = new Date(day); return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime(); }, at[1])]);
  expect(await fits(page)).toBe(true);
});

test("an event tells what happened, and a person says what it was", async ({ page, isMobile }) => {
  const { nas, lost, pause, old } = await three(page), detail = page.getByTestId("event");
  await page.goto("/monitoring/history");
  // Beside the list the latest one is open already. A narrow window opens it in front.
  if (isMobile) await expect(detail).toHaveCount(0);
  else await expect(detail).toHaveAttribute("data-event", lost.id);
  await item(page, lost).click();
  await expect(detail).toHaveAttribute("data-event", lost.id);
  await expect(detail.getByRole("heading", { level: 2 })).toHaveText(nas.id + " Disconnected");
  await expect(page.getByTestId("causes")).toContainText(/Likely.*Out of memory.*Memory 96% just before, usually 50%.*Restarted afterwards/s);
  await expect(detail.locator(".hist-chart")).toHaveCount(2);
  await expect(detail).toContainText("photo_index");
  await page.getByTestId("event-label").click();
  await page.getByRole("option", { name: "Outage", exact: true }).click();
  await expect(page.getByTestId("event-label")).toContainText("Outage");
  expect(lost.label).toBe("outage");
  await expect(page).toHaveURL(new RegExp("event=" + lost.id));
  await page.reload();
  await expect(detail).toHaveAttribute("data-event", lost.id);
  if (isMobile) await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(item(page, lost)).toContainText("Outage");
  if (isMobile) {
    await expect(detail).toHaveCount(0);
    await item(page, pause).click();
    await expect(detail).toHaveAttribute("data-event", pause.id);
    await page.goBack();
    await expect(detail).toHaveCount(0);
    await expect(page).toHaveURL(/\/monitoring\/history/);
  } else {
    await item(page, pause).click();
    await expect(detail).toHaveAttribute("data-event", pause.id);
    await expect(page.getByTestId("causes")).toHaveCount(0);
    // A mark on a line leads to its event.
    const strip = (await lane(page, nas).locator(".hist-strip").boundingBox())!, share = (lost.from + 3 * MIN - (Date.now() - DAY)) / DAY;
    await page.mouse.click(strip.x + strip.width * share, strip.y + strip.height / 2);
    await expect(detail).toHaveAttribute("data-event", lost.id);
  }
  // A link to an event brings its time along. One that is gone says so.
  await page.goto("/monitoring/history?event=" + old.id);
  await expect(detail).toHaveAttribute("data-event", old.id);
  await expect(page).toHaveURL(/from=.*to=/);
  await page.goto("/monitoring/history?event=" + randomUUID());
  await expect(page.getByText("This event is no longer there.", { exact: false })).toBeVisible();
});

test("an event becomes a runbook that knows where it came from", async ({ page, isMobile }) => {
  const { nas, web, lost } = await three(page), title = page.getByTestId("record-title"), text = page.getByTestId("record-text");
  await page.goto("/monitoring");
  await page.getByRole("link", { name: "History", exact: true }).click();
  await item(page, lost).click();
  await page.getByTestId("event-runbook").click();
  await expect(title).toBeFocused();
  await expect(title).toHaveValue(new RegExp(nas.id + " Disconnected$"));
  await expect(text).toHaveValue(new RegExp(`\\[\\[node:${nas.id}\\]\\] Disconnected[^]*\\*\\*Out of memory\\*\\* \\(Likely\\)[^]*\`photo_index\` 11.0 GB[^]*\\[\\[node:${web.id}\\]\\] Immich`));
  // Nothing was changed, so nothing has to be asked.
  await page.keyboard.press("Escape");
  await expect(title).toHaveCount(0);
  await page.getByTestId("event-runbook").click();
  await title.fill("Memory of the photo index " + KEY);
  await page.keyboard.press("Escape");
  const keep = page.getByRole("button", { name: "Keep editing" });
  await keep.click();
  await expect(title).toHaveValue("Memory of the photo index " + KEY);
  // Back asks too, and leaves the event open.
  await page.goBack();
  await keep.click();
  await expect(title).toHaveValue("Memory of the photo index " + KEY);
  // What was typed survives a server that does not answer.
  await page.route("**/api/runbooks", route => route.request().method() === "POST" ? route.fulfill({ status: 500, json: { error: "no" } }) : route.fallback());
  await page.getByTestId("record-save").click();
  await expect(page.getByRole("alert").filter({ hasText: "Not saved. Try again." })).toBeVisible();
  await page.unroute("**/api/runbooks");
  await page.getByTestId("record-save").click();
  await expect(title).toHaveCount(0);
  await expect(page.getByText("Saved as a runbook.")).toBeVisible();
  const saved = (await (await page.request.get("/api/runbooks")).json() as { id: string; title: string; category: string; status: string; nodeRefs: string[]; meta: { event?: string } }[]).find(book => book.title.endsWith(KEY))!;
  books.push(saved.id);
  expect(saved).toMatchObject({ category: "postmortem", status: "in_progress", nodeRefs: [nas.id, web.id], meta: { event: lost.id } });
  await expect(page.getByTestId("event").locator(`[data-book="${saved.id}"]`)).toBeVisible();

  await page.getByRole("button", { name: "Open the runbook" }).click();
  const reader = page.getByTestId("runbook-reader");
  await expect(reader).toContainText("Write down the cause you found.");
  await expect(reader.getByRole("button", { name: nas.id }).or(reader.getByRole("link", { name: nas.id })).first()).toBeVisible();
  if (isMobile) await page.locator(".rw-mobile button").first().click();
  await page.getByTestId("runbook-event").last().click();
  await expect(page.getByTestId("event")).toHaveAttribute("data-event", lost.id);
});

test("many servers fold into their hosts, and a failure can be tried again", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const hosts: Host[] = [];
  for (const name of ["pve", "rack"]) {
    const holder = await host(page, name, { type: "host" });
    hosts.push(holder);
    for (let i = 0; i < 10; i++) hosts.push(await host(page, "vm", { parentId: holder.id }));
  }
  const world: World = { hosts, events: Array.from({ length: 30 }, (_, i) => event(hosts[1], "lost", (i + 1) * 30 * MIN, 5 * MIN)), asked: [], down: true };
  await serve(page, world);
  await page.goto("/monitoring/history");
  const again = hist(page).getByRole("button", { name: /again/i });
  await expect(again).toBeVisible({ timeout: 15_000 });
  world.down = false;
  await again.click();
  const fold = page.getByTestId("lanes").getByRole("button", { name: new RegExp("^" + hosts[0].id) });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(fold).toContainText("11");
  await expect(lane(page, hosts[1])).toHaveCount(0);
  await fold.click();
  await expect(lane(page, hosts[1])).toBeVisible();
  await fold.click();
  await expect(lane(page, hosts[1])).toHaveCount(0);
  await expect(found(page).locator(".hist-item")).toHaveCount(14);
  await found(page).getByRole("button", { name: "Show 16 earlier events" }).click();
  await expect(found(page).locator(".hist-item")).toHaveCount(30);
  expect(await fits(page)).toBe(true);
  // The head of the page and its bar stay, one right below the other.
  if (!isMobile) {
    await hist(page).evaluate(el => { el.scrollTop = 600; });
    const box = (one: string) => hist(page).locator(one).evaluate(el => { const { top, bottom } = el.getBoundingClientRect(); return [Math.round(top), Math.round(bottom)]; });
    await expect.poll(async () => (await box(".mon-top"))[0]).toBe(0);
    expect((await box(".mon-bar"))[0]).toBe((await box(".mon-top"))[1]);
  }
});
