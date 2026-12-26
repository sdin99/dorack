import type { APIRequestContext, Page } from "@playwright/test";
import { Agent, CURRENT, setup } from "./agent.js";
import { ADMIN_PASS, expect, login, test } from "./fixtures.js";
import { codeAt, now, post, signIn } from "./second-step.js";

// The hosts are made up. What a real one does with a request is tried by
// scripts/test-agent-update.mjs.
const OLD = "0.3.9", NEW = CURRENT, probe = { type: "system", transport: "agent" };
let secret = "", spare: string[] = [];
const made: string[] = [];

async function turnOn(api: APIRequestContext) {
  const { key, setup } = await (await post(api, "setup", { password: ADMIN_PASS })).json();
  const { codes, ready } = await (await post(api, "verify", { setup, code: codeAt(now() - 1, key) })).json();
  expect((await post(api, "enable", { ready })).status()).toBe(200);
  [secret, spare] = [key, codes];
}
async function host(page: Page, more: object = { update: { state: "on" } }, version = OLD, lostAfterMs?: number) {
  const node = await setup(page.request, { probe: { ...probe, lostAfterMs } }), agent = new Agent(page.request);
  made.push(node.id);
  await agent.enroll(await node.code());
  expect(await agent.report({ version, ...more })).toBe(200);
  return { ...node, agent, say: (more = {}) => agent.report({ version, ...more }) };
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
  await login(page);
});
test.afterEach(async ({ playwright, baseURL }) => {
  const api = await playwright.request.newContext({ baseURL });
  expect((await signIn(api, spare.length ? { recovery: spare.pop() } : {})).status()).toBe(200);
  for (const id of made.splice(0)) await api.delete("/api/nodes/" + id);
  if (spare.length) expect((await post(api, "disable", { password: ADMIN_PASS, recovery: spare.pop() })).status()).toBe(200);
  spare = [];
  await api.dispose();
});

test("hosts are updated one after the other, and a failure leaves the rest alone", async ({ page }) => {
  test.setTimeout(90_000);
  const first = await host(page), second = await host(page), third = await host(page), old = await host(page, {}, "0.3.0");
  const bar = page.getByTestId("agents-bar"), row = (host: { id: string }) => page.locator(`[data-agent="${host.id}"]`);
  const hosts = [first, second, third], ids: string[] = [];
  for (const host of hosts) ids.push((await host.view()).agent.id);
  const update = async (data: object) => page.request.post("/api/agents/updates", { data });

  // Without a second step nothing is offered, and nothing is accepted either.
  await page.goto("/settings/agents");
  await expect(bar).toContainText("turn on two-factor authentication first");
  await expect(bar.getByRole("button", { name: "Set up two-factor" })).toBeVisible();
  await expect(row(first).getByRole("button", { name: "Update the agent on" })).toHaveCount(0);
  expect(await (await update({ agents: ids, version: NEW, code: "123456" })).json()).toEqual({ error: "two_factor_off" });
  await turnOn(page.request);
  for (const [data, status, error] of [[{ agents: [], version: NEW, code: "123456" }, 400, "invalid"], [{ agents: ids, version: "9.9.9", code: "123456" }, 409, "version"],
    [{ agents: [(await old.view()).agent.id], version: NEW, code: codeAt(now(), secret) }, 409, "unavailable"]] as const) {
    const refused = await update(data);
    expect([refused.status(), (await refused.json()).error]).toEqual([status, error]);
  }

  await page.reload();
  await expect(bar).toContainText(`Agent ${NEW} is available`);
  await expect(bar).toContainText("3 servers to update");
  await expect(row(first)).toContainText(`${OLD} · ${NEW} available`);
  await expect(row(old)).toContainText("has to be updated on the server once");
  expect(await page.locator(".settings-content").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await bar.getByRole("button", { name: "Update all" }).click();
  const dialog = page.getByRole("dialog", { name: "Update agents" }), code = dialog.getByRole("textbox"), go = dialog.getByRole("button", { name: "Update" });
  await expect(dialog.locator("li")).toHaveCount(3);
  await expect(code).toBeFocused();
  await expect(go).toBeDisabled();
  await code.fill("000000");
  await go.click();
  await expect(dialog.getByRole("alert")).toContainText("After 4 more wrong codes you will be signed out");
  await code.fill(codeAt(now(), secret));
  await go.click();
  await expect(dialog).toBeHidden();
  await expect(bar).toContainText("Updating agents to " + NEW);

  // In the order of the list, and nobody else is asked meanwhile.
  const order = await page.locator(".agents li").evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.agent));
  hosts.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const [a, b, c] = hosts;
  await expect.poll(async () => (await a.say(), a.agent.asked), { timeout: 15_000 }).toBe(NEW);
  await expect(row(a)).toContainText("Updating to " + NEW);
  await expect(row(b)).toContainText("waiting");
  expect([await b.say(), b.agent.asked]).toEqual([200, undefined]);
  expect((await update({ agents: ids, version: NEW, code: codeAt(now(), secret) })).status()).toBe(409);
  await a.say({ update: { state: "on", version: NEW, result: "trying" } });
  expect(a.agent.asked).toBeUndefined();
  await a.agent.report({ version: NEW, update: { state: "on" } });

  await expect.poll(async () => (await b.say(), b.agent.asked), { timeout: 15_000 }).toBe(NEW);
  await expect(bar).toContainText("1 of 3 done");
  await b.say({ update: { state: "on", version: NEW, result: "trying" } });
  await b.say({ update: { state: "on", version: NEW, result: "stopped" } });
  await expect(bar).toContainText("The update stopped because it failed on " + b.id, { timeout: 15_000 });
  await a.agent.report({ version: NEW, update: { state: "on" } });
  await expect(row(a)).toContainText("just updated");
  await expect(row(b)).toContainText("The new version did not start, so the previous one was put back");
  await expect(row(b).getByRole("button", { name: "Update the agent on" })).toHaveCount(0);
  await c.say();
  expect(c.agent.asked).toBeUndefined();
  await expect(bar.getByRole("button", { name: "Update the rest" })).toBeVisible();
  expect((await a.view()).agent.lastUpdate).toMatchObject({ fromVersion: OLD, version: NEW, state: "done", askedBy: "admin" });
});

test("five wrong codes end the session, and signing in still works", async ({ page }) => {
  const { id } = (await (await host(page)).view()).agent;
  await turnOn(page.request);
  const guess = () => page.request.post("/api/agents/updates", { data: { agents: [id], version: NEW, code: "000000" } });
  for (const left of [4, 3, 2, 1]) expect(await (await guess()).json()).toEqual({ error: "code_invalid", left });
  // A recovery code is no answer to this question.
  const last = await page.request.post("/api/agents/updates", { data: { agents: [id], version: NEW, code: spare[0] } });
  expect([last.status(), (await last.json()).error]).toEqual([401, "signed_out"]);
  expect((await page.request.get("/api/agents")).status()).toBe(401);
  expect((await signIn(page.request, { code: codeAt(now(), secret) })).status()).toBe(200);
});

test("a node that is archived halfway does not hold up the next update", async ({ page }) => {
  const node = await host(page), other = await host(page), agents = [(await node.view()).agent.id, (await other.view()).agent.id];
  await turnOn(page.request);
  expect((await page.request.post("/api/agents/updates", { data: { agents, version: NEW, code: codeAt(now(), secret) } })).status()).toBe(202);
  await expect.poll(async () => (await node.say(), node.agent.asked), { timeout: 15_000 }).toBe(NEW);
  expect((await node.remove()).ok()).toBe(true);
  await expect.poll(async () => (await (await page.request.get("/api/agents/updates")).json()).running, { timeout: 15_000 }).toBe(false);
  expect([await other.say(), other.agent.asked]).toEqual([200, undefined]);
});

test("a host that cannot be updated from here shows its command", async ({ page }) => {
  const old = await host(page, {}, "0.3.0"), closed = await host(page, { update: { state: "off" } }), plain = await host(page, { update: { state: "http" } });
  const windows = await host(page, { host: { name: "WIN-01", os: "Windows Server 2022 Standard 21H2" } }, "0.3.0");
  await page.goto("/settings/agents");
  const dialog = page.getByRole("dialog", { name: "Update command" }), command = dialog.locator("pre");
  await expect(page.getByTestId("agents-bar")).toContainText("have to be updated on the server itself");
  for (const [host, reason, script] of [
    [old, "Its connection and settings stay", /^curl -fsSL \S+\/agent-v[\d.]+\/install\.sh \| sudo sh -s -- --processes --updates$/],
    [closed, "does not allow updates", /install\.sh \| sudo sh$/], [plain, "connected over http", /install\.sh \| sudo sh$/],
    [windows, "open PowerShell as administrator", /^& \(\[scriptblock\]::Create\(\(irm \S+install\.ps1\)\)\) -Updates$/],
  ] as const) {
    await page.getByRole("button", { name: "Show the update command for " + host.id }).click();
    await expect(dialog).toContainText(reason);
    await expect(command).toHaveText(script);
    if (host === closed) {
      await dialog.getByRole("checkbox", { name: /Allow updates from Dorack/ }).check();
      await expect(command).toHaveText(/ sh -s -- --updates$/);
    }
    if (host === plain) await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test("a node says what its agent may do, and a new command asks for it", async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  const node = await host(page, { update: { state: "on" }, processes: { state: "hidden" }, docker: { state: "off" } }, OLD, 30_000);
  await turnOn(page.request);
  const open = async (id: string) => {
    await page.goto("/?node=" + id);
    if (isMobile) await page.locator(".sheet-expand").tap();
    await page.locator("[data-tab=monitor]").click();
    await page.locator('[data-check="infra"]').click();
  };
  const panel = page.locator(".check-settings"), card = panel.locator(".agent-card");
  await open(node.id);
  await expect(card).toContainText(`${OLD} · ${NEW} available`);
  await expect(card).toContainText("This server does not disclose its processes");
  await expect(card).toContainText("sudo dorack-agent docker on");
  await card.getByRole("button", { name: "Update to " + NEW }).click();
  const dialog = page.getByRole("dialog", { name: "Update agents" });
  await expect(dialog.locator("li")).toHaveText([`${node.id}${OLD} → ${NEW}`]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(panel).toBeVisible();

  // What was shut down in the normal way says so. It counts as silent no sooner than others.
  await node.say({ stopping: "host" });
  await expect(card).toContainText("Reporting");
  await expect(card).toContainText("Server said it was shutting down", { timeout: 45_000 });
  await expect(card).toContainText("shut down in the normal way");

  const fresh = await setup(page.request, { probe: { type: "tcp", host: "192.0.2.7", port: 22 } });
  made.push(fresh.id);
  await open(fresh.id);
  await panel.getByRole("combobox", { name: "Check method" }).click();
  await page.getByRole("option", { name: "Agent", exact: true }).click();
  const address = panel.getByLabel("Dorack server URL"), command = panel.locator("pre");
  const processes = panel.getByRole("checkbox", { name: /Collect process information/ }), updates = panel.getByRole("checkbox", { name: /Allow updates from Dorack/ });
  await address.fill("https://dorack.example.com");
  await expect(processes).toBeChecked();
  await expect(updates).toBeChecked();
  await expect(command).toContainText(" --processes --updates");
  // Others could forge a request on the way there.
  await address.fill("http://dorack.example.com");
  await expect(updates).toBeDisabled();
  await expect(command).not.toContainText("--updates");
  await panel.getByRole("group", { name: "Operating system" }).getByRole("button", { name: "Windows" }).click();
  await address.fill("https://dorack.example.com");
  await expect(processes).not.toBeChecked();
  await expect(command).toContainText(/ -Updates$/);
});
