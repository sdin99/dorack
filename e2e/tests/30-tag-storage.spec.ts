import { test, expect, login } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
  await login(page);
});

test("node tag editor keeps a failed addition and retries against refreshed tags", async ({ page, isMobile }) => {
  const updatedAt = "2026-01-01T00:00:00Z";
  const nodes = ["worker", "other"].map((id, i) => ({
    id, uid: id, name: id, type: "vm", parentId: null, status: "unknown", monitored: false,
    createdAt: updatedAt, updatedAt,
    tags: i ? Array.from({ length: 8 }, (_, k) => "team:" + k) : ["env:prod"],
    meta: i ? {} : { software: ["postgresql", "redis", "docker", "grafana"] },
  }));
  const writes: string[][] = [];
  const attempts: string[] = [];
  await page.route("**/api/inventory", r => r.fulfill({ json: {
    nodes, edges: [], collector: { enabled: false, intervalMs: 30000 },
  } }));
  await page.route("**/api/nodes/worker", r => {
    const { tags } = r.request().postDataJSON();
    // A 503 triggers a transport retry. Fail the whole logical write,
    // then let the user's explicit retry through with a fresh key.
    const key = r.request().headers()["idempotency-key"];
    attempts.push(key);
    writes.push(tags);
    if (key === attempts[0]) {
      if (writes.length === 1) nodes[0].tags.push("region:west");
      return r.fulfill({ status: 503, json: { error: "temporary" } });
    }
    nodes[0].tags = tags;
    return r.fulfill({ json: nodes[0] });
  });
  await page.goto("/?node=worker");
  if (isMobile) await page.locator(".sheet-expand").tap();
  const add = page.locator(".nd-tags-add");
  const input = page.locator(".nd-tags-input");
  const suggestions = page.locator(".nd-tags-sug");
  const save = page.locator(".nd-tags-submit");
  await add.click();
  await expect(suggestions).toHaveCount(9);
  await expect(save).toBeDisabled();
  if (isMobile) {
    await expect(suggestions.first()).toBeInViewport({ ratio: 0.95 });
    for (const target of [input, suggestions.first(), save, page.locator(".node-monitor-summary")]) {
      expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
  }
  await input.fill("team:");
  if (isMobile) await suggestions.nth(1).tap();
  else {
    await input.press("ArrowDown");
    await input.press("ArrowDown");
    await input.press("Enter");
  }
  const selected = page.locator(".nt-selection");
  await expect(selected).toContainText("team:1");
  expect(writes).toHaveLength(0);
  await save.click();
  await expect(save).toHaveText("재시도");
  await expect(selected).toContainText("region:west");
  await input.blur();
  await expect(selected).toContainText("team:1");
  await save.click();
  await expect(input).toBeHidden();
  await expect(page.locator(".nd-tag-more")).toHaveText("+1");
  expect(attempts[0]).toBeTruthy();
  expect(attempts[1]).toBe(attempts[0]);
  expect(attempts[2]).not.toBe(attempts[0]);
  expect(writes).toEqual([["env:prod", "team:1"], ["env:prod", "team:1"], ["env:prod", "region:west", "team:1"]]);
  await page.locator(".nd-tag-more").click();
  await expect(selected).toContainText("team:1");
  await input.fill("운영");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(input).toHaveValue("운영");
  await input.press("Escape");
  await expect(input).toBeHidden();
  await expect(add).toBeVisible();
  expect(writes).toHaveLength(3);
});

test("tag selection batches removals and new labels, preserves the draft on Back and filters without writing", async ({ page, isMobile }) => {
  const updatedAt = "2026-01-01T00:00:00Z";
  const nodes = ["worker", "gateway", "other"].map((id, i) => ({
    id, uid: id, editVersion: "1", name: id, type: "vm", parentId: null, status: "unknown", monitored: false,
    createdAt: updatedAt, updatedAt, meta: {},
    tags: i ? ["team:qa", "region:west"] : ["env:prod", "disk:ssd", "zone:" + "a".repeat(110)],
  }));
  const writes: string[][] = [];
  await page.route("**/api/inventory", r => r.fulfill({ json: { nodes, edges: [], collector: { enabled: false } } }));
  await page.route("**/api/nodes/worker", r => {
    const { tags } = r.request().postDataJSON();
    writes.push(tags);
    nodes[0].tags = tags;
    return r.fulfill({ json: nodes[0] });
  });
  await page.goto("/");
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.locator('.react-flow__node[data-id="worker"]').click();
  if (isMobile) await page.locator(".sheet-expand").tap();
  const add = page.locator(".nd-tags-add");
  const input = page.locator(".nd-tags-input");
  const box = page.locator(".nt-editor");
  const selection = page.locator(".nt-selection");
  const active = page.locator(isMobile ? ".nt-active" : ".topbar-search .tag-chip");
  await expect(page.locator(".nd-tag-more")).toHaveText("+1");
  await page.locator(".nd-tag-strip button").first().click();
  await expect(active).toContainText("env:prod");
  await page.locator(".nd-tag-strip button").first().click();
  await expect(active).toHaveCount(0);
  await add.click();
  await expect(box).toBeVisible();
  expect(await box.locator(".nt-scroll").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await selection.getByRole("button", { name: "disk:ssd 태그 제거" }).click();
  await input.fill("운영, env:prod, 운영");
  await input.press("Enter");
  await expect(selection.locator(".tag-chip")).toHaveCount(3);
  await input.fill("team:");
  await page.locator(".nd-tags-sug").click();
  await expect(page.locator(".nd-tags-submit")).toHaveText("변경 3건 저장");
  await page.locator(".nt-counts button").click();
  await expect(box.locator(".nt-node")).toHaveCount(2);
  await page.goBack();
  await expect(input).toHaveValue("team:");
  await expect(selection).toContainText("운영");
  await page.locator(".nt-counts button").click();
  await box.locator(".nt-primary").click();
  await expect(input).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box.locator(".nt-discard")).toBeVisible();
  await box.getByText("계속 편집").click();
  await expect(selection).toContainText("team:qa");
  expect(writes).toHaveLength(0);
  await page.locator(".nd-tags-submit").click();
  await expect(box).toBeHidden();
  await expect(active).toContainText("team:qa");
  expect(writes).toEqual([["env:prod", "zone:" + "a".repeat(110), "운영", "team:qa"]]);
  await add.click();
  await input.fill("temporary");
  await input.press("Enter");
  if (isMobile) await page.goBack();
  else await page.mouse.click(10, 150);
  await box.locator(".nt-discard").click();
  await expect(box).toBeHidden();
  await expect(page.locator(".sheet")).toBeVisible();
  await add.click();
  await expect(selection).not.toContainText("temporary");
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  if (isMobile) {
    // A long label used to push its own remove button outside the search sheet.
    await page.locator(".nd-tag-strip button").nth(1).tap();
    await page.locator(".sheet-close").tap();
    await active.locator("button").first().tap();
    const filters = page.locator(".search-field");
    const removeLong = filters.getByRole("button", { name: /zone:aaa/ });
    await expect(removeLong).toBeInViewport({ ratio: 0.99 });
    expect((await removeLong.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await removeLong.tap();
    await expect(filters).not.toContainText("zone:");
    await expect(filters).toContainText("team:qa");
    await filters.getByRole("button", { name: /team:qa/ }).tap();
    await expect(active).toHaveCount(0);
  }
  expect(writes).toHaveLength(1);
});

test("browsing storage modes never writes before explicit confirmation", async ({ page }) => {
  const config = {
    enabled: false, remote: "", branch: "main", tokenSet: false, username: "", authorName: "", authorEmail: "",
    source: { enabled: "db", branch: "env" },
  };
  const writes: Record<string, unknown>[] = [];
  let fail = true;
  await page.route("**/api/git/config", r => {
    if (r.request().method() === "PATCH") {
      const patch = r.request().postDataJSON();
      writes.push(patch);
      if (fail) {
        fail = false;
        return r.fulfill({ status: 503, json: { error: "temporary" } });
      }
      Object.assign(config, patch);
      return r.fulfill({ json: { ok: true } });
    }
    return r.fulfill({ json: config });
  });
  await page.goto("/settings/runbook");
  const local = page.getByRole("button", { name: "로컬 파일", exact: true });
  const git = page.getByRole("button", { name: "Git 동기화", exact: true });
  const remote = page.locator("form.settings-subcard input").first();
  const enable = page.getByRole("button", { name: "저장하고 Git 동기화 켜기" });
  const disable = page.getByRole("button", { name: "Git 동기화 끄기" });
  await git.click();
  await expect(enable).toBeDisabled();
  await expect(page.locator(".settings-subcard")).toHaveCount(1);
  await local.click();
  await expect(remote).toBeHidden();
  await git.click();
  const address = "https://git.example.com/ops/guides.git";
  await remote.fill(address);
  await remote.press("Enter");
  await local.click();
  await expect(page.getByTestId("settings-discard")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(remote).toHaveValue(address);
  expect(writes).toHaveLength(0);
  await enable.click();
  await expect(page.locator("form .settings-err")).toBeVisible();
  await expect(remote).toHaveValue(address);
  await enable.click();
  await expect(enable).toBeHidden();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({ enabled: true, remote: address });
  expect(writes[1]).not.toHaveProperty("branch");
  await local.click();
  await expect(disable).toBeVisible();
  await git.click();
  await expect(disable).toBeHidden();
  expect(writes).toHaveLength(2);
  await local.click();
  await disable.click();
  await expect(disable).toBeHidden();
  expect(writes[2]).toEqual({ enabled: false });
  config.source.enabled = "env";
  await page.reload();
  await expect(local).toHaveAttribute("aria-pressed", "true");
  await expect(git).toBeDisabled();
  await expect(page.locator(".settings-env-pin")).toBeVisible();
  expect(writes).toHaveLength(3);
});
