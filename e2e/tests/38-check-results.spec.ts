import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
  await login(page);
});

// Real checks, run by the server against itself: this file needs the app to
// listen on the port the tests open, as it does in CI.
test("a check never calls a silent, closed or wrong target healthy, and says why", async ({ page }) => {
  const id = "check-" + Date.now(), port = Number(new URL(page.url()).port || 80);
  expect((await page.request.post("/api/nodes", { data: { id, type: "vm", name: id } })).ok()).toBe(true);
  const check = async (data: object) =>
    (await page.request.post(`/api/nodes/${id}/probe/test`, { data: { timeoutMs: 1500, ...data } })).json();
  try {
    expect((await check({ type: "tcp", host: "127.0.0.1", port })).status).toBe("ok");
    // 203.0.113.0/24 is reserved for documentation, so nothing answers there.
    expect((await check({ type: "tcp", host: "203.0.113.1", port: 80 })).status).toBe("err");

    const url = `http://127.0.0.1:${port}/`;
    const refused = await check({ type: "http", url: "http://127.0.0.1:81/" });
    expect(refused.status).toBe("err");
    expect(refused.message).toContain("ECONNREFUSED");
    expect((await check({ type: "http", url: url.replace("http:", "https:") })).message).not.toBe("fetch failed");
    for (const expected of [200, [200, 302], "200", "302,200"]) {
      expect((await check({ type: "http", url, expect: expected })).status, JSON.stringify(expected)).toBe("ok");
    }
    expect((await check({ type: "http", url, expect: "302" })).status).toBe("err");

    // The app answers any address with its own page. That is not a host's metrics.
    expect(await check({ type: "system", host: "127.0.0.1", port }))
      .toMatchObject({ status: "unknown", message: "no node_exporter metrics" });
  } finally {
    await page.request.delete("/api/nodes/" + id);
  }
});

test("the base check explains its failure and can wait for several in a row", async ({ page, isMobile }) => {
  const id = "worker", now = new Date().toISOString();
  const raw = "connect ECONNREFUSED 192.0.2.9:9100";
  const failed = { status: "err", reason: "result", periodMs: 30000, validForMs: 60000 };
  const probe = { type: "system", host: "192.0.2.9" };
  const node = {
    id, uid: id, name: id, type: "vm", tags: [], status: "err", monitored: true, parentId: null,
    meta: { probe, software: ["redis"], observed: { health: { status: "err", source: "system", message: raw, lastCheckedAt: now } } },
    currentHealth: { ...failed, primary: "infra", extraFailures: [], checks: { infra: failed } },
  };
  const writes: { probe: object }[] = [];
  await page.route("**/api/inventory", r => r.fulfill({ json: {
    nodes: [node], edges: [], collector: { enabled: true, intervalMs: 30000, timeoutMs: 3000, freshnessMultiplier: 2 },
  } }));
  await page.route("**/api/nodes/worker", r => {
    writes.push(r.request().postDataJSON().meta);
    Object.assign(node.meta, writes.at(-1));
    return r.fulfill({ json: node });
  });
  await page.goto("/?node=" + id);
  if (isMobile) await page.locator(".sheet-expand").tap();
  await expect(page.locator(".node-monitor-summary")).toContainText("시스템 · 연결이 거부됨");
  await expect(page.locator(".node-monitor-summary .node-monitor-state")).toHaveText("장애");
  await page.locator(".node-monitor-summary").click();
  await expect(page.locator('[data-check="redis"]')).toContainText("검사 없음");

  const row = page.locator('[data-check="infra"]'), panel = page.locator(".check-settings");
  await expect(row).toContainText("연결이 거부됨");
  for (const [choice, saved] of [["3회", { ...probe, failureThreshold: 3 }], ["1회", probe]] as const) {
    await row.click();
    await expect(panel.locator(".check-settings-reading")).toContainText(raw);
    await expect(panel).toContainText("node_exporter가 설치되어");
    await panel.getByRole("combobox", { name: "연속 실패 기준" }).click();
    await page.getByRole("option", { name: choice, exact: true }).click();
    // Only the count changed, so the last result must not be thrown away.
    await expect(panel).not.toContainText("기록이 삭제됩니다");
    await panel.locator(".nf-btn--primary").click();
    await expect(panel).toBeHidden();
    expect(writes.at(-1)!.probe).toEqual(saved);
  }
});
