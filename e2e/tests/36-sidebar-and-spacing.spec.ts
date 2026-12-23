import type { Locator, Page } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";

// Things that are only wrong by a few pixels, so nothing else notices them.
const node = (id: string, type: string, parentId: string | null, tier?: string, status = "ok") => ({
  id, uid: id, name: id, type, parentId, tags: [], editVersion: "v1", status, monitored: true,
  meta: { observed: { k8s: tier ? { tier } : {} } },
});
const nodes = [
  node("atlas", "k8s_cluster", null),
  ...["ingress", "certs", "gitops", "metrics"].flatMap(ns => [
    node(ns, "k8s_namespace", "atlas", "platform"),
    ...[0, 1].map(i => node(`${ns}-${i}`, "k8s_service", ns, undefined, ns === "gitops" ? "err" : "ok")),
  ]),
];
const place = async (el: Locator) => (await el.boundingBox())!;
const open = async (page: Page) => {
  await page.route("**/api/inventory", r => r.fulfill({ json: { nodes, edges: [] } }));
  await login(page);
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
});

test("the folded sidebar keeps its places where they were", async ({ page, isMobile }) => {
  await open(page);
  if (isMobile) {
    // No rail here. Runbooks stay one tap away in the top bar.
    await expect(page.locator(".sidebar-rail")).toHaveCount(0);
    await expect(page.locator(".topbar").getByTestId("open-runbooks")).toBeVisible();
    return;
  }
  const ids = ["open-runbooks", "open-archive", "open-settings"];
  const icon = (id: string) => page.getByTestId(id).locator("svg");
  const before = await Promise.all(ids.map(id => place(icon(id))));
  const toggle = page.locator(".sidebar-toggle");
  await toggle.click();
  await expect(page.locator(".sidebar-rail")).toBeVisible();
  await expect(page.locator(".drawer")).toHaveCount(0);
  for (const [i, id] of ids.entries()) {
    const now = await place(icon(id));
    expect(Math.abs(now.x - before[i].x), id).toBeLessThan(1);
    expect(Math.abs(now.y - before[i].y), id).toBeLessThan(1);
  }
  await expect(page.getByRole("button", { name: "런북", exact: true })).toBeVisible();

  // One toggle, with the focus on it, and a full-width map beside the rail.
  await expect(toggle).toHaveCount(1);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const rail = await place(page.locator(".sidebar-rail"));
  expect((await place(page.locator(".map-workspace"))).x).toBe(rail.x + rail.width);
  await page.keyboard.press("Enter");
  await expect(page.locator(".drawer")).toBeVisible();
  await expect(toggle).toBeFocused();

  // The folded state still opens each place.
  await toggle.click();
  await page.getByTestId("open-archive").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByTestId("open-runbooks").click();
  await expect(page.locator(".rw-top")).toBeVisible();
});
