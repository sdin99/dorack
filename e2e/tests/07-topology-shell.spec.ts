import { test, expect, login } from "./fixtures.js";

test("topology modes keep selection and aligned controls across panels", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("dorack-lang", "ko");
    localStorage.setItem("dorack-theme", "light");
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
  await expect(tabs).toHaveCount(4);
  await expect(tabs.nth(1)).toHaveText("모니터링");
  await page.locator('.sheet-tabs [data-tab="links"]').click();
  await expect(page.locator(".nd-rel")).toHaveCount(4);
  await page.locator(".nd-link-action").click();
  await page.locator(".cx-select").first().click();
  await page.getByRole("searchbox").fill("postg");
  await page.locator(".cx-option").filter({ hasText: "postgres" }).click();
  await expect(page.locator(".cx-warning")).toContainText("이미 있습니다");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").getByRole("button", { name: "버리기", exact: true }).click();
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

for (const mode of ["structure","connections"]) {
  test(mode + " separates map selection and explicit focus", async ({ page, isMobile }) => {
    await page.addInitScript(() => localStorage.setItem("dorack-map-collapse-v1", JSON.stringify({ folded:true, open:false })));
    const nodes = ["root","folded","open","hidden","visible"].map((id,i) => ({
      name:id, id, uid:id, parentId:[null,"root","root","folded","open"][i], type:"host",
      status:"ok", tags:[], meta:{}, position:{x:0,y:0},
    }));
    const edges = nodes.slice(1).map(n => ({ id:"e"+n.id, sourceId:n.parentId, targetId:n.id, type:"depends", meta:{} }));
    await page.route("**/api/inventory", route => route.fulfill({ json:{nodes,edges} }));
    await login(page);
    if (mode === "connections") await page.locator(".map-switch button").last().click();
    const viewport = page.locator(".react-flow__viewport").first();
    const camera = () => viewport.evaluate(el=>el.style.transform);
    // The last frames of a motion move the map by thousandths of a pixel.
    const settled = async () => {
      let last = "", now = "";
      await expect.poll(async () => { last = now; now = await camera(); return now === last; }, { intervals:[120] }).toBe(true);
      return now;
    };
    const card = (id:string) => page.locator('.react-flow__node[data-id="'+id+'"]');
    await expect(card("open")).toBeVisible();
    if (mode === "structure") {
      await expect(card("hidden")).toHaveCount(0);
      await expect(card("visible")).toBeVisible();
      if (isMobile) {
        await expect(card("open").locator(".dorack-node-name")).toHaveCSS("font-size", "17px");
        // IntersectionObserver can round a fully visible scaled control down
        // to 0.999999. Check the actual inset on both sides instead.
        await expect.poll(() => card("open").locator(".dorack-branch-toggle").evaluate(button => {
          const rect = button.getBoundingClientRect();
          return Math.min(rect.left, innerWidth - rect.right, rect.top, innerHeight - rect.bottom);
        })).toBeGreaterThanOrEqual(12);
      }
      const left = async (id:string) => (await card(id).boundingBox())!.x;
      await expect.poll(async()=>Math.abs(await left("folded") - await left("open"))).toBeLessThan(1);
    }
    await page.locator(".react-flow__controls-fitview").click();
    await settled();
    const target = card("root");
    // Fit can settle while Playwright waits for the card to become stable.
    // Sample before the selection handler, at the actual start of the gesture.
    await target.evaluate(el => el.addEventListener("pointerdown", () => {
      el.setAttribute("data-press-transform", document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform);
    }, { capture: true, once: true }));
    if (isMobile) await target.tap();
    else await target.click();
    await expect(page.locator(".sheet-head-name")).toHaveText("root");
    // Allow the inspector resize observer and any old 180ms motion to finish.
    await page.waitForTimeout(400);
    expect(await camera()).toBe(await target.getAttribute("data-press-transform"));
    if (isMobile) {
      const box = (await target.boundingBox())!;
      for (let n=0;n<2;n++) await page.touchscreen.tap(box.x+box.width/2, box.y+box.height/2);
    } else await target.dblclick();
    const canvas = page.locator(".map-canvas");
    await expect.poll(async()=>{
      const r = (await target.boundingBox())!, c = (await canvas.boundingBox())!;
      return Math.hypot(r.x+r.width/2-c.x-c.width/2, r.y+r.height/2-c.y-c.height/2);
    }).toBeLessThan(2);
    const focused = await settled();
    await page.locator(".sheet-close").click();
    await expect(page.locator(".sheet")).toHaveCount(0);
    await page.waitForTimeout(250);
    expect(await camera()).toBe(focused);
    // An immediate double click must use the final inspector width too.
    if (isMobile) {
      const box = (await target.boundingBox())!;
      for (let i=0; i<2; i++) await page.touchscreen.tap(box.x+box.width/2, box.y+box.height/2);
    } else await target.dblclick();
    await expect(page.locator(".sheet-head-name")).toHaveText("root");
    await page.waitForTimeout(400);
    const r = (await target.boundingBox())!, c = (await canvas.boundingBox())!;
    expect(Math.hypot(r.x+r.width/2-c.x-c.width/2, r.y+r.height/2-c.y-c.height/2)).toBeLessThan(2);
  });
}
