import type { Locator, Page } from "@playwright/test";
import { Agent, CURRENT, setup } from "./agent.js";
import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});

const panelOf = (page: Page) => page.locator(".check-settings");
async function openMonitoring(page: Page, id: string, isMobile: boolean) {
  await page.goto("/?node=" + id);
  if (isMobile) await page.locator(".sheet-expand").tap();
  await page.locator("[data-tab=monitor]").click();
  await page.locator('[data-check="infra"]').click();
}
const auto = "자동으로 수집한 값";
const markOf = (row: Locator, name = auto) => row.getByRole("img", { name });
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
    await expect(panel).toContainText("현재 TCP 검사가 에이전트 검사로 전환되고");
    await expect(panel).toContainText(/1[45]분 \d\d초 남음/);
    // Only the address that was typed goes into a command that runs as root.
    const address = panel.getByLabel("도락 서버 URL");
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
    await expect(panel).toContainText("도락과 같은 서버에서만 사용할 수 있습니다");
    await address.fill("http://dorack.example.com");
    await expect(panel).toContainText("HTTPS가 아니므로");
    await address.fill(" https://dorack.example.com/ ");
    await expect(command).toHaveText(/^curl -fsSL https:\S+\/install\.sh \| sudo sh -s -- --url 'https:\/\/dorack\.example\.com' --code [0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4} --processes --updates$/);
    expect(await panel.locator(".check-settings-body").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    // Docker needs more rights on the host, so it is asked for.
    const docker = panel.getByRole("checkbox", { name: /Docker 컨테이너 정보 수집/ });
    await docker.check();
    await expect(command).toContainText(" --docker --processes --updates");
    await docker.uncheck();
    await expect(command).not.toContainText("--docker");
    // Windows has its own script, and no Docker to ask for.
    const linux = await command.textContent(), system = panel.getByRole("group", { name: "운영체제" });
    await expect(system.getByRole("button", { name: "Linux" })).toHaveAttribute("aria-pressed", "true");
    await docker.check();
    await system.getByRole("button", { name: "Windows" }).click();
    await expect(docker).toHaveCount(0);
    await expect(panel).toContainText("PowerShell을 관리자 권한으로 열고");
    await expect(command).toHaveText(/^& \(\[scriptblock\]::Create\(\(irm https:\S+\/install\.ps1\)\)\) -Url 'https:\/\/dorack\.example\.com' -Code [0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4} -Updates$/);
    expect(await panel.locator(".check-settings-body").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await system.getByRole("button", { name: "Linux" }).click();
    await docker.uncheck();
    await expect(command).toHaveText(linux!);
    const first = (await command.textContent())!.split("--code ")[1].split(" ")[0];

    // Closing loses nothing, so it does not ask. The command is not shown twice.
    await expect(save).toHaveCount(0);
    await panel.locator("footer").getByRole("button", { name: "닫기" }).click();
    await expect(panel).toBeHidden();
    expect((await target.node()).meta.probe.type).toBe("tcp");
    await page.locator('[data-check="infra"]').click();
    await choose(page, "검사 방식", "에이전트");
    await expect(panel).toContainText("이전에 발급한 설치 명령이 아직 유효합니다");
    await expect(command).toHaveCount(0);
    await panel.getByRole("button", { name: "명령 재발급" }).click();
    await expect(command).toBeVisible();
    await target.code(); // someone else makes one for the same node
    await expect(panel).toContainText("다른 곳에서 명령을 재발급해");
    await expect(command).toHaveCount(0);
    await panel.getByRole("button", { name: "명령 재발급" }).click();
    await expect(command).toBeVisible();
    const second = (await command.textContent())!.split("--code ")[1].split(" ")[0];
    expect(second).not.toBe(first);

    const agent = new Agent(request);
    expect(await agent.enroll(first)).toMatchObject({ status: 410 });
    expect(await agent.enroll(second)).toMatchObject({ status: 200 });
    expect(await agent.report()).toBe(200);
    const card = panel.locator(".agent-card");
    await expect(card).toContainText("정상 수신 중");
    await expect(card).toContainText("web-01");
    await expect(card).toContainText("Debian GNU/Linux 12");
    await expect(command).toHaveCount(0);
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await expect(save).toBeDisabled();

    await choose(page, "연결 끊김 판정 시간", "3분");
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
    await expect(row("Uptime")).toContainText("1d 1h");
    await expect(markOf(row("Uptime"))).toBeVisible();
    await expect(markOf(row("OS"))).toHaveCount(0);
    await expect(row("OS")).toContainText("typed by hand");
    await expect(row("OS")).toContainText("수집값 Debian GNU/Linux 12");
    await expect(page.locator(".spec").filter({ hasText: "typed by hand" })).toHaveCount(1);
    await expect(page.locator(".nd-gauge").first()).toContainText("12%");
    await row("OS").getByRole("button", { name: "OS 자동으로 복원" }).click();
    await expect(row("OS")).toContainText("Debian GNU/Linux 12");
    await expect(markOf(row("OS"))).toBeVisible();
    await expect.poll(async () => (await target.node()).meta.manual?.os ?? null).toBeNull();

    // A rebuilt host takes the old one's place, and the settings stay.
    await page.locator("[data-tab=monitor]").click();
    await page.locator('[data-check="infra"]').click();
    await panel.getByRole("button", { name: "다시 연결", exact: true }).click();
    await expect(card).toContainText("정상 수신 중");
    const rebuilt = new Agent(request);
    expect(await rebuilt.enroll((await command.textContent())!.split("--code ")[1].split(" ")[0])).toMatchObject({ status: 200 });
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

test("what an agent reports fills the empty fields, and a new check starts with its address", async ({ page, request, isMobile }) => {
  const target = await setup(page.request, { software: ["postgresql"], probe: { type: "system", transport: "agent" } });
  const row = (label: string) => page.locator(".spec").filter({ has: page.locator(".spec-k", { hasText: new RegExp("^" + label + "$") }) });
  const software = page.locator(".sw-summary-item"), panel = panelOf(page);
  try {
    const agent = new Agent(request);
    expect(await agent.enroll(await target.code())).toMatchObject({ status: 200 });
    const report = (version: string) => agent.report({
      host: { name: "web-01", os: "Debian GNU/Linux 12", cpus: 4, addresses: [
        { name: "tailscale0", ips: ["203.0.113.9"] }, { name: "eth0", mac: "02:00:00:00:00:01", ips: ["192.0.2.7"] }] },
      docker: { state: "on", engine: "28.4.0", total: 1, containers: [{ name: "db", image: "postgres:" + version, state: "running" }] },
    });
    expect(await report("17.10")).toBe(200);
    await page.goto("/?node=" + target.id);
    if (isMobile) await page.locator(".sheet-expand").tap();
    for (const [label, value] of [["IP", "192.0.2.7"], ["vCPU", "4"], ["MAC", "02:00:00:00:00:01"]]) {
      await expect(row(label).locator(".spec-v")).toHaveText(value);
      await expect(markOf(row(label))).toBeVisible();
    }
    await expect(software).toContainText("17.10");
    expect(await report("17.11")).toBe(200);
    await expect(software).toContainText("17.11");

    // An empty field shows whether it can fill itself.
    await page.locator(".nd-section").filter({ has: row("IP") }).getByRole("button", { name: "전체 보기" }).click();
    await expect(row("Role").locator(".spec-v")).toHaveText("—");
    await expect(row("Role").getByRole("img")).toHaveCount(0);
    await expect(row("Kernel").locator(".spec-v")).toHaveText("—");
    await expect(markOf(row("Kernel"), "수집되면 자동으로 채워집니다")).toBeVisible();

    // Its version stands in the settings too, and a typed one goes first.
    await software.locator('[data-check="postgresql"]').click();
    const version = page.locator('.sw-overlay [data-field="pgVersion"] input');
    await expect(version).toHaveAttribute("placeholder", "수집값 17.11");
    expect(await report("17.12")).toBe(200);
    await expect(version).toHaveAttribute("placeholder", "수집값 17.12"); // before the server saves it
    expect((await page.request.patch("/api/nodes/" + target.id, { data: { meta: { manual: { ip: "192.0.2.8", pgVersion: "16" } } } })).ok()).toBe(true);
    await page.goto("/?node=" + target.id);
    if (isMobile) await page.locator(".sheet-expand").tap();
    await expect(software).toContainText("수집값 17.12");
    await expect(row("IP")).toContainText("수집값 192.0.2.7");
    const saved = page.waitForResponse(r => r.request().method() !== "GET" && r.url().includes("/api/nodes/" + target.id));
    await row("IP").getByRole("button", { name: "IP 자동으로 복원" }).click();
    await expect(row("IP").locator(".spec-v")).toHaveText("192.0.2.7");
    await expect(markOf(row("IP"))).toBeVisible();
    await saved; // the next change may not start before

    // A check keeps the address it was saved with, whatever the host says later.
    await page.locator("[data-tab=monitor]").click();
    await page.locator('[data-check="postgresql"]').click();
    await panel.getByRole("switch", { name: "상태 검사 사용" }).click();
    await expect(panel.getByLabel("호스트", { exact: true })).toHaveValue("192.0.2.7");
    await panel.getByLabel("호스트", { exact: true }).fill("");
    await expect(panel.getByRole("button", { name: "모니터링 저장" })).toBeDisabled();
    await panel.getByLabel("호스트", { exact: true }).fill("192.0.2.7");
    await panel.getByRole("button", { name: "모니터링 저장" }).click();
    await expect(panel).toBeHidden();
    expect((await target.node()).meta.softwareProbes.postgresql).toMatchObject({ type: "tcp", host: "192.0.2.7", port: 5432 });
  } finally {
    await target.remove();
  }
});

test("a Windows host gets the Windows commands", async ({ page, request, isMobile }) => {
  const target = await setup(page.request, { manual: { os: "Windows Server 2022" } }), panel = panelOf(page);
  try {
    await openMonitoring(page, target.id, isMobile);
    await panel.getByRole("switch").click();
    await expect(panel.locator("pre")).toContainText("-Url 'http");
    const agent = new Agent(request);
    expect(await agent.enroll((await panel.locator("pre").textContent())!.split("-Code ")[1].split(" ")[0])).toMatchObject({ status: 200 });
    expect(await agent.report({ docker: { state: "none" }, host: { name: "WIN-01", os: "Windows Server 2022 Standard 21H2", kernel: "10.0.20348.1" } })).toBe(200);
    await expect(panel.locator(".agent-card")).toContainText("Windows Server 2022 Standard 21H2");
    await expect(panel.locator(".agent-card")).not.toContainText("Docker");
    await panel.getByRole("button", { name: "다시 연결", exact: true }).click();
    await expect(panel.locator("pre")).toContainText("install.ps1");
    await panel.getByRole("button", { name: "연결 해제" }).click();
    await expect(panel).toContainText(/관리자 권한으로 연 PowerShell.* -Uninstall/);
    await expect(panel).not.toContainText("sudo");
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
  await expect(panel).not.toContainText("에이전트 검사로 전환");
  out = true;
  await page.clock.fastForward(15 * 60_000);
  await expect(panel).toContainText("설치 명령이 만료되었습니다");
  await expect(panel.locator("pre")).toHaveCount(0);
  await panel.getByRole("button", { name: "명령 재발급" }).click();
  await expect(panel.locator("pre")).toBeVisible();
});

test("settings lists the agents and leads to the one that needs help", async ({ page, isMobile }) => {
  const now = Date.now(), at = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  const probe = { type: "system", transport: "agent", checkPort: 22 };
  const node = (id: string, meta: object = { probe }) =>
    ({ id, uid: id, name: id, type: "vm", tags: [], status: "ok", monitored: true, parentId: null, meta });
  const agent = (id: string, state: string, status: string, seconds: number) => ({ id: "agent-" + id, nodeUid: id, nodeId: id, nodeName: id,
    state, status, version: CURRENT, host: { name: id + "-host", os: "Debian GNU/Linux 12" }, connectedAt: at(9000), lastSeenAt: at(seconds) });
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
  await expect(row("web")).toContainText(new RegExp(CURRENT.replaceAll(".", "\\.") + " · .*초 전"));
  await expect(row("web")).not.toContainText("모니터링에 사용하지 않음");
  await expect(row("idle")).toContainText("모니터링에 사용하지 않음");
  await expect(row("gone")).toContainText("에 끊김");
  await expect(row("half")).toContainText("에이전트 중지됨");
  await expect(row("clone")).toContainText("에이전트 중복 감지");
  expect(await page.locator(".settings-content").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  for (const [id, texts] of [
    ["clone", ["다른 서버의 에이전트는 중지됩니다"]],
    ["half", ["서버 확인 포트 응답 정상", "systemctl status dorack-agent"]],
    ["gone", ["서버 확인 포트 응답 없음", "서버가 종료되었거나"]],
  ] as const) {
    await row(id).getByRole("button", { name: id + " 에이전트 관리" }).click();
    for (const text of texts) await expect(panel).toContainText(text);
    if (id === "gone") break;
    if (id === "half") {
      agents.find(a => a.nodeId === id)!.host.os = "Windows Server 2022 Standard 21H2";
      await expect(panel).toContainText("Get-Service dorack-agent");
    }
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
  await expect(panel.locator(".agent-card")).toContainText("연결 끊김");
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
