import type { Page } from "@playwright/test";
import { Agent, setup } from "./agent.js";
import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
  await login(page);
});

async function plus(page: Page, id: string | null, isMobile: boolean) {
  await page.goto(id ? "/?node=" + id : "/");
  if (id) await expect(page.locator(".sheet-head-name")).toBeVisible();
  if (isMobile) await page.locator(".topbar").getByRole("button", { name: "메뉴" }).tap();
  await page.locator(".drawer-head").getByRole("button", { name: "노드 추가" }).click();
}
const form = (page: Page) => page.locator("#create-node");
const types = (page: Page) => page.getByTestId("create-type").locator("label");

test("a node is added where the selection says, starting from the types that fit there", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const api = page.request, u = "-" + Date.now().toString(36), made: string[] = [];
  const add = async (id: string, type: string, parentId?: string) => {
    expect((await api.post("/api/nodes", { data: { id: id + u, name: id + u, type, parentId: parentId && parentId + u } })).ok()).toBe(true);
    made.unshift(id + u);
  };
  try {
    await add("zeta", "host");
    await add("alpha", "k8s_cluster", "zeta");
    await add("apps", "k8s_namespace", "alpha");
    await add("disk", "k8s_pvc", "apps");
    await add("beta", "host");
    const place = page.getByTestId("create-parent").locator("strong"), name = page.getByTestId("create-name");

    // Typing works at once.
    await plus(page, null, isMobile);
    await expect(place).toHaveText("최상위");
    await expect(types(page)).toHaveText(["물리 호스트", "라우터", "클러스터", "외부 서비스"]);
    await page.keyboard.type("typed");
    await expect(name).toHaveValue("typed");

    // Below the selected node, from the button and from the key.
    await plus(page, "alpha" + u, isMobile);
    await expect(place).toHaveText(`zeta${u} › alpha${u}`);
    await expect(types(page)).toHaveText(["네임스페이스"]);
    await expect(form(page)).toContainText("모니터링은 추가한 뒤");
    await expect(form(page).getByRole("checkbox")).toHaveCount(0);
    if (!isMobile) {
      await page.keyboard.press("Escape");
      await expect(form(page)).toHaveCount(0);
      await page.keyboard.press("n");
      await expect(place).toHaveText(`zeta${u} › alpha${u}`);
      await expect(name).toBeFocused();
      await expect(name).toHaveValue("");
    }
    // A volume claim has nothing below it, so the new node goes beside it.
    await plus(page, "disk" + u, isMobile);
    await expect(place).toHaveText(`zeta${u} › alpha${u} › apps${u}`);
    await expect(types(page)).toHaveText(["서비스", "DB 클러스터", "크론잡", "PVC"]);

    // The place can be changed: the list is in tree order and can be searched.
    await page.getByRole("button", { name: "위치 변경" }).click();
    const places = page.locator(".create-places-list button");
    const order = await places.evaluateAll((all, end) => all.map(el => (el as HTMLElement).dataset.place ?? "").filter(id => id.endsWith(end)), u);
    expect(order).toEqual(["beta", "zeta", "alpha", "apps", "disk"].map(id => id + u));
    await expect(page.locator(`[data-place="apps${u}"]`)).toHaveAttribute("aria-pressed", "true");
    const search = page.getByRole("searchbox");
    await expect(search).toBeFocused();
    await search.fill("없는 노드");
    await expect(page.locator(".create-places")).toContainText("일치하는 노드가 없습니다");
    await search.fill("ZETA" + u);
    await expect(places).toHaveCount(1);
    await search.press("Enter");
    await expect(place).toHaveText("zeta" + u);
    await expect(name).toBeFocused();
    await expect(types(page)).toHaveText(["가상 머신", "컨테이너", "클러스터", "공유 폴더", "MCP 서버"]);

    // Nothing is out of reach, and a picked type stays when the place changes.
    await page.getByRole("button", { name: "다른 유형" }).click();
    await expect(types(page)).toHaveCount(14);
    await form(page).getByRole("radio", { name: "라우터" }).check();
    await page.getByRole("button", { name: "추천 유형만 보기" }).click();
    await expect(types(page)).toHaveText(["가상 머신", "컨테이너", "클러스터", "공유 폴더", "MCP 서버", "라우터"]);
    await page.getByRole("button", { name: "위치 변경" }).click();
    await page.locator(`[data-place="beta${u}"]`).click();
    await expect(form(page).getByRole("radio", { name: "라우터" })).toBeChecked();
    expect(await form(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await name.fill("edge" + u);
    await page.getByTestId("create-ip").fill(" 192.0.2.20 ");
    await page.getByTestId("create-submit").click();
    await expect(page.locator(".sheet-head-name")).toHaveText("edge" + u);
    made.unshift("edge" + u);
    await expect(page.locator(".check-settings")).toHaveCount(0);
    expect(await (await api.get("/api/nodes/edge" + u)).json()).toMatchObject({ type: "router", parentId: "beta" + u, meta: { manual: { ip: "192.0.2.20" } } });
  } finally {
    for (const id of made) await api.delete("/api/nodes/" + id);
  }
});

test("adding a server leads to its install command, and closing that to the new node", async ({ page, isMobile }) => {
  const api = page.request, id = "web-" + Date.now().toString(36), made: string[] = [];
  const submit = page.getByTestId("create-submit"), panel = page.locator(".check-settings");
  try {
    await plus(page, null, isMobile);
    await page.getByTestId("create-name").fill(id);
    await expect(submit).toHaveText("추가하고 에이전트 연결");
    await submit.click();
    made.push(id);
    await expect(panel.locator("pre")).toContainText("--code ");
    await expect(panel.getByRole("switch", { name: "상태 검사 사용" })).toHaveAttribute("aria-checked", "true");
    const node = await (await api.get("/api/nodes/" + id)).json();
    expect(node.meta.probe).toBeUndefined(); // nothing is checked until a host connects
    expect((await (await api.get("/api/agents/node/" + node.uid)).json()).enrollment).toBeTruthy();
    await page.goBack();
    await expect(panel).toHaveCount(0);
    await expect(page.locator(".sheet-head-name")).toHaveText(id);

    await plus(page, null, isMobile);
    await page.getByTestId("create-name").fill(id + "-b");
    await form(page).getByRole("checkbox", { name: /추가 후 에이전트 연결/ }).uncheck();
    await expect(submit).toHaveText("노드 추가");
    await submit.click();
    made.push(id + "-b");
    await expect(page.locator(".sheet-head-name")).toHaveText(id + "-b");
    await page.waitForTimeout(500);
    await expect(panel).toHaveCount(0);

    // An agent goes onto a server. In a container it has to be asked for.
    await plus(page, id, isMobile);
    await form(page).getByRole("radio", { name: "컨테이너" }).check();
    const connect = form(page).getByRole("checkbox", { name: /추가 후 에이전트 연결/ });
    await expect(connect).not.toBeChecked();
    await expect(submit).toHaveText("노드 추가");
    await form(page).getByRole("radio", { name: "가상 머신" }).check();
    await expect(connect).toBeChecked();
    await connect.uncheck();
    await form(page).getByRole("radio", { name: "컨테이너" }).check();
    await connect.check();
    await expect(submit).toHaveText("추가하고 에이전트 연결");
    await page.keyboard.press("Escape");
    await page.getByTestId("create-discard").click();

    // A port that nobody has typed yet is not called wrong.
    await page.goto("/?node=" + id + "-b");
    await page.locator(".sheet-tabs [data-tab=\"monitor\"]").waitFor();
    if (await page.locator(".sheet-expand").isVisible()) await page.locator(".sheet-expand").click();
    await page.locator('.sheet-tabs [data-tab="monitor"]').click();
    await page.locator("[data-check=\"infra\"]").click();
    await panel.getByRole("switch", { name: "상태 검사 사용" }).click();
    await panel.getByRole("combobox", { name: "검사 방식" }).click();
    await page.getByRole("option", { name: "TCP", exact: true }).click();
    const wrong = panel.getByText("주소와 포트 또는 응답 코드가 올바른지 확인해 주세요.");
    await expect(wrong).toBeVisible();
    await expect(wrong).not.toHaveClass(/error/);
    await panel.getByLabel("포트", { exact: true }).fill("99999");
    await expect(wrong).toHaveClass(/error/);
  } finally {
    for (const one of made) await api.delete("/api/nodes/" + one);
  }
});

test("a container that its host already reports is picked, not typed", async ({ page, request, isMobile }) => {
  const api = page.request, host = await setup(api, { software: ["nginx"] }), agent = new Agent(request);
  const cache = "cache_" + host.id.slice(6), running = (name: string, image: string) => ({ name, image, state: "running" });
  const made: string[] = [];
  try {
    expect(await agent.enroll(await host.code())).toMatchObject({ status: 200 });
    const containers = [running("proxy", "nginx:1.27.3"), running(cache, "redis:7.4.1"), running("worker", "example/worker:2")];
    expect(await agent.report({ docker: { state: "on", total: 3, containers } })).toBe(200);
    await plus(page, host.id, isMobile);
    // The host lists nginx itself, so that one is not offered again.
    const found = page.locator(".create-found label");
    await expect(found).toHaveText([cache + "Redis 7.4.1", "workerexample/worker 2"]);
    await expect(form(page).getByRole("radio", { name: cache })).toBeChecked();
    await expect(page.getByTestId("create-auto-id")).toHaveText(cache.replace("_", "-"));
    await expect(form(page)).toContainText(`${host.id}의 에이전트가 수집한 값`);
    await page.getByRole("button", { name: "직접 입력" }).click();
    await expect(page.getByTestId("create-name")).toBeFocused();
    await expect(page.getByTestId("create-submit")).toBeDisabled();
    await page.getByRole("button", { name: "수집한 컨테이너에서 선택" }).click();
    await page.getByTestId("create-submit").click();
    await expect(page.locator(".sheet-head-name")).toHaveText(cache);
    made.push(cache.replace("_", "-"));
    await expect(page.locator(".check-settings")).toHaveCount(0);
    expect(await (await api.get("/api/nodes/" + made[0])).json()).toMatchObject({ type: "container", parentId: host.id, name: cache,
      meta: { software: ["redis"], probe: { type: "system", transport: "container", hostUid: host.uid, container: cache } } });
    await plus(page, host.id, isMobile);
    await expect(found).toHaveText(["workerexample/worker 2"]);
  } finally {
    for (const id of made) await api.delete("/api/nodes/" + id);
    await host.remove();
  }
});
