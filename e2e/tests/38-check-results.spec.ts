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
