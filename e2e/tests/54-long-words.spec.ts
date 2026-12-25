import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";

// Words of other languages are longer than English and Korean ones. Here every
// text of the app grows the way German does, and still has to fit.
type Texts = { [key: string]: string | Texts };
const grow = (text: string) => {
  const length = text.replace(/\{\{.*?\}\}|<[^>]*>/g, "").length;
  return text + " " + "ngeraustils".repeat(20).slice(0, Math.max(1, Math.round(length * (length < 10 ? .6 : length < 25 ? .4 : .3)) - 1));
};
const longer = (texts: Texts): Texts => Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, typeof text === "string" ? grow(text) : longer(text)]));

async function openLonger(page: Page) {
  let changed = 0;
  await page.route("**/assets/common-*.js", async route => {
    const response = await route.fetch(), { default: texts } = await import("data:text/javascript," + encodeURIComponent(await response.text()));
    changed++;
    await route.fulfill({ response, body: `export default ${JSON.stringify(longer(texts))}` });
  });
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
  await login(page);
  expect(changed).toBe(1);
}

/** What is cut off, sticks out of its box, or lies outside the screen. */
const misfits = (page: Page) => page.evaluate(() => {
  const found: string[] = [];
  if (document.documentElement.scrollWidth > screen.width + 1) found.push("the page is " + document.documentElement.scrollWidth + " wide");
  for (const element of document.querySelectorAll<HTMLElement>("body *")) {
    const own = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim());
    const style = getComputedStyle(element), box = element.getBoundingClientRect();
    // The map cuts its names on purpose. So do its title, next to the switch, and
    // the hint in the search box.
    if (!own.length || box.width < 3 || box.height < 3 || style.visibility === "hidden" || style.opacity === "0" || element.closest("svg, .sr-only, .react-flow, .map-toolbar strong, .topbar-search, .drawer")) continue;
    const text = own.map(node => node.textContent!.trim()).join(" ").slice(0, 60), range = document.createRange();
    range.selectNodeContents(element);
    const { right } = range.getBoundingClientRect(), button = element.closest("button, a, label")?.getBoundingClientRect();
    if (style.overflowX !== "visible" && style.display !== "inline" && (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 2)) found.push("cut: " + text);
    else if (button && right > button.right + 1.5) found.push("out of its button: " + text);
    else if (right > screen.width + 1) found.push("off the screen: " + text);
  }
  return found;
});

const made: string[] = [];
test.afterEach(async ({ page }) => {
  for (const id of made.splice(0).reverse()) expect((await page.request.delete("/api/nodes/" + id)).ok(), "could not delete " + id).toBe(true);
});

test("a node and the map have room for longer words", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  await openLonger(page);
  const id = "long-" + info.project.name;
  for (const node of [{ id, type: "host", meta: { probe: { type: "tcp", host: "192.0.2.10", port: 22 } } },
    { id: id + "-vm", type: "vm", parentId: id, meta: { software: ["postgresql", "grafana", "prometheus", "docker", "redis"] } }]) {
    expect((await page.request.post("/api/nodes", { data: { ...node, name: node.id } })).ok()).toBe(true);
    made.push(node.id);
  }
  await page.goto("/");
  await expect(page.locator(".map-switch")).toBeInViewport({ ratio: 1 });
  expect(await misfits(page), "map").toEqual([]);

  await page.goto("/?node=" + id);
  const tabs = page.locator(".sheet-tabs button");
  await expect(tabs).toHaveCount(5);
  if (mobile) await page.locator(".sheet-expand").click();
  for (const tab of ["summary", "monitor", "children", "links", "docs"]) {
    await page.locator(`.sheet-tabs [data-tab="${tab}"]`).click();
    await expect(page.locator(`.sheet-tabs [data-tab="${tab}"]`)).toHaveAttribute("aria-pressed", "true");
    if (tab === "children") await expect(page.locator(".branch-list .svc-row")).toHaveCount(1);
    for (const one of await tabs.all()) await expect(one).toBeInViewport({ ratio: 1 });
    expect(await misfits(page), tab).toEqual([]);
  }
});

test("the settings have room for longer words", async ({ page, isMobile }) => {
  await openLonger(page);
  await page.goto("/settings");
  const items = page.locator(".settings-nav-item");
  await expect(items).toHaveCount(7);
  for (let i = 0; i < 7; i++) {
    if (isMobile && i) await page.locator(".settings-tools .settings-mobile").first().click();
    await items.nth(i).click();
    await expect(items.nth(i)).toHaveAttribute("aria-current", "page");
    await page.waitForLoadState("networkidle");
    expect(await misfits(page), "part " + (i + 1)).toEqual([]);
  }
});
