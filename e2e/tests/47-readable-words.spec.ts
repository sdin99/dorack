import { test, expect, login } from "./fixtures.js";

test("what a Kubernetes check found reads in Korean", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  const id = "words-ns-" + info.project.name;
  expect((await page.request.post("/api/nodes", { data: { id, name: id, type: "k8s_namespace", meta: { probe: { type: "k8s", namespace: "media" } } } })).ok()).toBe(true);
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
