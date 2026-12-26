import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";

// Checks are off here, so the values are made up. The servers are real nodes.
// What the page works out from them is in scripts/test-monitoring-page.mjs.
const HOUR = 3_600_000, agent = { type: "system", transport: "agent" };
const made: string[] = [], line = (value: number) => Array.from({ length: 60 }, (_, i) => i === 30 ? null : value + i % 5);
type Host = { id: string; uid: string };
type World = { servers: Record<string, unknown>; high?: unknown[]; events?: unknown[]; disks?: Record<string, unknown[]>; older?: string; asked: string[]; down?: boolean };
const values = (cpu: number, more = {}) => ({ at: Date.now(), cpu, mem: 40, memTotal: 16, disk: 50, diskTotal: 200, netIn: 1_250_000, netOut: 250_000, ...more });

async function host(page: Page, name: string, more: Record<string, unknown> = {}): Promise<Host> {
  const id = name + "-" + randomUUID().slice(0, 6);
  const answer = await page.request.post("/api/nodes", { data: { id, name: id, type: "vm", ...more, meta: { probe: agent, orderIdx: made.length, ...more.meta as object } } });
  expect(answer.ok(), await answer.text()).toBe(true);
  made.push(id);
  return { id, uid: (await answer.json()).uid };
}
async function serve(page: Page, world: World) {
  await page.route("**/api/monitoring/**", async route => {
    const path = new URL(route.request().url()).pathname.replace("/api/monitoring/", "");
    world.asked.push(path);
    if (path === "settings") return route.fallback();
    if (world.down) return route.fulfill({ status: 503, json: { error: "unavailable" } });
    if (path === "now") return route.fulfill({ json: { at: Date.now(), enabled: true, servers: world.servers } });
    if (path === "events") return route.fulfill({ json: { events: world.events ?? [] } });
    const live = Object.fromEntries(Object.keys(world.servers).map(uid => [uid, { cpu: line(20), mem: line(40), disk: line(50), netIn: line(1e6), netOut: line(1e5) }]));
    if (path === "hour") return route.fulfill({ json: { from: Date.now() - HOUR, every: 60_000, servers: live, high: world.high ?? [] } });
    const uid = path.replace("servers/", ""), { disk: used = null, diskTotal: total = null } = (world.servers[uid] ?? {}) as { disk?: number; diskTotal?: number };
    return route.fulfill({ json: { from: Date.now() - HOUR, every: 60_000, lines: Object.values(live)[0], disks: world.disks?.[uid] ?? [{ path: "/", system: true, used, total, left: total && used !== null ? total * (1 - used / 100) : null }], olderAgent: world.older === uid, allowed: "on", processes: [{ name: "postgres", count: 3, cpu: 12.34, memory: 3 * 2 ** 30 }] } });
  });
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
  await login(page);
});
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  for (const id of made.splice(0).reverse()) await page.request.delete("/api/nodes/" + id);
});
const mon = (page: Page) => page.getByTestId("monitoring"), row = (page: Page, one: Host) => mon(page).getByRole("row").filter({ has: page.locator(`[data-server="${one.id}"]`) });
const panel = (page: Page, isMobile: boolean, name: string) => isMobile ? page.getByRole("dialog", { name }) : page.getByRole("complementary", { name });
const top = (one: Locator) => one.evaluate(el => Math.round(el.getBoundingClientRect().top));
const fits = (page: Page) => mon(page).evaluate(el => el.scrollWidth <= el.clientWidth);

test("the servers, what needs a look, and one of them in detail", async ({ page, isMobile }) => {
  const nas = await host(page, "nas", { type: "host" }), pve = await host(page, "pve", { type: "host" }), db = await host(page, "db", { parentId: pve.id }), bare = await host(page, "bare", { type: "host", meta: { probe: undefined } });
  const world: World = { asked: [], servers: { [nas.uid]: { silent: { since: Date.now() - 12 * 60_000, cause: null } }, [pve.uid]: values(12), [db.uid]: values(64, { disk: 91.4 }) },
    high: [{ uid: db.uid, what: "disk", value: 91.4, since: Date.now() - 50 * HOUR, fullAt: Date.now() + 240 * HOUR, left: 17.2 }],
    events: [{ id: randomUUID(), uid: pve.uid, checkKey: null, kind: "lost", from: Date.now() - 2 * HOUR, to: Date.now() - 1.5 * HOUR, facts: { name: "pve", boot: Date.now() - 1.5 * HOUR, others: [{ uid: db.uid, name: "db", program: "PostgreSQL" }] } }] };
  await serve(page, world);
  await page.goto(isMobile ? "/" : "/?node=" + bare.id);
  const enter = async () => {
    if (isMobile) await page.locator("button.topbar-menu").click();
    await page.getByTestId("open-monitoring").click();
  };
  await enter();
  await page.getByTestId("monitoring-close").click();
  await expect(page).toHaveURL(isMobile ? /\/$/ : new RegExp("node=" + bare.id));
  await enter();
  await expect(page).toHaveURL(/\/monitoring$/);
  await expect(mon(page).getByRole("heading", { level: 1, name: "Monitoring" })).toBeFocused();

  await expect(row(page, db)).toContainText("64%");
  await expect(row(page, nas)).toContainText("Disconnected · last signal");
  await expect(row(page, db).locator("[data-high]")).toContainText("91%");
  // The missing minute is a hole.
  await expect(row(page, db).locator("[data-label=CPU] .mon-line")).toHaveCount(2);
  const order = await mon(page).locator("[data-server]").evaluateAll(list => list.map(one => one.getAttribute("data-server")!));
  expect(order.filter(id => made.includes(id))).toEqual([nas.id, pve.id, db.id]);
  const look = page.getByTestId("attention").getByRole("listitem");
  await expect(look.filter({ hasText: nas.id })).toContainText("No values for 12 minutes.");
  await expect(look.filter({ hasText: db.id })).toContainText(/Estimated to be full around .+ at this rate\. 17\.2\sGB left\./);
  await expect(page.getByTestId("events").getByRole("listitem")).toContainText(/Disconnected · 30 minutes.*Restarted · Also failing: db PostgreSQL/s);
  await expect(page.getByTestId("missing")).toContainText("without usage data");
  expect(await fits(page)).toBe(true);

  // One server: in the address, and Back closes it before the page.
  // All of the row answers, though the button is the name.
  await row(page, db).locator(".mon-cell").first().click({ force: true });
  const one = panel(page, isMobile, db.id);
  await expect(one.getByRole("heading", { level: 2 })).toHaveText(db.id);
  await expect(one).toContainText("Connected to " + pve.id);
  await expect(one).toContainText("17.2 GB of 200 GB left");
  await expect(one).toContainText("In 10 · out 2");
  await expect(one.getByRole("row", { name: /postgres/ })).toContainText(/×3.*12%.*3\.0\sGB/);
  await expect(page).toHaveURL(new RegExp("server=" + db.id));
  await page.reload();
  await expect(one).toBeVisible();
  await page.goBack();
  await expect(one).toBeHidden();
  await expect(page).toHaveURL(/\/monitoring$/);
  await page.goForward();
  await expect(one).toBeVisible();
  await one.getByRole("button", { name: "Close" }).click();
  await expect(one).toBeHidden();
  await expect(page).toHaveURL(/\/monitoring$/);
  await look.filter({ hasText: db.id }).getByRole("button").click();
  await expect(one.getByRole("heading", { level: 2 })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(one).toBeHidden();
  // Focus goes back to where the dialog was opened, or to the row of the server beside it.
  await expect(isMobile ? look.filter({ hasText: db.id }).getByRole("button") : mon(page).locator(`[data-server="${db.id}"]`)).toBeFocused();

  // One more does nothing. The panel of the node on the map behind it must not answer.
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/monitoring$/);

  // Settings open in front of it. Closing them leads back.
  await page.getByTestId("monitoring-settings").click();
  await expect(page.getByTestId("keep-days")).toBeVisible();
  await expect(mon(page)).toBeAttached();
  await page.goBack();
  await expect(page.getByTestId("keep-days")).toBeHidden();
  await expect(page).toHaveURL(/\/monitoring$/);

  // The map stands still behind the page. What changed meanwhile is there when it comes back.
  const renamed = bare.id + "-new";
  expect((await page.request.patch("/api/nodes/" + bare.id, { data: { name: renamed } })).ok()).toBe(true);
  // Whoever is not connected yet can be, from here.
  await expect(page.getByTestId("missing")).toContainText(renamed, { timeout: 15_000 });
  await page.getByTestId("missing").getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByRole("button", { name: "Connect an agent on " + renamed }).click();
  await expect(page).toHaveURL(new RegExp("node=" + bare.id));
  await expect(mon(page)).toHaveCount(0);
  await expect(page.locator(`.react-flow__node[data-id="${bare.id}"]`)).toContainText(renamed);
});

test("every disk of a server is there, and the fullest one stands for it", async ({ page, isMobile }) => {
  const nas = await host(page, "nas", { type: "host" }), web = await host(page, "web"), day = 24 * HOUR, deep = "/srv/photos/2026/originals/from-the-camera";
  const world: World = { asked: [], older: web.uid, servers: { [nas.uid]: values(12, { disk: 96.2, diskTotal: 1800, diskName: deep }), [web.uid]: values(20, { disk: 71 }) },
    high: [{ uid: nas.uid, what: "disk", name: deep, value: 96.2, since: Date.now() - 50 * HOUR, fullAt: null, left: 68.4 }, { uid: nas.uid, what: "disk", name: "/backup", value: 91.4, since: Date.now() - day, fullAt: Date.now() + 10 * day, left: 4.8 }],
    disks: { [nas.uid]: [{ path: deep, used: 96.2, total: 1800, left: 68.4 }, { path: "/backup", used: 91.4, total: 55.8, left: 4.8, fullAt: Date.now() + 10 * day }, { path: "/", system: true, used: 40, total: 200, left: 120 }, { path: "/boot", used: 21, total: 1, left: 0.8 },
      { path: "/home", state: "hidden", used: null, total: null, left: null }, { path: "/mnt/closed", state: "denied", used: null, total: null, left: null }, { path: "/srv/old", used: null, total: null, left: null, goneSince: Date.now() - 2 * day }] } };
  await serve(page, world);
  await page.goto("/monitoring?view=table");
  await expect(row(page, nas).locator("[data-label=Disk]")).toContainText(deep);
  await expect(row(page, web).locator("[data-label=Disk]")).not.toContainText("/");
  // One line for the server, whatever the number of disks. A date is only ever an estimate.
  const look = page.getByTestId("attention").getByRole("listitem");
  await expect(look).toHaveCount(1);
  await expect(look).toContainText(/96%.*from-the-camera.*68\.4\sGB left · \/backup 91%, 4\.8\sGB left, estimated to be full around/);
  expect(await fits(page)).toBe(true);
  const find = mon(page).getByRole("searchbox");
  await find.fill("disk>90");
  await expect(row(page, web)).toHaveCount(0);
  await expect(row(page, nas)).toHaveCount(1);
  await find.press("Escape");

  await row(page, nas).locator(".mon-cell").first().click({ force: true });
  const one = panel(page, isMobile, nas.id), disks = one.getByTestId("disks"), items = disks.getByRole("listitem");
  await expect(disks.getByRole("heading")).toHaveText("Disk6 in total");
  await expect(items).toHaveCount(4);
  await expect(items.first()).toContainText("68.4 GB of 1.8 TB left");
  await expect(items.nth(1)).toContainText("Estimated to be full around");
  await expect(disks.getByRole("link", { name: "How to collect /home" })).toHaveAttribute("href", /docs\/agent\/#collecting-home$/);
  await disks.getByRole("button", { name: "Show 3 more" }).click();
  await expect(items).toHaveCount(7);
  await expect(items.nth(4)).toContainText("Not collected because of a security setting");
  await expect(items.nth(5)).toContainText("No permission");
  await expect(items.nth(6)).toContainText("Not seen since");
  expect(await one.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.goto("/monitoring?server=" + web.id);
  await expect(panel(page, isMobile, web.id)).toContainText("Update it to 0.5.0 or newer to see every disk.");
});

test("what is opened right after the search was cleared stays open", async ({ page, isMobile }) => {
  const nas = await host(page, "nas", { type: "host" }), web = await host(page, "web");
  await serve(page, { asked: [], servers: { [nas.uid]: values(12, { disk: 96 }), [web.uid]: values(20) } });
  await page.goto("/monitoring?view=table");
  const find = mon(page).getByRole("searchbox");
  // Both before the page has a moment to draw, as on a busy computer. The address is written after that.
  const clearAnd = (selector: string) => page.evaluate(selector => {
    document.querySelector("input[type=search]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    document.querySelector<HTMLElement>(selector)!.click();
  }, selector);
  const search = async () => {
    await find.fill("disk>90");
    await expect(row(page, web)).toHaveCount(0);
    await expect(page).toHaveURL(/q=disk/);
  };
  await search();
  await clearAnd(`[data-server="${nas.id}"]`);
  await expect(page).toHaveURL(url => url.searchParams.get("server") === nas.id && !url.searchParams.has("q"));
  await expect(panel(page, isMobile, nas.id)).toBeVisible();
  // Back closes it and nothing else.
  await page.goBack();
  await expect(panel(page, isMobile, nas.id)).toHaveCount(0);
  await expect(find).toBeVisible();

  await page.goto("/monitoring?view=table");
  await search();
  await clearAnd('a[href^="/monitoring/history"]');
  await expect(page).toHaveURL(/\/monitoring\/history/);
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/monitoring\/history/);
});

test("the order holds still under the pointer, and a pause asks for nothing", async ({ page, isMobile }) => {
  test.skip(isMobile, "a finger does not rest on a row");
  const a = await host(page, "a"), b = await host(page, "b"), world: World = { asked: [], servers: { [a.uid]: values(80), [b.uid]: values(30) } };
  await serve(page, world);
  await page.goto("/monitoring?sort=cpu");
  const order = () => mon(page).locator("[data-server]").evaluateAll(list => list.map(one => one.getAttribute("data-server")!));
  const mine = async () => (await order()).filter(id => made.includes(id));
  await expect.poll(mine).toEqual([a.id, b.id]);
  await row(page, b).hover();
  world.servers = { [a.uid]: values(10), [b.uid]: values(90) };
  await expect(row(page, b)).toContainText("90%", { timeout: 9000 });
  expect(await mine()).toEqual([a.id, b.id]);
  await page.mouse.move(700, 5);
  await expect.poll(mine).toEqual([b.id, a.id]);

  const pause = mon(page).locator(".mon-hold"), status = mon(page).getByRole("status");
  await pause.click();
  await expect(status).toContainText("Paused · values from");
  await expect(pause).toHaveAttribute("aria-pressed", "true");
  world.asked.length = 0;
  await page.waitForTimeout(6000);
  expect(world.asked).toEqual([]);
  await pause.click();
  await expect(status).toHaveText("Updates every 5 seconds");
  // The last values stay when nothing comes any more.
  world.down = true;
  await expect(status).toContainText("No new values", { timeout: 12_000 });
  await expect(row(page, b)).toContainText("90%");
});

test("many servers are tiles that can be found, grouped and kept", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const pve = await host(page, "pve", { type: "host" }), world: World = { asked: [], servers: { [pve.uid]: values(33) } }, all: Host[] = [];
  for (let i = 0; i < 24; i++) {
    const one = await host(page, "box" + i, { parentId: i < 6 ? pve.id : undefined, tags: i % 8 ? [] : ["blue"] });
    all.push(one);
    world.servers[one.uid] = i === 5 ? { silent: { since: Date.now() - HOUR, cause: "host" } } : values(i, { mem: i * 4 });
  }
  await serve(page, world);
  await page.goto("/monitoring");
  const tiles = mon(page).locator(".mon-tile"), find = mon(page).getByRole("searchbox"), group = mon(page).locator(".mon-group").filter({ hasText: pve.id });
  await expect(group.locator(".mon-tile")).toHaveCount(6);
  await expect(group.locator(".mon-host")).toHaveAccessibleName(pve.id + ", CPU 33%");
  await expect(mon(page).locator(`.mon-tile[data-server="${all[5].id}"]`)).toHaveAccessibleName(new RegExp("^" + all[5].id + ", Shut down · last signal"));
  await expect(page.getByTestId("attention")).toContainText(all[5].id);
  expect(await fits(page)).toBe(true);

  await find.fill("#blue");
  await expect(tiles).toHaveCount(3);
  await expect(page).toHaveURL(/q=%23blue/);
  await mon(page).getByRole("button", { name: "Save this search" }).click();
  await find.fill("box memory>=88");
  await expect(tiles).toHaveCount(2);
  await find.fill("nothing like this");
  await expect(mon(page)).toContainText("No server matches.");
  await mon(page).getByRole("button", { name: "Clear" }).click();
  await expect(find).toHaveValue("");
  await page.reload();
  const kept = mon(page).getByRole("navigation", { name: "Saved views" });
  await kept.getByRole("button", { name: "#blue", exact: true }).click();
  await expect(tiles).toHaveCount(3);
  await kept.getByRole("button", { name: "Remove the view #blue" }).click();
  await find.press("Escape");
  await expect(kept).toHaveCount(0);

  await mon(page).getByRole("button", { name: "Table", exact: true }).click();
  await expect(mon(page).getByRole("table")).toBeVisible();
  await expect(row(page, all[23])).toContainText("23%");
  await expect(row(page, all[23]).locator(".mon-spark").first()).toBeAttached();
  await expect(page).toHaveURL(/view=table/);
  if (!isMobile) {
    const memory = mon(page).getByRole("columnheader", { name: "Memory" }), order = page.getByTestId("monitoring-order");
    await memory.getByRole("button").click();
    await expect(memory).toHaveAttribute("aria-sort", "descending");
    await expect(order).toContainText("Memory");
    await memory.getByRole("button").click();
    await expect(memory).toHaveAttribute("aria-sort", "none");
    await expect(order).toContainText("Topology order");
    // The head of the page, its bar and the names of the columns stay one below the other.
    await mon(page).evaluate(el => { el.scrollTop = 700; });
    const head = mon(page).locator(".mon-top"), bar = mon(page).locator(".mon-bar"), columns = mon(page).locator(".mon-heads");
    await expect.poll(() => top(head)).toBe(0);
    const below = async (one: Locator) => one.evaluate(el => Math.round(el.getBoundingClientRect().bottom));
    expect(await top(bar)).toBe(await below(head));
    // They overlap a little, so that no zoom leaves a gap where the rows show through.
    const over = await below(bar) - await top(columns);
    expect(over).toBeGreaterThanOrEqual(1);
    expect(over).toBeLessThanOrEqual(3);
    // In a low window they would cover everything.
    await page.setViewportSize({ width: 640, height: 320 });
    await mon(page).evaluate(el => { el.scrollTop = 700; });
    await expect.poll(() => below(head)).toBeLessThan(0);
    expect(await fits(page)).toBe(true);
  }
});

test("few servers have the same tools, and the page opens as it was left", async ({ page, isMobile }) => {
  const pve = await host(page, "pve", { type: "host" }), db = await host(page, "db", { parentId: pve.id, tags: ["blue"] }), web = await host(page, "web");
  await serve(page, { asked: [], servers: { [pve.uid]: values(12), [db.uid]: values(64), [web.uid]: values(30) } });
  await page.goto("/monitoring");
  const table = mon(page).getByRole("table"), tiles = mon(page).locator(".mon-tile"), find = mon(page).getByRole("searchbox");
  await expect(table).toBeVisible();
  await find.fill("#blue");
  await expect(row(page, db)).toBeVisible();
  await expect(row(page, web)).toHaveCount(0);
  await find.press("Escape");
  await expect(row(page, web)).toBeVisible();
  await mon(page).getByRole("button", { name: "Tiles", exact: true }).click();
  await expect(tiles.filter({ hasText: db.id })).toBeVisible();
  await expect(page.getByTestId("attention")).toBeVisible();
  await expect(page.getByTestId("events")).toBeVisible();
  expect(await fits(page)).toBe(true);
  // Without a word in the address too.
  await page.goto("/monitoring");
  await expect(tiles.filter({ hasText: db.id })).toBeVisible();
  await expect(table).toHaveCount(0);
  await tiles.filter({ hasText: db.id }).click();
  await expect(panel(page, isMobile, db.id)).toContainText("#blue");
});

test("without any server the page says how to begin", async ({ page }) => {
  const bare = await host(page, "bare", { type: "host", meta: { probe: undefined } });
  await serve(page, { asked: [], servers: {} });
  await page.goto("/monitoring");
  await expect(mon(page).getByRole("heading", { name: "No server sends usage data yet" })).toBeVisible();
  await expect(mon(page).getByRole("link", { name: /guide/i })).toHaveAttribute("href", /monitoring\//);
  await expect(mon(page).getByRole("button", { name: "Connect an agent on " + bare.id })).toBeVisible();
});

test("a shorter time asks before it deletes", async ({ page }) => {
  let saved: number | undefined;
  await page.goto("/settings/monitoring");
  const choice = page.getByTestId("keep-days"), pick = async (name: string) => { await choice.click(); await page.getByRole("option", { name, exact: true }).click(); };
  await expect(choice).toContainText("1 year");
  await pick("Forever");
  await expect(choice).toContainText("Forever");
  await expect.poll(async () => (await (await page.request.get("/api/monitoring/settings")).json()).keepDays).toBe(0);
  // Nothing is that old here, so nothing has to be asked.
  await pick("1 year");
  await expect.poll(async () => (await (await page.request.get("/api/monitoring/settings")).json()).keepDays).toBe(365);
  await page.route("**/api/monitoring/settings", async route => {
    if (route.request().method() === "PATCH") saved = route.request().postDataJSON().keepDays;
    return route.fulfill({ json: { keepDays: saved ?? 365, choices: [90, 180, 365, 730, 0], bytes: 9_000_000, oldest: Date.now() - 300 * 24 * HOUR, servers: 3 } });
  });
  await page.reload();
  await pick("3 months");
  const ask = page.getByRole("alertdialog");
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(choice).toContainText("1 year");
  expect(saved).toBeUndefined();
  await pick("3 months");
  await ask.getByRole("button", { name: /delete/i }).click();
  await expect(choice).toContainText("3 months");
  expect(saved).toBe(90);
});
