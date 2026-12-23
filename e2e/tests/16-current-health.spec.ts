import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
});

test("primary state, secondary fault, six filters and last reading stay distinct", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  const states = ["ok", "warn", "err", "unknown", "maintenance", "unmonitored"];
  const probe = { type: "tcp", host: "192.0.2.5", port: 5432 };
  const reading = (status: string) => ({ source: "tcp", status, lastCheckedAt: new Date().toISOString() });
  const nodes = states.map((status, i) => {
    const reason = ["result", "result", "result", "stale", "maintenance", "unmonitored"][i];
    const check = { status, reason, periodMs: 30000, validForMs: 60000 };
    return {
      id: "worker-" + i, name: "worker-" + i, type: "vm", parentId: null, tags: [],
      status: "err", monitored: i !== 5, meta: i === 5 ? {} : {
        probe, maintenance: i === 4 ? { since: new Date().toISOString() } : undefined,
        software: i === 0 ? ["postgresql"] : [], softwareProbes: i ? {} : { postgresql: probe },
        observed: { health: reading(i >= 3 ? "err" : status), software: i ? {} : { postgresql: { health: reading("err") } } },
      },
      currentHealth: { status, reason, primary: i === 5 ? null : "infra",
        checks: i === 5 ? {} : { infra: check, ...(i ? {} : { postgresql: { ...check, status: "err" } }) },
        extraFailures: i ? [] : ["postgresql"] },
    };
  });
  await page.route("**/api/inventory", route => route.fulfill({ json: { nodes, edges: [] } }));
  await login(page);
  const card = (i: number) => page.locator('.react-flow__node[data-id="worker-' + i + '"] .dorack-node-card');
  for (const [i, state] of states.entries()) {
    await expect(card(i)).toHaveAttribute("data-tone", state);
    if (!mobile) {
      const chip = page.locator(".drawer-stat-chip--" + state);
      await expect(chip).toContainText(state === "ok" ? "0" : state === "err" ? "2" : "1");
      await chip.click();
      const matches = page.locator(".tree-name");
      if (state === "ok") await expect(matches).toHaveCount(0);
      else if (state === "err") {
        await expect(matches).toHaveCount(2);
        await expect(matches).toHaveText(["worker-0", "worker-2"]);
      } else await expect(matches).toHaveText("worker-" + i);
      await chip.click();
    }
  }
  await expect(card(0).locator(".dorack-extra-failure")).toHaveAccessibleName(/PostgreSQL/);
  await card(3).click();
  if (mobile) await page.locator(".sheet-expand").click();
  await expect(page.locator(".node-monitor-summary")).toContainText("수집 지연");
  await expect(page.locator(".node-monitor-summary")).toContainText("마지막 검사");
  await expect(page.locator(".nd-warn")).toHaveCount(0);
});

test("custom validity on infrastructure and software checks, then inherit again", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  const probe = { type: "tcp", host: "192.0.2.9", port: 5432, timeoutMs: 5000 };
  const pg = { ...probe, intervalMs: 60000, failureThreshold: 3 };
  const node = { id: "worker-02", name: "worker-02", type: "vm", parentId: null, tags: [],
    status: "unknown", monitored: true, meta: {
      probe, software: ["postgresql"], softwareProbes: { postgresql: pg },
    } };
  const writes: any[] = [];
  await page.route("**/api/inventory", route => route.fulfill({ json: {
    nodes: [node], edges: [], collector: { enabled: true, intervalMs: 30000, freshnessMultiplier: 2 },
  } }));
  await page.route("**/api/nodes/worker-02", route => {
    const patch = route.request().postDataJSON();
    writes.push(patch.meta);
    Object.assign(node.meta, patch.meta);
    return route.fulfill({ json: node });
  });
  await login(page);
  await page.locator('.react-flow__node[data-id="worker-02"]').click();
  if (mobile) await page.locator(".sheet-expand").click();
  await page.locator(".sheet-head-kind--pick").click();
  if (mobile) await page.locator('.ic-panel [data-type="vm"]').click();
  await page.locator(".ic-monitor summary").click();
  const field = page.getByRole("combobox", { name: "결과 유효 기간" });
  await expect(field).toContainText("60초");
  await field.click();
  await page.getByRole("option", { name: "3배 · 90초" }).click();
  await page.locator(".probe-btn--save").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].probe).toEqual({ ...probe, freshnessMultiplier: 3 });
  await page.locator(".ic-panel .ic-foot .nf-btn").first().click();
  await expect(page.locator(".ic-panel")).toBeHidden();
  const open = async () => {
    await page.locator('.sw-summary-item [data-check="postgresql"]').click();
    await page.locator("#sw-tab-monitor").click();
  };
  await open();
  await expect(field).toContainText("120초");
  await field.click();
  await page.getByRole("option", { name: "4배 · 240초" }).click();
  await page.locator(".ic-panel .nf-btn--primary").click();
  await expect(page.locator(".ic-panel")).toBeHidden();
  expect(writes[1].softwareProbes.postgresql).toEqual({ ...pg, freshnessMultiplier: 4 });
  await open();
  await expect(field).toContainText("240초");
  await field.click();
  await page.getByRole("option", { name: /기본값/ }).click();
  await page.locator(".ic-panel .nf-btn--primary").click();
  await expect(page.locator(".ic-panel")).toBeHidden();
  expect(writes[2].softwareProbes.postgresql).toEqual(pg);
});
