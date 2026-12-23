import type { Page } from "@playwright/test";
import { Agent, setup } from "./agent.js";
import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
  await login(page);
});

const panelOf = (page: Page) => page.locator(".check-settings");
async function openMonitoring(page: Page, id: string, isMobile: boolean) {
  await page.goto("/?node=" + id);
  if (isMobile) await page.locator(".sheet-expand").tap();
  await page.locator("[data-tab=monitor]").click();
  await page.locator('[data-check="infra"]').click();
}
async function choose(page: Page, name: string, option: string) {
  await panelOf(page).getByRole("combobox", { name }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("choosing the agent gives a command, and the host that runs it takes over the open window", async ({ page, request, isMobile }) => {
  const target = await setup(page.request, { probe: { type: "tcp", host: "192.0.2.7", port: 22 }, manual: { os: "typed by hand" } });
  const panel = panelOf(page), command = panel.locator("pre"), save = panel.getByRole("button", { name: "모니터링 저장" });
  try {
    await openMonitoring(page, target.id, isMobile);
    await choose(page, "검사 방식", "에이전트");
    await expect(command).toContainText("--code ");
    await expect(panel).toContainText("지금 쓰는 TCP 검사를 대신하고");
    await expect(panel).toContainText(/1[45]분 \d\d초 남음/);
    // Only the address that was typed goes into a command that runs as root.
    const address = panel.getByLabel("서버에서 접속할 도락 주소");
    for (const wrong of ["dorack.example.com", "https://a;b", "https://x$(id)", "https://dorack.example.com/path", "ftp://dorack.example.com"]) {
      await address.fill(wrong);
      await expect(command, wrong).toHaveCount(0);
    }
    // A label keeps its distance from the field below it, alone or beside another.
    expect(await panel.getByRole("combobox", { name: "검사 방식" }).evaluate(el => {
      const label = document.createRange();
      label.selectNodeContents(el.parentElement!.firstChild!);
      return el.getBoundingClientRect().top - label.getBoundingClientRect().bottom;
    })).toBeGreaterThanOrEqual(5);
    await address.fill("http://localhost:3001");
    await expect(panel).toContainText("지금 쓰는 컴퓨터에서만");
    await address.fill("http://dorack.example.com");
    await expect(panel).toContainText("HTTPS가 아니라서");
    await address.fill(" https://dorack.example.com/ ");
    await expect(command).toHaveText(/^curl -fsSL https:\S+\/install\.sh \| sudo sh -s -- --url 'https:\/\/dorack\.example\.com' --code [0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(await panel.locator(".check-settings-body").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    // Docker needs more rights on the host, so it is asked for.
    const docker = panel.getByRole("checkbox", { name: /Docker 컨테이너 목록도/ });
    await docker.check();
    await expect(command).toContainText(/ --docker$/);
    await docker.uncheck();
    await expect(command).not.toContainText("--docker");
    const first = (await command.textContent())!.split("--code ")[1];

    // Closing loses nothing, so it does not ask. The command is not shown twice.
    await expect(save).toHaveCount(0);
    await panel.locator("footer").getByRole("button", { name: "닫기" }).click();
    await expect(panel).toBeHidden();
    expect((await target.node()).meta.probe.type).toBe("tcp");
    await page.locator('[data-check="infra"]').click();
    await choose(page, "검사 방식", "에이전트");
    await expect(panel).toContainText("전에 만든 설치 명령으로 연결할 수 있습니다");
    await expect(command).toHaveCount(0);
    await panel.getByRole("button", { name: "새 명령" }).click();
    await expect(command).toBeVisible();
    await target.code(); // someone else makes one for the same node
    await expect(panel).toContainText("다른 곳에서 새 명령을 만들어");
    await expect(command).toHaveCount(0);
    await panel.getByRole("button", { name: "새 명령" }).click();
    await expect(command).toBeVisible();
    const second = (await command.textContent())!.split("--code ")[1];
    expect(second).not.toBe(first);

    const agent = new Agent(request);
    expect(await agent.enroll(first)).toMatchObject({ status: 410 });
    expect(await agent.enroll(second)).toMatchObject({ status: 200 });
    expect(await agent.report()).toBe(200);
    const card = panel.locator(".agent-card");
    await expect(card).toContainText("신호를 받고 있습니다");
    await expect(card).toContainText("web-01");
    await expect(card).toContainText("Debian GNU/Linux 12");
    await expect(command).toHaveCount(0);
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await expect(save).toBeDisabled();

    await choose(page, "신호가 끊긴 것으로 볼 시간", "3분");
    const port = panel.getByLabel("서버 확인 포트 (선택)");
    await port.click();
    await page.keyboard.type("22");
    await expect(port).toHaveValue("22");
    // Without an address on the node, the port alone cannot be tried.
    await expect(save).toBeDisabled();
    await expect(panel).toContainText("이 노드에 IP가 없으면 호스트도");
    await panel.getByLabel("호스트", { exact: true }).fill("192.0.2.7");
    await expect(panel).not.toContainText("기록이 삭제됩니다");
    await save.click();
    await expect(panel).toBeHidden();
    expect((await target.node()).meta.probe).toEqual(
      { type: "system", transport: "agent", lostAfterMs: 180_000, checkPort: 22, host: "192.0.2.7" });
    await expect(page.locator('[data-check="infra"]')).toContainText("에이전트");

    // What the agent read stands beside what was typed, until someone picks it.
    expect(await agent.report()).toBe(200);
    await page.locator("[data-tab=summary]").click();
    const row = (label: string) => page.locator(".spec").filter({ has: page.locator(".spec-k", { hasText: new RegExp("^" + label + "$") }) });
    await expect(row("uptime")).toContainText("1d 1h 자동");
    await expect(row("OS")).toContainText("typed by hand");
    await expect(row("OS")).toContainText("수집값 Debian GNU/Linux 12");
    await expect(page.locator(".nd-gauge").first()).toContainText("12%");
    await row("OS").getByRole("button", { name: "OS 자동으로 복원" }).click();
    await expect(row("OS")).toContainText("Debian GNU/Linux 12 자동");
    await expect.poll(async () => (await target.node()).meta.manual?.os ?? null).toBeNull();

    // A rebuilt host takes the old one's place, and the settings stay.
    await page.locator("[data-tab=monitor]").click();
    await page.locator('[data-check="infra"]').click();
    await panel.getByRole("button", { name: "다시 연결", exact: true }).click();
    await expect(card).toContainText("신호를 받고 있습니다");
    const rebuilt = new Agent(request);
    expect(await rebuilt.enroll((await command.textContent())!.split("--code ")[1])).toMatchObject({ status: 200 });
    await expect(command).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "다시 연결", exact: true })).toBeVisible();
    expect([await agent.report(), await rebuilt.report()]).toEqual([410, 200]);
    expect((await target.node()).meta.probe.lostAfterMs).toBe(180_000);

    // Disconnecting says what it ends, and how to clean up the host.
    await panel.getByRole("button", { name: "연결 해제" }).click();
    await expect(panel).toContainText("sudo dorack-agent uninstall");
    await panel.locator("footer").getByRole("button", { name: "연결 해제" }).click();
    await expect(panel).toBeHidden();
    await expect(page.locator('[data-check="infra"]')).toContainText("검사 없음");
    expect(await rebuilt.report()).toBe(410);
  } finally {
    await target.remove();
  }
});

test("a command that ran out says so instead of waiting on", async ({ page, isMobile }) => {
  await page.clock.install();
  let out = false;
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
  await page.route("**/api/inventory", r => r.fulfill({ json: { edges: [], collector: { enabled: true, intervalMs: 30000, timeoutMs: 3000 },
    nodes: [{ id: "vm", uid: "vm", name: "vm", type: "vm", tags: [], status: "unknown", monitored: false, parentId: null, meta: {} }] } }));
  await page.route("**/api/agents/node/vm", r => r.fulfill({ json: { agent: null, enrollment: out ? null : { expiresAt } } }));
  await page.route("**/api/agents/node/vm/enrollment", r => {
    out = false;
    return r.fulfill({ status: 201, json: { code: "AAAA-BBBB-CCCC", expiresAt } });
  });
  out = true;
  await openMonitoring(page, "vm", isMobile);
  const panel = panelOf(page);
  // A server without a check starts with the agent, and turning it on is enough.
  await panel.getByRole("switch").click();
  await expect(panel.getByRole("combobox", { name: "검사 방식" })).toContainText("에이전트");
  await expect(panel.locator("pre")).toContainText("AAAA-BBBB-CCCC");
  await expect(panel).not.toContainText("검사를 대신하고");
  out = true;
  await page.clock.fastForward(15 * 60_000);
  await expect(panel).toContainText("설치 명령이 만료되었습니다");
  await expect(panel.locator("pre")).toHaveCount(0);
  await panel.getByRole("button", { name: "새 명령" }).click();
  await expect(panel.locator("pre")).toBeVisible();
});

test("settings lists the agents and leads to the one that needs help", async ({ page, isMobile }) => {
  const now = Date.now(), at = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  const probe = { type: "system", transport: "agent", checkPort: 22 };
  const node = (id: string, meta: object = { probe }) =>
    ({ id, uid: id, name: id, type: "vm", tags: [], status: "ok", monitored: true, parentId: null, meta });
  const agent = (id: string, state: string, status: string, seconds: number) => ({ id: "agent-" + id, nodeUid: id, nodeId: id, nodeName: id,
    state, status, version: "0.1.0", host: { name: id + "-host", os: "Debian GNU/Linux 12" }, connectedAt: at(9000), lastSeenAt: at(seconds) });
  const agents = [agent("clone", "duplicate", "warn", 1), agent("gone", "lost", "err", 120),
    agent("half", "stopped", "warn", 120), agent("idle", "ok", "ok", 2), agent("web", "ok", "ok", 2)];
  let failing = false, removed = "";
  await page.route("**/api/inventory", r => r.fulfill({ json: { edges: [], collector: { enabled: true, intervalMs: 30000, timeoutMs: 3000 },
    nodes: [...["clone", "gone", "half", "web"].map(id => node(id)), node("idle", { probe: { type: "tcp", host: "192.0.2.7", port: 22 } })] } }));
  await page.route("**/api/agents", r => r.fulfill({ json: agents }));
  await page.route("**/api/agents/node/*", r => r.fulfill({ json: {
    agent: agents.find(a => r.request().url().endsWith("/" + a.nodeUid)) ?? null, enrollment: null } }));
  await page.route("**/api/agents/agent-*", r => {
    removed = r.request().method() + " " + new URL(r.request().url()).pathname;
    if (failing) return r.fulfill({ status: 500, json: {} });
    agents.splice(agents.findIndex(a => removed.endsWith(a.id)), 1);
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto("/settings/agents");
  const row = (id: string) => page.locator(`[data-agent="${id}"]`), panel = panelOf(page);
  await expect(page.locator(".agents-count")).toHaveText("3대 연결 · 2대 끊김");
  await expect(row("web")).toContainText(/0\.1\.0 · .*초 전/);
  await expect(row("web")).not.toContainText("모니터링에 쓰지 않음");
  await expect(row("idle")).toContainText("모니터링에 쓰지 않음");
  await expect(row("gone")).toContainText("에 끊김");
  await expect(row("half")).toContainText("에이전트만 멈춤");
  await expect(row("clone")).toContainText("서버 두 대가 같은 에이전트로 보고 중");
  expect(await page.locator(".settings-content").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  for (const [id, texts] of [
    ["clone", ["다른 서버의 에이전트는 멈춥니다"]],
    ["half", ["서버 확인 포트는 응답함", "systemctl status dorack-agent"]],
    ["gone", ["서버 확인 포트도 응답 없음", "서버가 꺼졌거나"]],
  ] as const) {
    await row(id).getByRole("button", { name: id + " 에이전트 관리" }).click();
    for (const text of texts) await expect(panel).toContainText(text);
    if (id === "gone") break;
    await page.goBack();
    await expect(row(id)).toBeVisible();
  }
  // A refused request leaves everything as it was.
  failing = true;
  await panel.getByRole("button", { name: "연결 해제" }).click();
  await panel.locator("footer").getByRole("button", { name: "취소" }).click();
  await panel.getByRole("button", { name: "연결 해제" }).click();
  await panel.locator("footer").getByRole("button", { name: "연결 해제" }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  expect(removed).toBe("DELETE /api/agents/agent-gone");
  await expect(panel.locator(".agent-card")).toContainText("신호 끊김");
  failing = false;
  await panel.getByRole("button", { name: "연결 해제" }).click();
  await panel.locator("footer").getByRole("button", { name: "연결 해제" }).click();
  await expect(page.locator(".agents-count")).toHaveText("3대 연결 · 1대 끊김");
  await expect(row("gone")).toHaveCount(0);

  agents.length = 0;
  await expect(page.locator(".agents-none")).toContainText("연결된 에이전트가 없습니다");
  if (isMobile) return;
  await page.locator(".settings-search input").fill("agent");
  await expect(page.locator(".settings-nav-item")).toHaveCount(1);
});
