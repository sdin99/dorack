import { test, expect, login } from "./fixtures.js";
import { openLonger, misfits } from "./longer.js";

test("choose what an AI connection reads of the monitoring, with the password, and turn it off", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
  await login(page);
  const link = { id: "test-link", mine: true, maker: "admin", books: true, app: "Claude", uids: ["a"], expires: new Date(Date.now() + 60000).toISOString() };
  const nodes = [...Array.from({ length: 14 }, (_, i) => ({ uid: "s" + i, name: "server-" + String(i).padStart(2, "0"), server: true })), { uid: "proxy", name: "proxy", server: false }];
  let policy: { uids: string[] } | null = null, sent: Record<string, unknown> = {}, tries = 0;
  await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: "https://mcp.example.com/mcp", rows: [{ ...link, monitoringOn: !!policy }] } }));
  await page.route("**/api/ai/books", route => route.fulfill({ json: { revision: "one", nodes: [], active: true, monitoring: !!policy, history: [], policy: null } }));
  await page.route("**/api/ai/monitoring*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("-apply")) {
      if (!tries++) return route.fulfill({ status: 403, json: { error: "reauth" } });
      sent = route.request().postDataJSON();
      policy = sent.policy as typeof policy;
    }
    if (path.endsWith("-off")) policy = null;
    return route.fulfill({ json: { revision: "one", policy, active: true, direct: true, nodes, reads: { count: 1, latest: [{ tool: "get_report", at: new Date().toISOString() }] } } });
  });
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-manage-open").click();
  await page.getByTestId("ai-link-monitoring").click();
  const get = (id: string) => page.getByTestId("monitoring-" + id), panel = get("panel");
  await expect(panel).toContainText("Servers 0 / 14");
  await expect(get("processes")).toBeDisabled();
  await expect(get("ask")).toBeDisabled();
  await expect(get("off")).toHaveCount(0);
  await expect(get("direct")).toBeVisible();
  await get("usage").check();
  await get("processes").check();
  await expect(get("ask")).toBeDisabled();
  await get("usage").uncheck();
  await expect(get("processes")).not.toBeChecked();
  await get("events").check();
  await expect(get("nodes").getByRole("checkbox")).toHaveCount(6);
  await get("more").click();
  await expect(get("nodes")).toContainText("Services and network devices 0 / 1");
  await panel.getByRole("searchbox").fill("server-1");
  await get("all").click();
  await panel.getByRole("searchbox").fill("");
  await expect(panel).toContainText("Servers 4 / 14");
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= window.innerWidth + 1)).toBeTruthy();

  await get("ask").click();
  const password = panel.locator('input[type="password"]');
  await password.fill("wrong");
  await get("apply").click();
  await expect(panel.getByRole("alert")).toContainText("not right");
  await expect(password).toHaveValue("");
  await password.fill("test-only");
  await password.press("Enter");
  await expect(panel.getByRole("status")).toContainText("Refresh the tool list");
  expect(sent).toMatchObject({ id: link.id, revision: "one", policy: { usage: false, events: true, processes: false, uids: ["s10", "s11", "s12", "s13"] } });
  expect(sent.zone).toBeTruthy();
  await get("reads").locator("summary").click();
  await expect(get("reads")).toContainText("Report");

  await get("off").click();
  await expect(panel.getByRole("status")).toContainText("are off");
  await expect(get("events")).not.toBeChecked();
});

test("the monitoring permissions have room for longer words", async ({ page }) => {
  const nodes = [...Array.from({ length: 14 }, (_, i) => ({ uid: "s" + i, name: "server-" + i, server: true })), { uid: "proxy", name: "proxy", server: false }];
  await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: "https://mcp.example.com/mcp", rows: [{ id: "long", mine: true, maker: "admin", books: true, app: "Claude", uids: ["s1"], monitoringOn: true, expires: new Date(Date.now() + 60_000).toISOString() }] } }));
  await page.route("**/api/ai/monitoring*", route => route.fulfill({ json: { revision: "one", policy: { usage: true, events: true, processes: false, uids: ["s1", "s2"] }, active: true, direct: true, nodes,
    reads: { count: 1500, latest: ["list_servers", "get_usage_history", "list_events", "get_report"].map(tool => ({ tool, at: new Date().toISOString() })) } } }));
  await openLonger(page);
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-manage-open").click();
  await page.getByTestId("ai-link-monitoring").click();
  await page.getByTestId("monitoring-more").click();
  await page.getByTestId("monitoring-reads").locator("summary").click();
  expect(await misfits(page), "the permissions").toEqual([]);
  await page.getByTestId("monitoring-processes").check();
  await page.getByTestId("monitoring-ask").click();
  await expect(page.getByTestId("monitoring-apply")).toBeVisible();
  expect(await misfits(page), "the password").toEqual([]);
});
