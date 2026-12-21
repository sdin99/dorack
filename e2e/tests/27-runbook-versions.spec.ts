import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect, login } from "./fixtures.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

const headers = { "X-Dorack-UI": "runbooks" };
const markdown = [
  "## Same heading", "Private paragraph", "",
  "~~~sh", "## Fake heading", "not for sharing", "~~~", "",
  "## Same heading", "Check pool usage. See [internal](https://example.com/private).",
  "![attachment](./private.png) `inline-secret` [[runbook:other]]", "",
  "## Last", "Private tail",
].join("\n");
async function create(page: Page, title: string, body = markdown) {
  const response = await page.request.post("/api/runbooks", { data: { title, markdown: body } });
  expect(response.status()).toBe(201);
  return "/api/runbooks/" + (await response.json()).id;
}
async function history(page: Page, path: string) {
  const r = await page.request.get(path + "/versions", { headers });
  expect(r.status()).toBe(200);
  expect(r.headers()["cache-control"]).toContain("no-store");
  return r.json();
}
async function publish(page: Page, path: string, { uid, revision, head }: Record<string, unknown>) {
  return page.request.post(path + "/versions", { headers, data: { uid, revision, head } });
}

test("version guards, private copies, stale references and slug reuse", async ({ page }) => {
  await login(page);
  const title = "Private workflow " + Date.now();
  const path = await create(page, title);
  const original = await history(page, path);
  expect(original.versions).toEqual([]);
  const url = path + "/versions/1";
  expect((await page.request.get(path + "/versions")).status()).toBe(403);
  const race = await Promise.all([publish(page, path, original), publish(page, path, original)]);
  expect(race.map(r => r.status()).sort()).toEqual([201, 409]);
  const detail = () => page.request.get(url, { headers }).then(r => r.json());
  const v1 = await detail();
  expect(v1.hash).toBe(createHash("sha256").update(markdown).digest("hex"));
  expect(v1.blocks).toEqual([createHash("sha256").update("## Fake heading\nnot for sharing").digest("hex")]);
  expect(v1.sections.map((s: any) => s.title)).toEqual(["Same heading", "Same heading", "Last"]);
  expect(JSON.stringify(v1.sections)).not.toMatch(/example\.com|attachment|private\.png|inline-secret|other|Fake heading/);
  const copy = { title: "Performance", sections: [{ index: 1, title: "Waits", text: "Check pool usage." }] };
  const input = { uid: original.uid, revision: null, copy };
  const preview = (query: string, overrides = {}) => page.request.post(url + "/preview", {
    headers, data: { ...input, query, ...overrides },
  });
  for (const query of ["Private", "Fake heading", "inline-secret", "Same heading", "example.com"]) {
    expect(await (await preview(query)).json()).toEqual({ result: null });
  }
  expect(await (await preview("POOL")).json()).toEqual({
    result: { title: "Performance", sections: [{ title: "Waits", text: "Check pool usage." }] },
  });
  expect((await detail()).saved).toBeNull();
  for (const text of ["https://example.com", "192.0.2.12", "[[node:private]]", "<img>", "token=example"]) {
    expect((await preview("", { copy: { ...copy, sections: [{ ...copy.sections[0], text }] } })).status()).toBe(422);
  }
  expect((await preview("", { copy: { ...copy, sections: [] } })).status()).toBe(422);
  expect((await preview("", { copy: { ...copy, sections: [{ ...copy.sections[0], index: 3 }] } })).status()).toBe(422);
  const prepare = () => page.request.post(url + "/prepare", { headers, data: input });
  const prepared = await prepare();
  expect(prepared.status()).toBe(200);
  const saved = await prepared.json();
  expect(saved.copy).toEqual(copy);
  expect((await prepare()).status()).toBe(409);
  const before = await history(page, path);
  await page.request.patch(path, { data: { markdown: "A changed draft" } });
  expect((await publish(page, path, before)).status()).toBe(409);
  expect((await detail()).snapshot.markdown).toBe(markdown);
  expect((await detail()).saved).toEqual(saved);
  expect((await preview("pool", { revision: saved.revision })).status()).toBe(200);
  expect((await publish(page, path, await history(page, path))).status()).toBe(201);
  expect((await history(page, path)).versions).toHaveLength(2);
  expect((await detail()).saved).toBeNull();
  expect((await preview("", { revision: saved.revision })).status()).toBe(409);
  await page.request.delete(path);
  expect(await create(page, title)).toBe(path);
  const replacement = await history(page, path);
  expect(replacement.uid).not.toBe(original.uid);
  expect(replacement.versions).toHaveLength(0);
  expect((await publish(page, path, original)).status()).toBe(409);
  await page.request.delete(path);
});

test("raw HTML is never extracted as shareable text", async ({ page }) => {
  await login(page);
  const path = await create(page, "HTML guide", "## Test\n<div hidden>\n\nprivate\n\n</div>");
  expect((await publish(page, path, await history(page, path))).status()).toBe(201);
  const row = await (await page.request.get(path + "/versions/1", { headers })).json();
  expect(row.unsupported).toBe(true);
  expect(row.sections).toHaveLength(0);
  await page.request.delete(path);
});

test("review, search, save privately, reopen and replace the selected version", async ({ page }) => {
  await login(page);
  const path = await create(page, "Private release " + Date.now());
  const by = (s: string) => page.getByTestId("version-" + s);
  const review = page.getByTestId("runbook-versions");
  const fit = async () => {
    const box = page.locator("dialog:has(> .rv-main)");
    await expect(box).toBeVisible();
    expect(await box.evaluate(el => [el, el.querySelector(".rv-main")!]
      .every(e => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= window.innerWidth + 1))).toBe(true);
  };
  const freeze = async () => {
    await by("freeze").click();
    await by("confirm").click();
    await expect(by("choose")).toBeVisible();
  };
  await page.goto(path.replace("/api/", "/"));
  await review.click();
  await expect(by("source")).toContainText("Private paragraph");
  await fit();
  await freeze();
  await by("choose").click();
  const checks = by("dialog").getByRole("checkbox");
  await expect(checks).toHaveCount(3);
  await expect(by("preview")).toBeDisabled();
  await checks.nth(1).check();
  const inputs = by("copy").locator("input");
  await inputs.first().fill("Shared notes");
  await inputs.nth(1).fill("Pool");
  const field = by("copy").locator("textarea");
  await expect(field).toHaveValue(/Check pool usage/);
  await field.fill("token=private");
  await by("preview").click();
  await expect(page.locator(".rv-feedback[role=alert]")).toBeVisible();
  await field.fill("Observe latency");
  await page.keyboard.press("Escape");
  await expect(by("confirm")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(by("confirm")).toHaveCount(0);
  await expect(field).toHaveValue("Observe latency");
  await fit();
  await by("preview").click();
  const result = by("result");
  await expect(result).toContainText("Observe latency");
  await expect(result).not.toContainText(/Private|Check pool|Last|heading|example.com|inline-secret/);
  await fit();
  await page.locator("#rv-query").fill("Private");
  await by("search").click();
  await expect(by("all")).toBeVisible();
  await expect(result).not.toContainText(/Private|Shared notes|Observe latency/);
  await expect(by("save")).toBeDisabled();
  await page.locator("#rv-query").fill("latency");
  await by("search").click();
  await expect(result).toContainText("Shared notes");
  await by("save").click();
  await expect(by("clear")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(by("dialog")).toHaveCount(0);
  await page.reload();
  await review.click();
  await by("choose").click();
  await expect(checks.nth(1)).toBeChecked();
  await expect(field).toHaveValue("Observe latency");
  await page.keyboard.press("Escape");
  await review.click();
  await by("clear").click();
  await by("confirm").click();
  await expect(by("clear")).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect((await page.request.patch(path, { data: { markdown: "Different draft" } })).ok()).toBeTruthy();
  await review.click();
  await expect(by("source")).toHaveText("Different draft");
  await freeze();
  await by("select").click();
  await page.getByRole("option").last().click();
  await expect(by("source")).toContainText("Private paragraph");
  await expect(by("choose")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.request.delete(path);
});

test("preparations are session-only and recheck linked nodes", async ({ page, playwright }) => {
  await login(page);
  const id = "private-example-" + Date.now();
  const node = await page.request.post("/api/nodes", { data: { id, name: "Internal Service", type: "host" } });
  expect(node.status()).toBe(201);
  const path = await create(page, "Bound document", "## First\nObserve pool usage. [[node:" + id + "]]");
  const list = await history(page, path);
  const root = path + "/versions";
  expect((await publish(page, path, list)).status()).toBe(201);
  const row = await (await page.request.get(root + "/1", { headers })).json();
  expect(row.ready).toBe(true);
  expect(row.sections).toEqual([{ index: 0, title: "First", text: "Observe pool usage." }]);
  const preview = (title: string) => page.request.post(root + "/1/preview", {
    headers, data: { uid: list.uid, revision: null, copy: { title, sections: row.sections }, query: "" },
  });
  expect((await preview("Internal Service")).status()).toBe(422);
  expect((await preview("Status")).status()).toBe(200);
  const issued = await page.request.post("/api/keys", { data: { name: id, scope: "write" } });
  expect(issued.status()).toBe(201);
  const key = await issued.json();
  const legacy = await playwright.request.newContext({
    baseURL: new URL(page.url()).origin, extraHTTPHeaders: { ...headers, authorization: "Bearer " + key.key },
  });
  try {
    expect((await legacy.get(path)).status()).toBe(200);
    expect((await legacy.get(root)).status()).toBe(403);
    expect((await legacy.get(root + "/1")).status()).toBe(403);
    expect((await legacy.post(root + "/1/prepare", { data: {} })).status()).toBe(403);
    expect((await page.request.patch(path, { data: { markdown: "Detached" } })).ok()).toBeTruthy();
    expect((await preview("Status")).status()).toBe(409);
    expect((await (await page.request.get(root + "/1", { headers })).json()).ready).toBe(false);
  } finally {
    await legacy.dispose();
    await page.request.delete("/api/keys/" + key.id);
    await page.request.delete(path);
    await page.request.delete("/api/nodes/" + id);
  }
});
