import { test, expect, login } from "./fixtures.js";

test("topology modes keep selection and aligned controls across panels", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("sorack-lang", "ko");
    localStorage.setItem("sorack-theme", "light");
  });
  const createdAt = "2026-01-01T00:00:00Z";
  const nodes = ["production", "gateway", "core-api", "postgres", "redis", "app-uploads"].map((name, i) => ({
    name, id: name, parentId: i ? "production" : null, type: i ? "k8s_service" : "k8s_namespace",
    status: i === 4 ? "err" : "ok", tags: [], meta: {}, position: { x: 0, y: 0 }, createdAt, updatedAt: createdAt,
  }));
  const edges = [
    ["gateway", "core-api", "routes"], ["core-api", "postgres", "depends"],
    ["core-api", "redis", "depends"], ["core-api", "app-uploads", "mounts"],
  ].map(([sourceId, targetId, type], i) => ({ id: "edge-" + i, sourceId, targetId, type, meta: {}, createdAt }));
  await page.route("**/api/inventory", route => route.fulfill({ json: { nodes, edges } }));
  await page.route("**/api/runbooks", route => route.fulfill({ json: [] }));
  let writes = 0;
  await page.route("**/api/topology/changes", route => { writes++; return route.abort(); });
  await page.route("**/api/edges/**", route => { writes++; return route.abort(); });
  await login(page);
  const toggle = page.locator(".map-switch");
  const choices = toggle.locator("button");
  const positions = () => toggle.evaluate(el => {
    const r = el.getBoundingClientRect();
    const [a,b] = [...el.querySelectorAll("button")].map(btn => btn.getBoundingClientRect());
    return [a.left-r.left, r.right-b.right, a.top-r.top, r.bottom-b.bottom, b.left-a.right, a.width-b.width];
  });
  await expect(choices.first()).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  const before = await positions();
  [4,4,4,4,2,0].forEach((v,i) => expect(Math.abs(v-before[i])).toBeLessThan(0.6));
  await choices.last().click();
  await expect(page.locator(".react-flow__node")).toHaveCount(5);
  await expect(page.locator(".react-flow__edge")).toHaveCount(4);
  expect(await positions()).toEqual(before);
  await page.locator('.react-flow__node[data-id="core-api"]').click();
  await expect(page.locator(".sheet-head-name")).toHaveText("core-api");
  if (mobile) await page.locator(".sheet-expand").click();
  const tabs = page.locator(".sheet-tabs button");
  await expect(tabs).toHaveCount(3);
  await tabs.nth(1).click();
  await expect(page.locator(".nd-rel")).toHaveCount(4);
  await page.locator(".nd-link-action").click();
  await page.locator(".cx-select").first().click();
  await page.getByRole("searchbox").fill("postg");
  await page.locator(".cx-option").filter({ hasText: "postgres" }).click();
  await expect(page.locator(".cx-warning")).toContainText("이미 있습니다");
  await page.keyboard.press("Escape");
  await expect(page.locator(".cx-editor")).toHaveCount(0);
  await expect(page.locator(".sheet-head-name")).toHaveText("core-api");
  await page.locator(".nd-rel-del").first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", {name:"취소", exact: true}).click();
  await tabs.last().click();
  await expect(page.locator(".nd-empty")).toBeVisible();
  if (mobile) await page.locator(".sheet-expand").click();
  await choices.first().click();
  await expect(page.locator('.react-flow__node[data-id="core-api"]')).toHaveClass(/selected/);
  await expect(page.locator(".sheet-head-name")).toHaveText("core-api");
  if (!mobile) {
    const viewport = page.locator(".react-flow__viewport").first();
    const transform = await viewport.evaluate(el => el.getAttribute("style"));
    const selection = page.url();
    await page.locator(".drawer-settings").last().click();
    await page.getByTestId("settings-size").click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-window")).toHaveCount(0);
    await expect(page).toHaveURL(selection);
    await expect(page.locator(".sheet-head-name")).toHaveText("core-api");
    expect(await viewport.evaluate(el => el.getAttribute("style"))).toBe(transform);
    await page.locator(".drawer-stat-chip--err").click();
    await expect(page.locator(".tree-name")).toHaveText("redis");
    await page.locator(".map-toolbar > button").click();
    await expect(page.locator(".drawer")).toHaveCount(0);
    await expect(page.locator(".sheet")).toHaveCount(0);
    await page.locator(".map-toolbar > button").click();
    await expect(page.locator(".sheet-head-name")).toHaveText("core-api");
  }
  expect(writes).toBe(0);
  expect(errors).toEqual([]);
});
