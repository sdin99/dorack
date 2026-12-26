import type { Page } from "@playwright/test";
import { Agent, setup } from "./agent.js";
import { test, expect, login } from "./fixtures.js";

// Checks are off here, so nothing is written down. The answers are made up,
// and the rules behind them are in scripts/test-usage.mjs.
const MIN = 60_000, HOUR = 60 * MIN, GB = 2 ** 30;
const steps = { "1h": [1, 1], "24h": [24, 5], "7d": [168, 30], "30d": [720, 120], "1y": [8760, 1440] } as Record<string, [number, number]>;
function history(range: string, { gpus = 1, days = 400, disks = [] as string[] } = {}) {
  const [hours, minutes] = steps[range], every = minutes * MIN, to = Date.now(), from = to - hours * HOUR;
  // Silent from 11 to 10 hours ago, and it came back with a restart.
  const down = { from: to - 11 * HOUR, to: to - 10 * HOUR }, at: number[] = [];
  for (let time = Math.ceil(from / every) * every; time < to; time += every) if (time > to - days * 24 * HOUR && (time + every <= down.from || time >= down.to)) at.push(time);
  const line = (base: number) => at.map((_, i) => base + i % 7);
  const series = [
    { key: "cpu", gpu: 0, mean: line(20), max: line(50) }, { key: "mem", gpu: 0, mean: line(60), max: line(62), total: at.map(() => 32) }, { key: "disk", gpu: 0, mean: line(77), total: at.map(() => 1843.2), ...(disks.length && { path: "/", label: null, system: true }) },
    ...disks.map((path, i) => ({ key: "disk", gpu: 0, path, label: null, system: false, mean: line(30 + i), total: at.map(() => 400), ...(i && { goneSince: to - 50 * HOUR }) })),
    ...Array.from({ length: gpus }, (_, i) => [{ key: "gpu", gpu: i + 1, mean: line(5), max: line(30) }, { key: "vram", gpu: i + 1, mean: line(21), max: line(22), total: at.map(() => 16) }]).flat()];
  return { range, from, to, since: at[0] ?? null, every, apart: 2.5 * every, at, series,
    marks: [{ kind: "silent", ...down }, { kind: "boot", from: down.to, to: down.to }].filter(mark => mark.to > from) };
}

async function open(page: Page, isMobile: boolean, answer: (range: string) => unknown = range => history(range)) {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
  await login(page);
  const asked: string[] = [];
  await page.route("**/api/usage/*", route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("tz")).toBeTruthy();
    asked.push(query.get("range")!);
    return route.fulfill({ json: answer(query.get("range")!) });
  });
  const node = await setup(page.request, { probe: { type: "system", transport: "agent" } }), agent = new Agent(page.request);
  made.push(node.id);
  await agent.enroll(await node.code());
  expect(await agent.report({ metrics: { cpuPercent: 23, memoryUsed: 19 * GB, memoryTotal: 32 * GB, diskUsed: 700 * GB, diskTotal: 900 * GB, uptimeSeconds: 36_000,
    gpus: [{ name: "Example GPU", percent: 6, memoryUsed: 3 * GB, memoryTotal: 16 * GB }] } })).toBe(200);
  await page.goto("/?node=" + node.id);
  if (isMobile) await page.locator(".sheet-expand").tap();
  await expect(page.locator(".nd-gauge")).toHaveCount(5);
  return { asked, node };
}
const made: string[] = [];
test.afterEach(async ({ page }) => {
  await page.unroute("**/api/usage/*");
  for (const id of made.splice(0)) expect((await page.request.delete("/api/nodes/" + id)).ok()).toBe(true);
});
const dialog = (page: Page) => page.getByRole("dialog", { name: /^Usage of / });

test("a graph beside every gauge opens the window with all of them", async ({ page, isMobile }) => {
  const { asked, node } = await open(page, isMobile);
  await expect(page.locator(".usage-small svg")).toHaveCount(5);
  await expect(page.locator(".usage-caption")).toHaveText("Last 24 hours");
  // The hour of silence is a hole in the line, not a zero.
  await expect(page.getByTestId("usage-small-cpu").locator(".usage-line")).toHaveCount(2);
  await expect(page.getByTestId("usage-small-cpu").locator("[data-mark=silent]")).toHaveCount(1);
  const button = page.getByRole("button", { name: "Usage history" });
  await button.click();
  await expect(dialog(page).getByRole("heading")).toHaveText("Usage of " + node.id);
  await expect(dialog(page).locator(".usage-top b")).toHaveText(["CPU", "Memory", "Disk", "GPU", "VRAM"]);
  await expect(dialog(page).locator(".usage-legend span")).toHaveText(["Average", "Highest at that time", "Disconnected"]);
  await expect(dialog(page).locator(".usage-label")).toHaveText(/^\d\d:\d\d restart$/);
  // The graph says what is certain. Nobody knows whether it failed.
  await expect(dialog(page)).not.toContainText(/fail|down|error/i);
  if (isMobile) {
    const box = (await dialog(page).boundingBox())!, size = page.viewportSize()!;
    expect([box.x, box.y, box.width, box.height].map(Math.round)).toEqual([0, 0, size.width, size.height]);
  }
  expect(await dialog(page).evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
  for (const [name, range] of [["1 hour", "1h"], ["7 days", "7d"], ["30 days", "30d"], ["1 year", "1y"]]) {
    await dialog(page).getByRole("button", { name }).click();
    await expect(dialog(page).getByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
    await expect(dialog(page).locator(".usage-charts:not([data-stale]) .usage-line").first()).toBeVisible();
    expect(asked.at(-1)).toBe(range);
    expect(await dialog(page).locator(".usage-chart").last().locator(".usage-axis").count(), range).toBeGreaterThan(4);
  }
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await expect(button).toBeFocused();
  // The panel under it stays open.
  await expect(page.locator(".nd-gauge")).toHaveCount(5);
  // A graph can be pressed too, and the window opens there.
  await page.getByTestId("usage-small-vram1").click();
  await expect(dialog(page).locator("[data-series=vram1]")).toBeInViewport();
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await expect(dialog(page)).toBeHidden();
});

test("a graph for every disk", async ({ page, isMobile }) => {
  const { node } = await open(page, isMobile, range => history(range, { gpus: 0, disks: ["/srv/data", "/srv/old \"one\""] }));
  await page.getByTestId("usage-small-disk").first().click();
  await expect(dialog(page).locator(".usage-top b")).toHaveText(["CPU", "Memory", "Disk /", "Disk /srv/data", "Disk /srv/old \"one\""]);
  await expect(dialog(page).locator(".usage-chart").last()).toContainText("Not seen since");
  expect(await dialog(page).evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
  await expect(dialog(page).getByRole("heading")).toHaveText("Usage of " + node.id);
});

test("one line reads all graphs, with the pointer and with the keyboard", async ({ page, isMobile }) => {
  await open(page, isMobile);
  await page.getByRole("button", { name: "Usage history" }).click();
  const charts = dialog(page).getByRole("slider"), values = dialog(page).locator(".usage-top strong"), time = dialog(page).locator(".usage-time");
  await expect(charts).toHaveAttribute("aria-valuetext", /CPU \d+%, Memory \d+%, Disk \d+%, GPU \d+%, VRAM \d+%$/);
  await expect(time).toBeHidden();
  const box = (await charts.boundingBox())!, at = (hoursAgo: number) => ({ x: 34 + (24 - hoursAgo) / 24 * (box.width - 39), y: 70 });
  const point = (hoursAgo: number) => isMobile ? charts.tap({ position: at(hoursAgo) }) : charts.hover({ position: at(hoursAgo) });
  await point(5);
  await expect(dialog(page).locator(".usage-cursor")).toHaveCount(5);
  await expect(time).toHaveText(/\d\d:\d\d$/);
  await expect(values).toHaveText([/^2\d%$/, /^6\d%$/, /^(7|8)\d%$/, /^\d+%$/, /^2\d%$/]);
  await expect(dialog(page).locator(".usage-top span")).toHaveText([/^highest 5\d%$/, /^\d+\.\d \/ 32\.0 GB · highest 6\d%$/, /^1\.\d \/ 1\.8 TB$/, /^highest 3\d%$/, /^[34]\.\d \/ 16\.0 GB · highest 2\d%$/]);
  await point(10.5);
  await expect(time).toHaveText(/ · Disconnected$/);
  await expect(values).toHaveText(["–", "–", "–", "–", "–"]);
  if (!isMobile) {
    await page.mouse.move(2, 2);
    await expect(time).toBeHidden();
  }
  // To the last reading before the silence, and into it.
  await charts.focus();
  await page.keyboard.press("Home");
  const first = await charts.getAttribute("aria-valuetext");
  await page.keyboard.press("ArrowRight");
  await expect(charts).not.toHaveAttribute("aria-valuetext", first!);
  for (let i = 0; i < 13; i++) await page.keyboard.press("PageUp");
  await expect(charts).toHaveAttribute("aria-valuetext", /, Disconnected(, |$)/);
  await expect(charts).not.toHaveAttribute("aria-valuetext", /CPU/);
  await page.keyboard.press("End");
  await expect(charts).toHaveAttribute("aria-valuetext", /CPU/);
});

test("a new history says when it starts, and none is not an empty graph", async ({ page, isMobile }) => {
  let answer: (range: string) => object = range => history(range, { days: 2, gpus: 2 });
  await open(page, isMobile, range => answer(range));
  await page.getByRole("button", { name: "Usage history" }).click();
  await expect(dialog(page).locator(".usage-top b")).toHaveText(["CPU", "Memory", "Disk", "GPU 1", "VRAM 1", "GPU 2", "VRAM 2"]);
  await expect(dialog(page).locator(".usage-since")).toBeHidden();
  await dialog(page).getByRole("button", { name: "30 days" }).click();
  await expect(dialog(page).locator(".usage-since")).toHaveText(/^The history starts on .+\d\d:\d\d\.$/);
  // The first minute after the update.
  answer = range => ({ ...history(range), at: [], series: [], marks: [], since: null });
  await page.reload();
  if (isMobile) await page.locator(".sheet-expand").tap();
  await expect(page.locator(".nd-gauge")).toHaveCount(5);
  await expect(page.locator(".usage-small, .usage-caption")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Usage history" })).toHaveCount(0);
});

test("only a signed-in person reads the history, of a node that is there", async ({ page, playwright, baseURL }) => {
  await login(page);
  const node = await setup(page.request), get = (path: string) => page.request.get("/api/usage/" + path);
  made.push(node.id);
  const empty = await get(node.uid);
  expect(empty.headers()["cache-control"]).toBe("no-store");
  expect(await empty.json()).toMatchObject({ range: "24h", at: [], series: [], since: null });
  for (const range of Object.keys(steps)) expect((await get(`${node.uid}?range=${range}&tz=Asia/Seoul`)).status(), range).toBe(200);
  expect((await get(node.uid + "?range=2h")).status()).toBe(400);
  expect((await get(node.uid + "?range=1y&tz=Mars/Base")).status()).toBe(200);
  expect((await get("00000000-0000-4000-8000-000000000000")).status()).toBe(404);
  const stranger = await playwright.request.newContext({ baseURL });
  expect((await stranger.get("/api/usage/" + node.uid)).status()).toBe(401);
  await stranger.dispose();
});
