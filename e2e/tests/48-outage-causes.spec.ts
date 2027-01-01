import { test, expect, login } from "./fixtures.js";

// A host with two machines. Nextcloud runs elsewhere and uses their database.
const places: [string, string, string | null, string[]?][] = [
  ["pve", "host", null], ["media", "vm", "pve"], ["jellyfin", "container", "media"], ["db", "vm", "pve", ["postgresql"]],
  ["web", "host", null], ["nextcloud", "container", "web"]];

// Later tests start from an empty map, and a node in use cannot be deleted.
const made: string[] = [];
test.afterEach(async ({ page }) => {
  // Finish pending inventory reads before removing the nodes they describe.
  await page.unrouteAll({ behavior: "wait" });
  for (const path of made.splice(0).reverse()) expect((await page.request.delete("/api" + path)).ok(), "could not delete " + path).toBe(true);
});

test("one row for the cause, and what a node takes down with it", async ({ page }, info) => {
  // Deleting archives a node and reserves its ID for that run.
  const own = (name: string) => `cause-${info.project.name}-${info.repeatEachIndex}-${name}`, phone = info.project.name !== "desktop";
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  const uids: Record<string, string> = {};
  const post = async (path: string, data: object) => {
    const response = await page.request.post("/api" + path, { data });
    expect(response.ok(), path + " " + response.status()).toBe(true);
    return response.json();
  };
  for (const [name, type, parent, software] of places) {
    uids[name] = (await post("/nodes", { id: own(name), name: own(name), type, parentId: parent && own(parent), meta: software ? { software } : {} })).uid;
    made.push("/nodes/" + own(name));
  }
  const edge = await post("/edges", { sourceId: own("nextcloud"), targetId: own("db"), type: "depends" });
  made.push("/edges/" + edge.id);

  // What the checks say is added to what the api returns.
  let failing = ["pve", "media", "jellyfin", "db", "db#postgresql", "nextcloud"];
  await page.route("**/api/inventory", async route => {
    const response = await route.fetch(), body = await response.json(), lastCheckedAt = new Date().toISOString();
    body.nodes = body.nodes.filter((node: { id: string }) => places.some(([name]) => own(name) === node.id));
    for (const node of body.nodes) {
      const name = places.find(([one]) => own(one) === node.id)![0];
      const checks: Record<string, object> = {};
      for (const key of name === "db" ? ["infra", "postgresql"] : ["infra"]) {
        const status = failing.includes(name + (key === "infra" ? "" : "#" + key)) ? "err" : "ok";
        checks[key] = { status, reason: "result", periodMs: 30000, validForMs: 60000 };
        const health = { status, lastCheckedAt, message: status === "ok" ? "connected" : name === "pve" ? "agent signal lost" : "connect ETIMEDOUT" };
        // The connection says which program is used, as its editor does.
        if (name === "db") node.meta.softwareSettings = { postgresql: { edgeIds: [edge.id] } };
        node.meta.observed = key === "infra" ? { ...node.meta.observed, health } : { ...node.meta.observed, software: { [key]: { health } } };
      }
      node.monitored = true;
      node.currentHealth = { ...checks.infra, primary: "infra", checks, extraFailures: failing.includes(name + "#postgresql") ? ["postgresql"] : [] };
    }
    await route.fulfill({ response, json: body });
  });
  await page.route("**/api/alerts?view=bell", route => route.fulfill({ json: failing.map((key, i) => {
    const [name, checkKey = "infra"] = key.split("#");
    // The host is noticed last, because its agent has to stay silent first.
    return { id: key, incidentId: key, nodeId: own(name), nodeUid: uids[name], checkKey, eventKind: "opened", severity: "err",
      title: "Check failed", detail: null, closedAt: null, createdAt: new Date(Date.now() - 300_000 - i * 1000).toISOString() };
  }) }));

  await page.goto("/");
  const badge = page.locator(".alert-badge"), rows = page.locator('[data-alert-group="open"] .alert-item');
  await expect(badge).toHaveText("1");
  await page.locator("#alert-bell").click();
  await expect(rows).toHaveCount(1);
  await expect(rows.locator(".alert-title")).toHaveText(own("pve") + " 장애");
  await expect(rows.locator(".alert-detail")).toHaveText("연결 끊김");
  const more = rows.getByRole("button", { name: "함께 실패한 검사 5개" });
  await expect(rows.locator("li")).toHaveCount(0);
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(rows.locator("li")).toHaveCount(5);
  await expect(rows.locator("li").filter({ hasText: "PostgreSQL" })).toHaveText(own("db") + " · PostgreSQL");
  await rows.locator("li").filter({ hasText: own("nextcloud") }).getByRole("button").click();
  await expect(page.locator(".fs-overlay--alerts")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp("node=" + own("nextcloud")));

  // Only the database has stopped. Its machine answers, and so does the host.
  failing = ["db#postgresql", "nextcloud", "jellyfin"];
  await page.goto("/");
  await expect(badge).toHaveText("2");
  await page.locator("#alert-bell").click();
  await expect(rows.locator(".alert-title")).toHaveText([own("db") + " · PostgreSQL 장애", own("jellyfin") + " 장애"]);
  await rows.getByRole("button", { name: "함께 실패한 검사 1개" }).click();
  await expect(rows.locator("li")).toHaveText([own("nextcloud")]);
  await page.keyboard.press("Escape");

  // Nothing has to fail to see what depends on a node.
  failing = [];
  await page.goto("/?node=" + own("pve"));
  if (phone) await page.locator(".sheet-expand").click();
  const impact = page.locator(".nd-impact");
  await expect(impact.locator(".nd-section-c")).toHaveText("4");
  await expect(impact.locator(".nd-child-name")).toHaveText(["db", "nextcloud", "media", "jellyfin"].map(own));
  await expect(impact.locator(".nd-impact-why")).toHaveText(["하위 노드", own("db") + "에 의존", "하위 노드", own("media") + "의 하위 노드"]);
  await impact.getByRole("button", { name: own("nextcloud") }).click();
  await expect(page).toHaveURL(new RegExp("node=" + own("nextcloud")));
  await expect(page.locator(".sheet-tabs")).toBeVisible();
  await expect(impact).toHaveCount(0);
});

test("an outage that is over is one row for its failures and one for its recovery", async ({ page }, info) => {
  const own = (name: string) => `past-${info.project.name}-${name}`, uid = (name: string) => "uid-" + name, at = Date.now() - 3_600_000;
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  const ok = { status: "ok", reason: "result", periodMs: 30000, validForMs: 60000 };
  await page.route("**/api/inventory", route => route.fulfill({ json: { edges: [], nodes: ["pve", "media", "db", "host", "one", "two"].map(name => ({ id: own(name), uid: uid(name), name: own(name), type: "host",
    parentId: null, tags: [], status: "ok", monitored: true, meta: { probe: { type: "tcp", port: 22 }, observed: {} }, currentHealth: { status: "ok", reason: "result", primary: "infra", extraFailures: [], checks: { infra: ok } } })) } }));
  // Seconds after the start of the outage. The check of db fails twice, and one node is gone by now.
  const row = (outageId: string | null, cause: string, name: string, kind: string, after: number, checkKey = "infra") => ({ id: [outageId, name, kind, after].join("/"), incidentId: name + after, outageId,
    cause: outageId && { nodeUid: uid(cause), checkKey: cause === "host" ? "docker" : "infra" }, nodeId: own(name), nodeUid: uid(name), checkKey, eventKind: kind, severity: kind === "opened" ? "err" : "ok", title: "Check", detail: null,
    closedAt: kind === "opened" ? new Date(at + 600_000).toISOString() : null, createdAt: new Date(at + after * 1000).toISOString() });
  await page.route("**/api/alerts?view=bell", route => route.fulfill({ json: [
    row("a", "pve", "media", "recovered", 700), row("a", "pve", "pve", "recovered", 690), row("a", "pve", "db", "recovered", 680), row("a", "pve", "gone", "recovered", 660), row("a", "pve", "db", "recovered", 90),
    row("a", "pve", "db", "opened", 120), row("a", "pve", "pve", "opened", 40), row("a", "pve", "gone", "opened", 30), row("a", "pve", "media", "opened", 20), row("a", "pve", "db", "opened", 10),
    // The cause is not back yet, so the row must not say so.
    row("b", "pve", "media", "recovered", 1500), row("b", "pve", "db", "recovered", 1490),
    row("c", "host", "one", "opened", 2000), row("c", "host", "two", "opened", 2000), row(null, "", "one", "opened", 3000)] }));
  await page.goto("/");
  await page.locator("#alert-bell").click();
  const rows = page.locator('[data-alert-group="history"] .alert-item');
  await expect(rows.locator(".alert-title")).toHaveText([own("one") + " 장애", own("host") + " · Docker 장애", own("media") + " 복구", own("pve") + " 복구", own("pve") + " 장애"]);
  await expect(rows.locator(".alert-others > button")).toHaveText(["함께 실패한 검사 2개", "함께 복구된 검사 1개", "함께 복구된 검사 3개", "함께 실패한 검사 3개"]);
  await rows.last().getByRole("button", { name: "함께 실패한 검사 3개" }).click();
  await expect(rows.last().locator("li")).toHaveText([own("db"), own("media"), own("gone")]);
  await expect(rows.last().locator("li button").last()).toBeDisabled();
  await expect(rows.last().locator("time")).toHaveAttribute("datetime", new Date(at + 40_000).toISOString());
  await rows.last().locator("li button").first().click();
  await expect(page).toHaveURL(new RegExp("node=" + own("db")));
});

test("containers whose Docker has stopped are one row", async ({ page }, info) => {
  const own = (name: string) => `docker-${info.project.name}-${name}`;
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
  const names = ["host", "one", "two"], uid = (name: string) => "uid-" + name, at = new Date().toISOString();
  // The host still answers, so only its containers have failed.
  await page.route("**/api/inventory", route => route.fulfill({ json: { edges: [], nodes: names.map(name => {
    const host = name === "host", status = host ? "ok" : "err";
    return { id: own(name), uid: uid(name), name: own(name), type: host ? "host" : "container", parentId: host ? null : own("host"),
      tags: [], status, monitored: true,
      meta: { probe: host ? { type: "tcp", port: 22 } : { type: "system", transport: "container", hostUid: uid("host"), container: name },
        observed: { health: { status, lastCheckedAt: at, message: host ? "connected" : "Docker does not answer" } } },
      currentHealth: { status, reason: "result", primary: "infra", extraFailures: [],
        checks: { infra: { status, reason: "result", periodMs: 60000, validForMs: 120000 } } } };
  }) } }));
  await page.route("**/api/alerts?view=bell", route => route.fulfill({ json: names.slice(1).map(name => ({ id: name, incidentId: name,
    nodeId: own(name), nodeUid: uid(name), checkKey: "infra", eventKind: "opened", severity: "err", title: "Check failed", detail: null, closedAt: null, createdAt: at })) }));
  await page.goto("/");
  await expect(page.locator(".alert-badge")).toHaveText("1");
  await page.locator("#alert-bell").click();
  const row = page.locator('[data-alert-group="open"] .alert-item');
  await expect(row.locator(".alert-title")).toHaveText(own("host") + " · Docker 장애");
  await expect(row.locator(".alert-detail")).toHaveText("Docker 데몬 응답 없음");
  await row.getByRole("button", { name: "함께 실패한 검사 2개" }).click();
  await expect(row.locator("li")).toHaveText([own("one"), own("two")]);
});
