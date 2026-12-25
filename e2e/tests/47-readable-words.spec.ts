import { test, expect, login } from "./fixtures.js";

const headers = { "X-Dorack-UI": "runbooks" };

// Later tests start from an empty map, and a node with children cannot be deleted.
const made: string[] = [];
test.afterEach(async ({ page }) => {
  for (const id of made.splice(0).reverse()) expect((await page.request.delete("/api/nodes/" + id)).ok(), "could not delete " + id).toBe(true);
});

test("what a Kubernetes check found reads in Korean", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  const id = "words-ns-" + info.project.name;
  expect((await page.request.post("/api/nodes", { data: { id, name: id, type: "k8s_namespace", meta: { probe: { type: "k8s", namespace: "media" } } } })).ok()).toBe(true);
  made.push(id);
  // No cluster runs here, so its answer is added to what the api returns.
  const lastCheckedAt = new Date().toISOString(), message = "2/3 pods ready · 4 cronjob(s)";
  await page.route("**/api/inventory", async route => {
    const response = await route.fetch(), body = await response.json();
    for (const node of body.nodes) if (node.id === id) {
      node.meta.observed = { ...node.meta.observed, health: { status: "warn", message, lastCheckedAt } };
      node.currentHealth = { status: "warn", checks: { infra: { reason: "result", status: "warn" } } };
    }
    await route.fulfill({ response, json: body });
  });
  await page.goto("/?node=" + id);
  if (info.project.name !== "desktop") await page.locator(".sheet-expand").click();
  await page.locator("[data-tab=monitor]").click();
  await expect(page.locator('[data-check="infra"]')).toContainText("파드 2/3개 준비됨 · 크론잡 4개");
});

test("numbered steps count on after a code block", async ({ page }, info) => {
  await login(page);
  const created = await page.request.post("/api/runbooks", { headers, data: { title: "Counting " + info.project.name,
    markdown: "1. First\n2. Second\n\n```sh\necho one\n```\n\n3. Third\n4. Fourth\n" } });
  expect(created.ok()).toBe(true);
  await page.goto("/runbooks/" + (await created.json()).id);
  await expect(page.locator(".rb-content ol")).toHaveCount(2);
  expect(await page.locator(".rb-content ol").evaluateAll(lists => lists.map(list => (list as HTMLOListElement).start))).toEqual([1, 3]);
});

test("every tab of a node is visible in English", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
  await login(page);
  const id = "words-host-" + info.project.name;
  expect((await page.request.post("/api/nodes", { data: { id, name: id, type: "host", meta: {} } })).ok()).toBe(true);
  made.push(id);
  expect((await page.request.post("/api/nodes", { data: { id: id + "-vm", name: id + "-vm", type: "vm", parentId: id, meta: {} } })).ok()).toBe(true);
  made.push(id + "-vm");
  for (const width of info.project.name === "desktop" ? [1024, 1280, 1440, 1920] : [360, 390]) for (const [node, count] of [[id, 5], [id + "-vm", 4]] as const) {
    await page.setViewportSize({ width, height: 860 });
    await page.goto("/?node=" + node);
    await expect(page.locator(".sheet-tabs button")).toHaveCount(count);
    expect(await page.locator(".sheet-tabs").evaluate(tabs => tabs.scrollWidth - tabs.clientWidth), `${count} tabs at ${width}`).toBe(0);
  }
});
