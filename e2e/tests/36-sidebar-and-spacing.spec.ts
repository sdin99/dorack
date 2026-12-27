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
const open = async (page: Page, list = nodes) => {
  await page.route("**/api/inventory", r => r.fulfill({ json: { nodes: list, edges: [] } }));
  await login(page);
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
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

test("the map stays where it is while the sidebar folds", async ({ page, isMobile }) => {
  test.skip(isMobile, "the sidebar lies over the map on a phone");
  await open(page);
  const card = page.locator('.react-flow__node[data-id="atlas"]');
  const settled = async () => {
    let last = "";
    await expect.poll(async () => {
      const now = JSON.stringify(await card.boundingBox()), same = now === last;
      last = now;
      return same;
    }, { intervals: [200] }).toBe(true);
  };
  // Every position the card is painted at, from before the click until the
  // map has been measured again and any late correction would have run.
  const toggle = async () => {
    await settled();
    const seen = card.evaluate(el => new Promise<number[]>(resolve => {
      const xs = new Set<number>(), start = performance.now();
      const look = () => {
        xs.add(Math.round(el.getBoundingClientRect().left));
        if (performance.now() - start < 1000) requestAnimationFrame(look); else resolve([...xs]);
      };
      look();
    }));
    await page.locator(".sidebar-toggle").click();
    return seen;
  };
  const both = async (what: string) => {
    for (const way of ["fold", "unfold"]) expect(await toggle(), `${way}, ${what}`).toHaveLength(1);
  };
  await both("nothing picked");
  await card.click();
  await both("picked on the map");
  await page.locator(".drawer .tree-name").filter({ hasText: "gitops" }).first().click();
  await both("picked in the tree");

  // Opened folded, the first card sits where the sidebar comes back.
  await page.goto("/");
  await expect(card).toBeVisible();
  await toggle();
  await page.reload();
  await expect(card).toBeVisible();
  await settled();
  const pane = await place(page.locator(".react-flow__pane"));
  const from = { x: pane.x + pane.width - 40, y: pane.y + 40 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + pane.x + 30 - (await place(card)).x, from.y, { steps: 5 });
  await page.mouse.up();
  await settled();
  expect((await place(card)).x).toBeLessThan(120);
  expect(await toggle()).toHaveLength(2);
  const drawer = await place(page.locator(".drawer"));
  expect((await place(card)).x).toBeGreaterThanOrEqual(drawer.x + drawer.width);
});

test("the unclassified count belongs to its label", async ({ page, isMobile }) => {
  await open(page, [...nodes, node("blog", "k8s_namespace", "atlas")]);
  if (isMobile) await page.locator(".topbar-menu, .topbar .topbar-icon-btn").first().click();
  // Both at once: on a phone the sidebar is still sliding in.
  const [label, count] = await page.locator(".ns-filter").evaluate(el =>
    ["span", "b"].map(tag => el.querySelector(tag)!.getBoundingClientRect().toJSON() as DOMRect));
  expect(count.x - label.x - label.width).toBeLessThan(12);
  expect(Math.abs(count.y + count.height / 2 - label.y - label.height / 2)).toBeLessThan(2);
});

test("the logo does not move between the map, the runbooks and the monitoring", async ({ page, isMobile }) => {
  await open(page);
  // On a phone the bar of the map starts with the menu button.
  const map = isMobile ? null : await place(page.locator(".topbar .dorack-logo"));
  await page.getByTestId("open-runbooks").click();
  const runbooks = await place(page.locator(".rw-top .dorack-logo"));
  for (const path of ["/monitoring", "/monitoring/history", "/monitoring/reports"]) {
    await page.goto(path);
    const monitoring = await place(page.locator(".mon-top .dorack-logo"));
    for (const other of [map, runbooks]) if (other)
      for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(monitoring[k] - other[k]), path + " " + k).toBeLessThan(1);
  }
});

test("group boxes stay apart and their labels off the cards", async ({ page, isMobile }) => {
  test.skip(isMobile, "phones draw this tree as one narrow column");
  await page.setViewportSize({ width: 1600, height: 1000 });
  await open(page);
  const more = (id: string) => page.locator(`.react-flow__node[data-id="${id}"] .dorack-branch-toggle`);
  await page.locator(".react-flow__node").filter({ hasText: "Platform" }).locator(".dorack-branch-toggle").click();
  await more("ingress").click();
  await more("metrics").click();
  const boxes = page.locator(".dorack-ns-group-box");
  await expect(boxes).toHaveCount(3);
  // One folded sibling has faults, the widest thing the platform box holds.
  await expect(page.locator(".dorack-branch-issues")).toHaveCount(1);

  await expect(async () => {
    const zoom = await page.locator(".react-flow__viewport").evaluate(e => new DOMMatrix(getComputedStyle(e).transform).a);
    const rects = (els: Element[]) => els.map(e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom }; });
    const [groups, labels, cards, faults] = await Promise.all([boxes, page.locator(".dorack-ns-group-label"),
      page.locator(".dorack-node-card"), page.locator(".dorack-branch-issues")].map(l => l.evaluateAll(rects)));
    for (const [i, a] of groups.entries()) for (const b of groups.slice(i + 1)) {
      const apart = Math.max(a.x - b.r, b.x - a.r, a.y - b.b, b.y - a.b) / zoom;
      expect(apart, "gap between two boxes").toBeGreaterThan(8);
    }
    for (const label of labels) {
      const below = cards.filter(c => c.y >= label.y && c.x < label.r && c.r > label.x).map(c => c.y - label.b);
      expect(Math.min(...below) / zoom, "gap between a label and its first card").toBeGreaterThan(4);
    }
    const tier = groups.reduce((a, b) => (b.b - b.y > a.b - a.y ? b : a));
    expect(faults[0].r, "the fault button is inside the box").toBeLessThan(tier.r);
  }).toPass({ timeout: 5000 });
});

test("the add button centres its plus and the storage page is as wide as the others", async ({ page, isMobile }) => {
  await open(page);
  await page.goto("/runbooks");
  await page.getByRole("button", { name: /새 런북/ }).first().click();
  const add = page.locator(".rb-ref-add").first();
  const [button, plus] = [await place(add), await place(add.locator("svg"))];
  expect(Math.abs(button.x + button.width / 2 - plus.x - plus.width / 2)).toBeLessThan(0.6);
  expect(Math.abs(button.y + button.height / 2 - plus.y - plus.height / 2)).toBeLessThan(0.6);
  if (isMobile) return;

  await page.setViewportSize({ width: 1440, height: 900 });
  const width = async (tab: string) => {
    await page.goto(`/settings/${tab}`);
    return (await place(page.locator(".settings-panel"))).width;
  };
  expect(await width("runbook")).toBe(await width("appearance"));
});
