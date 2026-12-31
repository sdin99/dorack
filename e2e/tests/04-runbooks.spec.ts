import { test, expect, login } from "./fixtures.js";
import type { Page } from "@playwright/test";

async function showReaderActions(page: Page) {
  await expect(page.getByTestId("runbook-reader")).toBeVisible();
  const more = page.getByTestId("runbook-more");
  if (await more.isVisible() && !await page.locator("#rw-actions:popover-open").count()) await more.click();
}

// A fresh install has no runbooks, and that is the state this covers.
//
// The toolbar button used to read `if (firstId) navigate(...)` with no else,
// and /runbooks redirected to / when the list was empty. So on any
// installation without runbooks the button did nothing — no screen, no
// message, no error. The list's empty state ("No runbooks yet") had been
// written, styled and translated the whole time and was unreachable by
// either route.
//
// ‼ Only reproducible on an empty database. The dev instance had two runbooks
// and looked fine; production had none. A suite that seeds fixtures before
// running would not see this — which is why these tests run against a fresh
// database and create what they need.
test.describe("runbooks", () => {
  // Every test here starts from no runbooks, set rather than hoped for. Two
  // of them assert the empty state and one creates a runbook; without this
  // they would depend on running order, which is how the first version of
  // 02-first-node ended up skipping itself.
  test.beforeEach(async ({ page }) => {
    await login(page);
    // Establish the precondition instead of hoping for it. 05-git-adopt runs
    // before this on the desktop project and leaves git configured; the claim
    // below is about git being OFF, so turn it off rather than depend on the
    // order of the files.
    const off = await page.request.patch("/api/git/config", { data: { enabled: false } });
    expect(off.ok(), "could not disable git sync").toBeTruthy();
    const res = await page.request.get("/api/runbooks");
    expect(res.ok(), "could not list runbooks to reset them").toBeTruthy();
    for (const rb of await res.json()) {
      const del = await page.request.delete(`/api/runbooks/${encodeURIComponent(rb.id)}`);
      expect(del.ok(), `could not delete runbook ${rb.id}`).toBeTruthy();
    }
    await page.goto("/");
  });

  test("the toolbar button reaches the runbook screen on a fresh install", async ({ page }) => {
    await page.getByTestId("open-runbooks").click();

    await expect(page).toHaveURL(/\/runbooks$/);
    await expect(page.getByTestId("runbooks-empty")).toBeVisible();
  });

  test("/runbooks typed directly does not bounce back to the map", async ({ page }) => {
    await page.goto("/runbooks");
    await expect(page).toHaveURL(/\/runbooks$/);
    await expect(page.getByTestId("runbooks-empty")).toBeVisible();
    const screen = await page.locator(".rb-fs").elementHandle();
    await page.getByTestId("runbook-settings").click();
    await expect(page).toHaveURL(/\/settings\/runbook$/);
    await expect(page.getByTestId("settings-window")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/runbooks$/);
    await expect(page.getByTestId("settings-window")).toHaveCount(0);
    expect(await screen!.evaluate(el => el.isConnected)).toBe(true);
  });

  // ‼ The list is the only way to choose a runbook, and on a phone it and a
  // runbook cannot both be on screen. Until now the toolbar button jumped
  // straight to the first runbook with the list hidden, the sidebar toggle
  // was desktop-only, and the one setShowTree(true) in the code runs after
  // deleting the runbook you are looking at. So a phone could open exactly
  // one runbook — the first — and reach no other. Fourteen of the fifteen on
  // the live instance were invisible.
  //
  // Two runbooks, because one cannot show the difference: the bug is not
  // "cannot open a runbook", it is "cannot open a second one".
  test("a second runbook is reachable", async ({ page }) => {
    for (const title of ["Alpha check", "Bravo check"]) {
      const r = await page.request.post("/api/runbooks", {
        data: { title, markdown: `# ${title}\n\n- [ ] step\n` },
      });
      expect(r.status()).toBe(201);
    }
    const [first, second] = (await (await page.request.get("/api/runbooks")).json())
      .map((r: any) => r.id).sort();
    expect(second, "two runbooks, because one cannot show the difference").toBeTruthy();

    // Reload: these were created through the API, outside the app, so the
    // client's cached list has not heard about them. Without this the page
    // still believes there are none and the assertions below would fail on a
    // stale view rather than on the thing under test.
    await page.goto("/");
    await page.getByTestId("open-runbooks").click();

    // Both viewport sizes start in the library.
    await expect(page.getByTestId(`runbook-item-${first}`)).toBeVisible();
    await expect(page.getByTestId(`runbook-item-${second}`)).toBeVisible();

    await page.getByTestId(`runbook-item-${second}`).click();
    await expect(page).toHaveURL(new RegExp(`/runbooks/${second}$`));
    // History can change before React swaps the list for the reader.
    await expect(page.locator(".rb-list-wrap--hidden-on-mobile")).toHaveCount(1);
    const readerScreen = await page.locator(".rb-fs").elementHandle();
    await showReaderActions(page);
    await page.getByTestId("runbook-settings").click();
    await expect(page.getByTestId("settings-window")).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/runbooks/${second}$`));
    await expect(page.getByTestId("settings-window")).toHaveCount(0);
    expect(await readerScreen!.evaluate(el => el.isConnected)).toBe(true);

    // The two viewports navigate differently on purpose, so assert the model
    // each is supposed to have rather than sniffing which one we got. An
    // earlier version checked "is the list visible?" right after the click
    // and raced React: it read the list as still there, skipped the back tap,
    // and then timed out clicking something hidden.
    if (test.info().project.name === "desktop") {
      // Two panes: choosing a runbook never takes the list away.
      await expect(page.getByTestId(`runbook-item-${first}`)).toBeVisible();
    } else {
      // On mobile the reader occupies the available width.
      await expect(page.getByTestId(`runbook-item-${first}`)).toBeHidden();
      await page.getByTestId("runbook-back").click();
      await expect(page.getByTestId(`runbook-item-${first}`)).toBeVisible();
    }

    await page.getByTestId(`runbook-item-${first}`).click();
    await expect(page).toHaveURL(new RegExp(`/runbooks/${first}$`));
  });

  // ‼ Asserted by measurement, not by visibility. `isVisible()` means "in the
  // DOM and not display:none" — it returns true for an element scrolled past
  // the bottom of the screen, which is exactly the state this test is about.
  // Checking it that way would have passed against the bug.
  //
  // On mobile the list wrapper had no styles at all: a plain flex item, so
  // `min-height: auto` let it grow to its content and overflow the fixed
  // overlay. Measured at 839px with twenty runbooks, the wrapper was 1104px
  // tall and the last quarter was off-screen with nothing to scroll — the
  // body's own `overflow-y: auto` never engages when the body is allowed to
  // grow. The desktop grid bounds it at ≥1024px, so only phones were hit.
  test("a long list scrolls instead of running off the screen", async ({ page }) => {
    for (let i = 0; i < 20; i++) {
      const r = await page.request.post("/api/runbooks", {
        data: { title: `Check ${String(i).padStart(2, "0")}`, markdown: `# ${i}\n` },
      });
      expect(r.status()).toBe(201);
    }
    await page.goto("/runbooks");
    await expect(page.getByTestId("runbook-item-check-00")).toBeAttached();

    const m = await page.evaluate(() => {
      const wrap = document.querySelector(".rb-list-wrap") as HTMLElement | null;
      const body = document.querySelector(".rb-list-body") as HTMLElement | null;
      return {
        wrapBottom: wrap ? Math.round(wrap.getBoundingClientRect().bottom) : null,
        viewport: window.innerHeight,
        bodyClient: body?.clientHeight ?? 0,
        bodyScroll: body?.scrollHeight ?? 0,
      };
    });

    // The list has to be taller than its container, or this test is measuring
    // a list that happens to fit and proves nothing.
    expect(m.bodyScroll, "twenty runbooks should overflow the list body")
      .toBeGreaterThan(m.bodyClient);
    expect(m.wrapBottom, "the list must not extend past the bottom of the screen")
      .toBeLessThanOrEqual(m.viewport);

    // And it actually moves.
    const moved = await page.evaluate(() => {
      const body = document.querySelector(".rb-list-body") as HTMLElement;
      body.scrollTop = body.scrollHeight;
      return body.scrollTop;
    });
    expect(moved, "the list body should scroll").toBeGreaterThan(0);
  });

  // Runbooks work with no git configured at all. The file on disk is the
  // source of truth and the database is a cache of it; a remote is an
  // optional layer over that directory, not a prerequisite for having one.
  //
  // This run has no DORACK_GIT_* set, so the test is the claim: if a remote
  // ever became required to create or keep a runbook, this fails.
  test("a runbook survives without git configured", async ({ page }) => {
    // `configured`, not `ok` — /api/git/status answers with a snapshot, not a
    // result. Asserting the wrong field compared undefined to false and the
    // test failed for the right reason with the wrong explanation, which is
    // the cheaper half of this mistake to find.
    // `configured`, not `ok` — /api/git/status answers with a snapshot, not a
    // result. Asserting the wrong field compared undefined to false and the
    // test failed for the right reason with the wrong explanation, which is
    // the cheaper half of this mistake to find.
    //
    // Only `configured` is asserted. Whether a .git directory happens to be
    // lying around is not what this claims — the claim is that a runbook does
    // not need a configured remote, and a leftover repository from another
    // spec would make an assertion on `repo` a statement about running order.
    const git = await (await page.request.get("/api/git/status")).json();
    expect(git.configured, "this run is meant to have no git configured").toBe(false);

    const created = await page.request.post("/api/runbooks", {
      data: {
        title: "Reboot check",
        summary: "created with no remote anywhere",
        markdown: "# Reboot check\n\n- [ ] stop consumers\n- [ ] reboot\n",
      },
    });
    expect(created.status()).toBe(201);
    const id = (await created.json()).id;

    // Reload rather than trusting the client's own copy: this asserts it was
    // written, not that the request returned 201.
    await page.goto("/runbooks");
    await expect(page.getByTestId("runbooks-empty")).toBeHidden();
    const fetched = await page.request.get(`/api/runbooks/${encodeURIComponent(id)}`);
    expect(fetched.ok()).toBeTruthy();
    expect((await fetched.json()).markdown).toContain("stop consumers");
  });

  test("a Korean title gives a file name that can be read, and each its own", async ({ page }) => {
    for (const id of ["sajin-baegeop-bogwon", "sajin-baegeop-bogwon-2"]) {
      await page.goto("/runbooks");
      await page.getByTestId("runbook-new").first().click();
      await page.getByTestId("runbook-title").fill("사진 백업 복원");
      await page.getByTestId("runbook-create").click();
      await expect(page.locator(".cm-content")).toBeVisible();
      expect((await page.request.get("/api/runbooks/" + id)).ok(), id).toBe(true);
    }
  });

  test("library filters and scroll survive reading and editing without writing on read", async ({ page }, info) => {
    let writes = 0;
    const docs = Array.from({ length: 32 }, (_, i) => ({
      id: "guide-" + i, title: "Guide " + i, summary: "", category: "sop", status: "planned",
      markdown: "## Checks\n\n- [ ] Verify\n\n## Result\n\nDone", nodeRefs: ["worker"],
      meta: { tags: ["backup"], runbookRefs: [] }, updatedAt: new Date(10000000 - i * 1000).toISOString(),
    }));
    await page.route("**/api/runbooks", route => route.fulfill({ json: docs }));
    page.on("request", req => {
      if (req.method() === "PATCH" && req.url().includes("/api/runbooks/")) writes++;
    });
    await page.goto("/runbooks");
    await expect(page.getByTestId("runbook-reader")).toHaveCount(0);
    await page.getByTestId("runbook-search").fill("backup");
    if (info.project.name === "mobile") {
      await expect(page.locator(".rw-columns")).toBeHidden();
      await page.locator(".rw-filter").click();
    }
    await page.getByTestId("runbook-filter-category").click();
    await page.getByRole("option").nth(1).click();
    const list = page.locator(".rb-list-body");
    const pos = await list.evaluate(el => el.scrollTop = 900);
    const target = page.getByTestId("runbook-item-guide-16");
    await expect(target).toBeInViewport();
    await target.click();
    await expect(page.getByTestId("runbook-reader").getByRole("checkbox")).toBeDisabled();
    await expect(page.locator(".cm-content")).toHaveCount(0);
    await page.getByTestId("runbook-edit").click();
    await expect(page.locator(".cm-content")).toHaveAccessibleName(/.+/);
    await page.getByTestId("runbook-read").click();
    await page.getByTestId("runbook-back").click();
    await expect(page.getByTestId("runbook-search")).toHaveValue("backup");
    await expect(page.locator(".rw-active .rw-chip")).toHaveCount(1);
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(pos);
    expect(writes).toBe(0);
  });

  test("unavailable storage has a retry action, not an empty library", async ({ page }) => {
    let offline = true;
    await page.route("**/api/runbooks", route => route.fulfill(offline
      ? { status: 503, json: { error: "unavailable" } } : { json: [] }));
    await page.goto("/runbooks");
    await expect(page.locator(".rw-empty [role=alert]")).toBeVisible({ timeout: 14000 });
    await expect(page.getByTestId("runbooks-empty")).toHaveCount(0);
    offline = false;
    await page.locator(".rw-empty button").click();
    await expect(page.getByTestId("runbooks-empty")).toBeVisible();
  });

  test("failed save retains the draft on Back and retry persists it", async ({ page }) => {
    const created = await page.request.post("/api/runbooks", { data: { title: "Saved guide", markdown: "Before" } });
    const path = "/api/runbooks/" + (await created.json()).id;
    let offline = true;
    await page.route("**" + path, route => route.request().method() === "PATCH" && offline
      ? route.fulfill({ status: 503, json: { error: "offline" } }) : route.continue());
    await page.goto(path.slice(4));
    await page.getByTestId("runbook-edit").click();
    const editor = page.locator(".cm-content");
    await editor.click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText("Preserve this draft");
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("runbook-retry")).toBeVisible();
    await page.goBack();
    await page.getByTestId("runbook-stay").click();
    await expect(editor).toContainText("Preserve this draft");
    expect((await (await page.request.get(path)).json()).markdown).toContain("Before");
    await page.getByTestId("runbook-read").click();
    await page.getByTestId("runbook-save-leave").click();
    await expect(page.locator("dialog[open] .rw-error")).toBeVisible();
    await page.getByTestId("runbook-stay").click();
    offline = false;
    await page.getByTestId("runbook-retry").click();
    await expect(page.locator(".rb-editor-status--saved")).toBeVisible();
    await page.getByTestId("runbook-read").click();
    await expect(page.getByTestId("runbook-reader")).toContainText("Preserve this draft");
    await page.reload();
    await expect(page.getByTestId("runbook-reader")).toContainText("Preserve this draft");
  });

  test("discard during debounce cancels the write and save-and-leave commits once", async ({ page }) => {
    const res = await page.request.post("/api/runbooks", { data: { title: "Before", markdown: "Existing text" } });
    const url = "/runbooks/" + (await res.json()).id;
    let writes = 0;
    page.on("request", req => { if (req.method() === "PATCH" && req.url().endsWith(url)) writes++; });
    await page.goto(url);
    const type = async (value: string) => {
      await page.getByTestId("runbook-edit").click();
      await page.locator(".cm-content").click();
      await page.keyboard.insertText(value);
      await page.getByTestId("runbook-read").click();
    };
    await type("Discard me");
    await page.getByTestId("runbook-discard").click();
    await expect(page.getByTestId("runbook-reader")).not.toContainText("Discard me");
    await type("Keep me");
    await page.getByTestId("runbook-save-leave").click();
    await expect(page.getByTestId("runbook-reader")).toContainText("Keep me");
    await expect(page.getByTestId("runbook-reader")).not.toContainText("Discard me");
    expect(writes).toBe(1);
  });

  test("a node supplies the new runbook reference and keeps its map and docs tab", async ({ page }, info) => {
    const nodes = [{ name: "Worker", id: "worker", type: "vm", parentId: null, status: "ok",
      meta: {}, tags: [], position: { x: 0, y: 0 }, monitored: false }];
    await page.route("**/api/inventory", route => route.fulfill({ json: { nodes, edges: [] } }));
    await page.goto("/?node=worker");
    if (info.project.name === "mobile") await page.locator(".sheet-expand").click();
    await page.locator(".sheet-tabs button").last().click();
    await page.getByTestId("node-new-runbook").click();
    await expect(page.locator("dialog[open] .rw-chip")).toContainText("Worker");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("node-new-runbook")).toBeVisible();
    expect(await (await page.request.get("/api/runbooks")).json()).toEqual([]);
    await page.getByTestId("node-new-runbook").click();
    await page.getByTestId("template-sop").click();
    await page.getByTestId("runbook-title").fill("Worker procedure");
    await page.getByTestId("runbook-create").click();
    await expect(page.locator(".cm-content")).toBeVisible();
    await page.getByTestId("runbook-read").click();
    const [doc] = await (await page.request.get("/api/runbooks")).json();
    expect(doc.nodeRefs).toEqual(["worker"]);
    expect(doc.category).toBe("sop");
    await showReaderActions(page);
    await page.getByTestId("runbook-close").click();
    const link = page.locator(".nd-runbook");
    await expect(link).toContainText("Worker procedure");
    const map = await page.locator(".react-flow__viewport").first().elementHandle();
    const before = await map!.evaluate(el => el.style.transform);
    await link.click();
    await expect(page.getByTestId("runbook-reader")).toBeVisible();
    await showReaderActions(page);
    await page.getByTestId("runbook-close").click();
    await expect(page).toHaveURL(/\?node=worker$/);
    await expect(link).toBeVisible();
    expect(await map!.evaluate(el => el.isConnected && el.style.transform)).toBe(before);
  });

  test("a confirmed delete accepts an empty 204 response and returns to the library", async ({ page }) => {
    const res = await page.request.post("/api/runbooks", { data: { title: "Temporary guide" } });
    const path = "/runbooks/" + (await res.json()).id;
    await page.goto(path);
    const remove = page.locator(".rw-toolbar .rw-danger");
    await showReaderActions(page);
    await remove.click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("runbook-reader")).toBeVisible();
    await showReaderActions(page);
    await remove.click();
    const response = page.waitForResponse(r => r.request().method() === "DELETE" && r.url().endsWith(path));
    await page.locator("dialog[open] .rw-danger").click();
    expect((await response).status()).toBe(204);
    await expect(page).toHaveURL(/\/runbooks$/);
    await expect(page.getByTestId("runbooks-empty")).toBeVisible();
  });
});
