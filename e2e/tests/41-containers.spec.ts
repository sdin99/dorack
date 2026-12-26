import type { Page } from "@playwright/test";
import { Agent, CURRENT, setup } from "./agent.js";
import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});

async function open(page: Page, id: string, isMobile: boolean) {
  await page.goto("/?node=" + encodeURIComponent(id));
  if (isMobile) await page.locator(".sheet-expand").tap();
}
const spec = (page: Page, label: string) =>
  page.locator(".spec").filter({ has: page.locator(".spec-k", { hasText: new RegExp("^" + label + "$") }) });
const running = (name: string, image: string, more = {}) => ({ name, image, state: "running", ...more });

test("containers are listed with their versions, and only a picked one becomes a node", async ({ page, request, isMobile }) => {
  test.setTimeout(60_000);
  const admin = page.request;
  const host = await setup(admin, { software: ["docker", "nginx"], manual: { nginxVersion: "1.20" } });
  const media = "media_" + host.id.slice(6);
  const containers = [
    running(media, "jellyfin/jellyfin:stable", { label: "10.10.3", project: "home", health: "healthy" }),
    running("proxy", "nginx:1.27.3-alpine"),
    { name: "backup", image: "example/backup:1", state: "exited", exitCode: 137 },
    ...["a", "b", "c", "d"].map(name => running("job-" + name, "example/job:stable")),
  ];
  let added = "";
  try {
    const agent = new Agent(request);
    expect(await agent.enroll(await host.code())).toMatchObject({ status: 200 });
    expect(await agent.report({ docker: { state: "off" } })).toBe(200);
    await open(page, host.id, isMobile);
    await expect(spec(page, "uptime")).toContainText("1d 1h");
    await expect(page.locator(".containers")).toHaveCount(0);
    expect(await agent.report({ docker: { state: "on", engine: "28.4.0", total: containers.length, containers } })).toBe(200);
    expect(await agent.report()).toBe(200); // sent only when it changed

    const list = page.locator(".containers"), row = (name: string) => list.locator(`[data-container="${name}"]`);
    await expect(list.locator("li")).toHaveCount(6);
    await list.getByRole("button", { name: "1개 더 보기" }).click();
    await expect(list.locator("li")).toHaveCount(7);
    await expect(row("backup")).toContainText("중지됨 (137) · example/backup · 1");
    await expect(row(media)).toContainText("실행 중 · Jellyfin · 10.10.3 · home");
    await expect(row("proxy")).toContainText("소프트웨어로 등록됨");
    await expect(row("proxy").getByRole("button")).toHaveCount(0);
    expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

    // The engine and the one nginx are known. A typed version stays until told otherwise.
    const software = (id: string) => page.locator(".sw-summary-item").filter({ has: page.locator(`[data-check="${id}"]`) });
    await expect(software("docker")).toContainText("28.4.0");
    await expect(software("docker").getByRole("img", { name: "자동으로 수집한 값" })).toBeVisible();
    await expect(software("nginx")).toContainText("1.20");
    await expect(software("nginx")).toContainText("수집값 1.27.3");
    // The map takes no new node while an edit is being saved.
    const saved = page.waitForResponse(res => res.request().method() === "PATCH");
    await software("nginx").getByRole("button", { name: "버전 자동으로 복원" }).click();
    await saved;
    await expect(software("nginx")).not.toContainText("수집값");
    await expect(software("nginx")).toContainText("1.27.3");
    await expect(software("nginx").getByRole("img", { name: "자동으로 수집한 값" })).toBeVisible();

    await row(media).getByRole("button", { name: media + " 토폴로지에 추가" }).click();
    const placed = row(media).getByRole("button", { name: media + " 노드 열기" });
    await expect(placed).toBeVisible();
    await expect(row("backup").getByRole("button", { name: "backup 토폴로지에 추가" })).toBeEnabled();
    const nodes = await (await admin.get("/api/nodes")).json();
    const node = nodes.find((n: { name: string }) => n.name === media);
    added = node.id;
    expect(node).toMatchObject({ id: media.replace("_", "-"), type: "container", parentId: host.id,
      meta: { software: ["jellyfin"], probe: { type: "system", transport: "container", hostUid: host.uid, container: media } } });

    // It follows a container by name, and the name can be changed.
    await placed.click();
    if (isMobile) await page.locator(".sheet-expand").tap();
    await expect(page.locator(".node-monitor-summary")).toContainText("컨테이너 상태");
    await page.locator("[data-tab=monitor]").click();
    await page.locator('[data-check="infra"]').click();
    const panel = page.locator(".check-settings");
    await expect(panel.getByRole("combobox", { name: "검사 방식" })).toContainText("컨테이너 상태");
    await expect(panel.getByRole("button", { name: "연결 테스트" })).toHaveCount(0);
    await panel.getByRole("combobox", { name: "컨테이너", exact: true }).click();
    await page.getByRole("option", { name: "proxy", exact: true }).click();
    await panel.getByRole("button", { name: "모니터링 저장" }).click();
    const reset = panel.getByRole("button", { name: "기록 삭제 후 저장" });
    await reset.click();
    await expect(panel).toBeHidden();
    expect((await (await admin.get("/api/nodes/" + added)).json()).meta.probe.container).toBe("proxy");

    expect(await agent.report({ version: CURRENT })).toBe(200);
    await page.goto("/settings/agents");
    await expect(page.locator(`[data-agent="${host.id}"]`)).toContainText("Docker 수집 중");
  } finally {
    if (added) await admin.delete("/api/nodes/" + added);
    await host.remove();
  }
});

test("a stopped container raises an alert after a while, one being replaced does not", async ({ page, request, isMobile }) => {
  test.skip(isMobile, "server rules only");
  const admin = page.request;
  const { collector } = await (await admin.get("/api/inventory")).json();
  test.skip(!collector.enabled, "needs the background checks");
  test.setTimeout(150_000);
  const host = await setup(admin), agent = new Agent(request);
  const child = await setup(admin, { software: ["redis"], probe: { type: "system", transport: "container", hostUid: host.uid, container: "cache" } });
  const state = async () => {
    const { currentHealth, meta } = await child.node();
    return `${currentHealth.status} ${meta.observed?.health?.message ?? ""}`;
  };
  let containers = [running("cache", "redis:7.4.1")], talking = true;
  try {
    expect(await agent.enroll(await host.code())).toMatchObject({ status: 200 });
    const talk = (async () => {
      while (talking) {
        expect(await agent.report({ docker: { state: "on", containers } })).toBe(200);
        await new Promise(r => setTimeout(r, 2000));
      }
    })();
    await expect.poll(state, { timeout: 15_000 }).toBe("ok container running");
    expect((await child.node()).meta.observed).toMatchObject({ image: "redis:7.4.1", versions: { redis: "7.4.1" } });
    containers = [];
    await page.waitForTimeout(15_000);
    expect(await state()).toBe("ok container running");
    containers = [running("cache", "redis:7.4.2")];
    await page.waitForTimeout(8_000);
    containers = [{ ...running("cache", "redis:7.4.2"), state: "exited" }];
    const stopped = Date.now();
    await expect.poll(state, { timeout: 45_000 }).toBe("err container stopped");
    expect(Date.now() - stopped).toBeGreaterThan(28_000);
    // Maintenance ends the count, so a pause does not end in an alert at once.
    const pause = (maintenance: true | null) => admin.patch("/api/nodes/" + child.id, { data: { meta: { maintenance } } });
    await pause(true);
    await page.waitForTimeout(7000); // longer than one round of judging
    await pause(null);
    await page.waitForTimeout(8000);
    expect((await child.node()).currentHealth.checks.infra.reason).toBe("pending");
    containers = [running("cache", "redis:7.4.2")];
    await expect.poll(state, { timeout: 15_000 }).toBe("ok container running");
    talking = false;
    await talk;
  } finally {
    talking = false;
    await child.remove();
    await host.remove();
  }
});
