import type { Page } from "@playwright/test";
import { Agent, setup } from "./agent.js";
import { expect, login, test } from "./fixtures.js";
import { misfits, openLonger } from "./longer.js";

// The connection is made up. What the server lets an AI do is tried by scripts/test-ai-nodes.mjs.
type Change = Record<string, unknown> & { id: string; kind: string; name: string };
const link = { id: "test-link", mine: true, maker: "admin", books: true, app: "Claude", uids: ["a"], nodesOn: false, nodeProposals: 0, expires: new Date(Date.now() + 60_000).toISOString() };
let count = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++count).padStart(12, "0")}`;
const change = (kind: string, name: string, more: object = {}): Change => ({ id: uuid(), connection: link.id, app: "Claude", request: "one", position: count, kind, state: "pending", byPerson: false, uid: null, name, change: {}, before: null, at: new Date(Date.now() - 180_000).toISOString(), ...more });
const rename = (from: { uid: string; id: string }, to: string) => change("edit", from.id, { uid: from.uid, change: { name: to }, before: { name: from.id } });
const removal = (of: { uid: string; id: string }, more: object = {}) => change("delete", of.id, { uid: of.uid, ...more });

/** What the AI asked for, and what was decided about it. */
async function requests(page: Page, open: Change[], news: object[] = []) {
  const sent: Record<string, unknown>[] = [], state = { open, news, sent, fails: 0, after: [] as Change[] };
  await page.route("**/api/ai/changes", route => route.fulfill({ json: { open: state.open, news: state.news } }));
  await page.route("**/api/ai/decide", route => {
    if (state.fails-- > 0) return route.fulfill({ status: 409, json: { error: "review_required" } });
    const body = route.request().postDataJSON() as { apply?: { id: string }[]; reject?: string[] }, done = [...(body.apply ?? []).map(one => one.id), ...(body.reject ?? [])];
    sent.push(body);
    state.open = [...state.open.filter(one => !done.includes(one.id)), ...state.after.splice(0)];
    return route.fulfill({ json: { ok: true } });
  });
  return state;
}
const bell = async (page: Page) => { await page.locator("#alert-bell").click(); return page.getByRole("dialog", { name: "alerts" }); };

test.describe("what an AI asks for", () => {
  const made: Awaited<ReturnType<typeof setup>>[] = [], links: string[] = [];
  const node = async (page: Page, meta = {}) => { const one = await setup(page.request, meta); made.push(one); return one; };
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
    await login(page);
  });
  // A linked node is not archived just like that, and one that stays is in the way of the tests on the other viewport.
  test.afterEach(async ({ page }) => {
    for (const id of links.splice(0)) await page.request.delete("/api/edges/" + id);
    for (const one of made.splice(0)) expect((await one.remove()).ok(), "could not remove " + one.id).toBe(true);
  });

  test("proposed nodes are corrected and chosen, and their agents come next", async ({ page }) => {
    const place = await node(page), there = await node(page, { manual: { ip: "192.0.2.71" } }), server = await node(page);
    const web = change("create", "web-x", { change: { name: "web-x", type: "vm", ip: "192.0.2.72", tags: ["env:prod"], parent: place.uid } }), rack = change("create", "rack-x", { position: 90, change: { name: "rack-x", type: "host", ip: "192.0.2.71", tags: [], place: "room-9" } }),
      cache = change("create", "cache-x", { change: { name: "cache-x", type: "container", tags: [], parentAt: 90 } }), share = change("create", "share-x", { change: { name: "share-x", type: "share", tags: [], place: there.id.toUpperCase() } });
    const state = await requests(page, [web, rack, cache, share]);
    state.after = [change("install", server.id, { uid: server.uid, byPerson: true })];
    await page.goto("/");
    // One for what is asked at once, however many nodes that are.
    await expect(page.locator("#alert-bell")).toContainText("1");
    const list = await bell(page);
    await expect(list).toContainText("AI requests");
    await list.getByTestId("ai-request").click();

    const panel = page.getByTestId("ai-create"), row = (name: string) => panel.locator(`[data-name="${name}"]`), dialog = page.getByRole("dialog", { name: "Proposed nodes" });
    await expect(panel).toContainText("Claude proposed 4 nodes 3 minutes ago");
    await expect(row("web-x").getByRole("checkbox")).toBeChecked();
    // One that is there already is left out, and what was to go in it is at the top until it is chosen.
    await expect(row("rack-x").getByRole("checkbox")).not.toBeChecked();
    await expect(row("rack-x")).toContainText("A node with this IP address already exists: " + there.id);
    await expect(row("rack-x")).toContainText("no single node named “room-9”");
    await expect(row("cache-x")).toContainText("Top level");
    await expect(row("share-x")).toContainText(there.id);
    await row("rack-x").getByRole("button", { name: "Edit" }).click();
    const ip = row("rack-x").getByLabel("IP address");
    await ip.fill("192.0.2.300");
    await row("rack-x").getByRole("checkbox").check();
    await expect(page.getByTestId("ai-apply")).toBeDisabled();
    await ip.fill("192.0.2.73");
    await expect(row("rack-x")).not.toContainText("already exists");
    await expect(row("cache-x")).toContainText("rack-x");
    await row("rack-x").getByRole("button", { name: "Top level" }).click();
    await page.getByRole("dialog").getByRole("button", { name: place.id }).click();
    await expect(row("rack-x")).toContainText(place.id);
    await expect(row("rack-x")).not.toContainText("room-9");
    await row("web-x").getByRole("checkbox").uncheck();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();

    // Somebody else was faster, once.
    state.fails = 1;
    await page.getByRole("button", { name: "Add 3 nodes and connect agents" }).click();
    await expect(panel.getByRole("alert")).toContainText("decided elsewhere");
    await page.getByTestId("ai-apply").click();
    const install = page.getByTestId("ai-install");
    await expect(install).toContainText("3 nodes added.");
    expect(state.sent).toEqual([{ agents: true, reject: [web.id], apply: [
      { id: rack.id, set: { name: "rack-x", type: "host", ip: "192.0.2.73", parent: place.uid } },
      { id: cache.id, set: { name: "cache-x", type: "container", ip: "" } }, { id: share.id, set: { name: "share-x", type: "share", ip: "", parent: there.uid } }] }]);

    // The command is a real one, and so is the agent that uses it.
    await expect(install.locator("pre")).toContainText("--code ");
    await expect(install).toContainText(/Waiting to connect · 14m \d+s left/);
    const code = (await install.locator("pre").textContent())!.match(/--code ([A-Z0-9-]+)/)![1];
    expect((await new Agent(page.request).enroll(code)).status).toBe(200);
    await expect(install.locator("[data-state=connected]")).toContainText("Connected · Debian GNU/Linux 12", { timeout: 15_000 });
    await expect(install).toContainText("All agents are connected.");
  });

  test("proposed changes show what is lost, and one that is out of date cannot be applied", async ({ page }) => {
    const pve = await node(page, { manual: { ip: "192.0.2.81" }, probe: { type: "proxmox" } }), web = await node(page), old = await node(page, { probe: { type: "tcp" } }), late = await node(page);
    const linked = await page.request.post("/api/edges", { data: { sourceId: web.id, targetId: old.id, type: "depends" } });
    expect(linked.ok()).toBe(true);
    links.push((await linked.json()).id);
    const ip = change("edit", pve.id, { uid: pve.uid, change: { ip: "192.0.2.82" }, before: { ip: "192.0.2.81" } }), tags = change("edit", web.id, { uid: web.uid, change: { tags: ["env:prod"], parent: pve.uid }, before: { tags: [], parent: null } }),
      remove = removal(old, { ends: 2 }), stale = change("edit", late.id, { uid: late.uid, change: { name: "newer" }, before: { name: "older" } });
    const state = await requests(page, [ip, tags, remove, stale]);
    await page.goto("/");
    const list = await bell(page);
    await expect(list.getByTestId("ai-request")).toContainText("4 proposed changes");
    await list.getByTestId("ai-request").click();
    const panel = page.getByTestId("ai-change"), row = (name: string) => panel.locator(`[data-name="${name}"]`);
    await expect(row(pve.id)).toContainText("192.0.2.81→192.0.2.82");
    await expect(row(pve.id)).toContainText("its access token is sent to the new address");
    await expect(row(web.id)).toContainText("None→env:prod");
    await expect(row(web.id)).toContainText("Top level→" + pve.id);
    await expect(row(old.id).getByRole("checkbox")).not.toBeChecked();
    for (const text of ["Moves to the archive", "Its check stops.", "1 connection is removed.", "2 AI connections or API keys that share this node are suspended."]) await expect(row(old.id)).toContainText(text);
    await expect(row(late.id).getByRole("checkbox")).toBeDisabled();
    await expect(row(late.id)).toContainText("changed after this was proposed");
    await row(old.id).getByRole("checkbox").check();
    await row(pve.id).getByRole("checkbox").uncheck();
    await page.getByRole("button", { name: "Apply 2 changes" }).click();
    await expect(panel).toHaveCount(0);
    expect(state.sent).toEqual([{ apply: [{ id: tags.id }, { id: remove.id }], reject: [ip.id, stale.id] }]);
    await expect((await bell(page)).getByTestId("ai-request")).toHaveCount(0);
  });

  test("everything is rejected with a second click, and an agent can be left out", async ({ page }) => {
    const one = await node(page), two = await node(page), done = change("install", one.id, { uid: one.uid, state: "waiting" }), wanted = change("install", two.id, { uid: two.uid, change: { os: "windows" } });
    const state = await requests(page, [rename(one, "other"), done, wanted]);
    await page.goto("/");
    let list = await bell(page);
    // What an AI installs itself asks for nobody.
    await expect(list.getByTestId("ai-request")).toHaveCount(2);
    await list.getByTestId("ai-request").filter({ hasText: "1 proposed change" }).click();
    await page.getByTestId("ai-reject").click();
    expect(state.sent).toEqual([]);
    await page.getByRole("button", { name: "Confirm: reject all" }).click();
    await expect(page.getByTestId("ai-change")).toHaveCount(0);
    expect(state.sent).toEqual([{ reject: [expect.any(String)] }]);
    list = await bell(page);
    await list.getByTestId("ai-request").filter({ hasText: "1 agent to install" }).click();
    const install = page.getByTestId("ai-install");
    await expect(install.getByRole("button", { name: "Windows" })).toHaveAttribute("aria-pressed", "true");
    await expect(install.locator("pre")).toContainText("install.ps1");
    await install.getByText("Install options").click();
    await install.getByLabel("Dorack server URL").fill("nonsense");
    await expect(install.getByRole("alert")).toBeVisible();
    await expect(install.locator("pre")).toHaveCount(0);
    await install.getByRole("button", { name: "Do not install" }).click();
    await expect(install).toHaveCount(0);
    expect(state.sent[1]).toEqual({ reject: [wanted.id] });
  });

  test("what it did by itself is news once, and leads to its history", async ({ page }) => {
    const state = await requests(page, [], [{ id: "n1", connection: link.id, app: "Claude", kind: "create", at: new Date().toISOString(), names: ["a-1", "a-2", "a-3", "a-4"] }]);
    await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: "https://mcp.example.com/mcp", rows: [{ ...link, nodesOn: true }] } }));
    await page.route("**/api/ai/nodes", route => route.fulfill({ json: { revision: "one", policy: null, active: true, nodes: [], added: [], history: [], names: {} } }));
    await page.goto("/");
    await expect(page.getByTestId("news")).toBeVisible();
    const list = await bell(page);
    await expect(list.getByTestId("ai-news")).toContainText("4 nodes added");
    await expect(list.getByTestId("ai-news")).toContainText("Claude · a-1, a-2, a-3 +1");
    await page.reload();
    await expect(page.locator("#alert-bell")).toBeVisible();
    await expect(page.getByTestId("news")).toHaveCount(0);
    expect(state.sent).toEqual([]);
    await (await bell(page)).getByTestId("ai-news").click();
    await expect(page.getByTestId("nodes-panel")).toContainText("Claude node permissions");
  });
});

const nodes = Array.from({ length: 14 }, (_, i) => ({ uid: "s" + i, name: "server-" + String(i).padStart(2, "0") }));
const history = [
  { id: "g1", kind: "delete", state: "applied", direct: false, at: new Date().toISOString(), undo: true, items: [{ name: "test-vm", uid: "x", change: {}, before: { links: 1 } }] },
  { id: "g2", kind: "edit", state: "applied", direct: true, at: new Date().toISOString(), undo: true, items: [{ name: "db-01", uid: "s1", change: { tags: ["env:prod"], parent: "gone" }, before: { tags: ["env:stage"], parent: null } }] },
  { id: "g3", kind: "create", state: "rejected", direct: false, at: new Date().toISOString(), undo: false, items: [{ name: "a", uid: null, change: {}, before: null }, { name: "b", uid: null, change: {}, before: null }] },
  { id: "g4", kind: "install", state: "waiting", direct: true, at: new Date().toISOString(), undo: false, items: [{ name: "cache-01", uid: "s2", change: {}, before: null }] },
];

test("choose what an AI connection may change of the nodes, with the password, and undo what it did", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "en"));
  await login(page);
  let policy: object | null = null, sent: Record<string, any> = {}, tries = 0, past = history;
  const undone: string[] = [];
  await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: "https://mcp.example.com/mcp", rows: [{ ...link, nodesOn: !!policy, nodeProposals: 2 }] } }));
  await page.route("**/api/ai/nodes*", route => {
    const path = new URL(route.request().url()).pathname, body = route.request().postDataJSON();
    if (path.endsWith("-apply")) {
      if (!tries++) return route.fulfill({ status: 403, json: { error: "reauth" } });
      policy = (sent = body).policy;
    }
    if (path.endsWith("-off")) policy = null;
    if (path.endsWith("-undo")) {
      if (body.change === "g2") return route.fulfill({ status: 409, json: { error: "review_required" } });
      undone.push(body.change);
      past = past.map(one => one.id === body.change ? { ...one, state: "reverted", undo: false } : one);
    }
    return route.fulfill({ json: { revision: "one", policy, active: true, nodes, added: [], history: past, names: { gone: "pve-09" } } });
  });
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-manage-open").click();
  await page.getByTestId("ai-link-nodes").click();
  const get = (id: string) => page.getByTestId("nodes-" + id), panel = get("panel");
  for (const kind of ["create", "edit", "delete", "install"]) await expect(get(kind + "-off")).toHaveAttribute("aria-pressed", "true");
  await expect(get("ip")).not.toBeChecked();
  await expect(get("ask")).toBeDisabled();
  await expect(get("off")).toHaveCount(0);
  await expect(get("options")).toHaveCount(0);
  // Without a node there is nothing to edit, but there may be some to add.
  await get("edit-direct").click();
  await expect(get("ask")).toBeDisabled();
  await get("create-propose").click();
  await expect(get("ask")).toBeEnabled();
  await get("targets").locator("summary").click();
  await panel.getByRole("searchbox").fill("server-1");
  await get("add").click();
  await expect(get("targets")).toContainText("4 / 14");
  await get("install-direct").click();
  const address = panel.getByLabel("Dorack server URL");
  // It opens by itself when the command would have no address, and stays open while one is typed.
  if (!await address.isVisible()) await get("options").locator("summary").click();
  await address.fill("nonsense");
  await expect(get("ask")).toBeDisabled();
  await address.fill("http://dorack.example.com");
  await expect(panel.getByRole("checkbox", { name: "Allow updates from Dorack" })).toBeDisabled();
  await address.fill("https://dorack.example.com");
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
  expect(sent).toMatchObject({ id: link.id, revision: "one", policy: { create: "propose", edit: "direct", delete: "off", install: "direct", ip: false, uids: ["s10", "s11", "s12", "s13"],
    install_options: { url: "https://dorack.example.com", docker: false, processes: true, updates: true } } });

  const log = get("history"), row = (kind: string) => log.locator(`[data-kind="${kind}"]`);
  await expect(row("delete")).toContainText("test-vm · 1 connection removed");
  await expect(row("edit")).toContainText("db-01 · Place · Tags");
  await expect(row("edit")).toContainText("Top level → pve-09 · env:stage → env:prod");
  await expect(row("create").getByRole("button")).toHaveCount(0);
  await expect(row("install")).toContainText("Waiting to connect");
  await row("edit").getByRole("button").click();
  await row("edit").getByRole("button").click();
  await expect(panel.getByRole("alert")).toContainText("can no longer be undone");
  await row("delete").getByRole("button").click();
  expect(undone).toEqual([]);
  await row("delete").getByRole("button").click();
  await expect(row("delete")).toContainText("Undone");
  expect(undone).toEqual(["g1"]);

  await get("off").click();
  await expect(panel.getByRole("status")).toContainText("no longer work");
  await expect(get("create-off")).toHaveAttribute("aria-pressed", "true");
});

test("the node permissions and the windows have room for longer words", async ({ page }) => {
  const at = new Date().toISOString();
  await page.route("**/api/ai", route => route.fulfill({ json: { endpoint: "https://mcp.example.com/mcp", rows: [{ ...link, nodesOn: true, nodeProposals: 3 }] } }));
  await page.route("**/api/ai/nodes*", route => route.fulfill({ json: { revision: "one", policy: { create: "direct", edit: "direct", delete: "direct", install: "direct", ip: true, uids: ["s1", "s2"], install_options: { url: "https://dorack.example.com", docker: false, processes: true, updates: true } }, active: true, nodes, added: [], history, names: {} } }));
  await requests(page, [change("create", "web-x", { at, change: { name: "web-x", type: "k8s_namespace", tags: ["env:prod"], place: "room-9" } }), change("create", "rack-x", { at, change: { name: "rack-x", type: "host", ip: "192.0.2.71", tags: [] } }), removal({ uid: uuid(), id: "gone-x" }, { at })]);
  await openLonger(page);
  await bell(page).catch(() => undefined);
  for (const [i, name] of ["ai-create", "ai-change"].entries()) {
    if (i) await page.locator("#alert-bell").click();
    await page.getByTestId("ai-request").filter({ hasText: i ? "deletion" : "nodes" }).click();
    await expect(page.getByTestId(name)).toBeVisible();
    if (!i) await page.getByTestId(name).locator(".aic-link").first().click();
    expect(await misfits(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(name)).toHaveCount(0);
  }
  await page.goto("/settings/mcp");
  await page.getByTestId("ai-manage-open").click();
  await page.getByTestId("ai-link-nodes").click();
  await page.getByTestId("nodes-options").locator("summary").click();
  await page.getByTestId("nodes-targets").locator("summary").click();
  expect(await misfits(page)).toEqual([]);
});
