import type { Page } from "@playwright/test";
import { expect, login } from "./fixtures.js";

// Words of other languages are longer than English and Korean ones. Here every
// text of the app grows the way German does, and still has to fit.
type Texts = { [key: string]: string | Texts };
const grow = (text: string) => {
  const length = text.replace(/\{\{.*?\}\}|<[^>]*>/g, "").length;
  return text + " " + "ngeraustils".repeat(20).slice(0, Math.max(1, Math.round(length * (length < 10 ? .6 : length < 25 ? .4 : .3)) - 1));
};
const longer = (texts: Texts): Texts => Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, typeof text === "string" ? grow(text) : longer(text)]));

export async function openLonger(page: Page) {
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
export const misfits = (page: Page) => page.evaluate(() => {
  const found: string[] = [];
  if (document.documentElement.scrollWidth > screen.width + 1) found.push("the page is " + document.documentElement.scrollWidth + " wide");
  for (const element of document.querySelectorAll<HTMLElement>("body *")) {
    const own = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim());
    const style = getComputedStyle(element), box = element.getBoundingClientRect();
    // The map cuts its names on purpose. So do its title, next to the switch, and
    // the hint in the search box. A field for long text scrolls.
    if (!own.length || box.width < 3 || box.height < 3 || style.visibility === "hidden" || style.opacity === "0" || element.closest("svg, textarea, .sr-only, .react-flow, .map-toolbar strong, .topbar-search, .drawer")) continue;
    const text = own.map(node => node.textContent!.trim()).join(" ").slice(0, 60), range = document.createRange();
    range.selectNodeContents(element);
    // On a phone the title of the monitoring page gives way to its tabs, but only as a whole.
    if (element.matches(".mon-top h1") && range.getBoundingClientRect().top >= box.bottom) continue;
    const { right } = range.getBoundingClientRect(), button = element.closest("button, a, label")?.getBoundingClientRect();
    if (style.overflowX !== "visible" && style.display !== "inline" && (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 2)) found.push("cut: " + text);
    else if (button && right > button.right + 1.5) found.push("out of its button: " + text);
    else if (right > screen.width + 1) found.push("off the screen: " + text);
  }
  return found;
});
