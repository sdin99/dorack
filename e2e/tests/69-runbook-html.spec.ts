import { test, expect, login } from "./fixtures.js";

// Editors, whoever can push to the repository, and AI write runbooks. Whoever
// opens one is often an administrator. So nothing in it may run.
const RAN = "document.documentElement.setAttribute('data-ran','yes')";
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/><script>${RAN}</script></svg>`;
const ran = () => document.documentElement.getAttribute("data-ran");

test("a runbook shows its HTML and runs none of it", async ({ page, context }) => {
  await login(page);
  const id = (await (await page.request.post("/api/runbooks", { data: { title: "HTML in a runbook" } })).json()).id as string;
  try {
    const file = await (await page.request.post(`/api/runbooks/${id}/attachments`, { multipart: { file: { name: "plan.svg", mimeType: "image/svg+xml", buffer: Buffer.from(SVG) } } })).json();
    const markdown = [
      "# Rack", `<iframe srcdoc="<script>parent.${RAN}</script>"></iframe>`, `<script>${RAN}</script>`, `<img src="x" onerror="${RAN}" alt="broken">`,
      `<svg onload="${RAN}"><text>drawn</text></svg>`, `<a href="javascript:${RAN}">press</a>`, `<object data="./${id}/plan.svg"></object>`,
      '<form action="/api/auth/login"><p>Your session is over.</p><input type="password" name="password"><button>Sign in</button></form>',
      '<div style="position:fixed;inset:0;z-index:9999;background:url(//example.com/x);color:teal" id="root" class="settings-btn">over the app</div>',
      '<details open><summary>More</summary>Second shelf</details>', '<p align="center"><kbd>Ctrl</kbd> <span style="color: rgb(0, 128, 128); font-weight: bold">teal</span></p>',
      `<img src="./${id}/plan.svg" width="120" alt="plan">`, "- [x] done\n- [ ] open", "| a | b |\n| --- | ---: |\n| 1 | 2 |", ":::warning[Careful]\nHot.\n:::",
      "```bash\necho hello\n```", "A note.[^1]\n\n[^1]: At the end.", "```mermaid\ngraph TD; A-->B\n```",
    ].join("\n\n");
    expect((await page.request.patch("/api/runbooks/" + id, { data: { markdown } })).ok()).toBe(true);
    await page.goto("/runbooks/" + id);
    const book = page.getByTestId("runbook-reader");
    await expect(book.locator(".md-mermaid-svg svg")).toBeVisible();

    // What it is for.
    await expect(book.getByText("Second shelf")).toBeVisible();
    await expect(book.getByText("teal", { exact: true })).toHaveCSS("color", "rgb(0, 128, 128)");
    const plan = book.getByRole("img", { name: "plan" });
    await expect(plan).toHaveAttribute("width", "120");
    await expect.poll(() => plan.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(book.locator(".md-li-check")).toHaveCount(2);
    await expect(book.locator(".md-admonition--warning")).toContainText("Careful");
    await expect(book.locator("code.language-bash .hljs-built_in")).toHaveText("echo");
    await expect(book.locator("td").nth(1)).toHaveCSS("text-align", "right");
    await expect(book.locator('[id^="user-content-fn"]').first()).toBeAttached();

    // And what it is not for.
    await expect(book.locator("iframe, script, object, form, input, [onerror], [onload], #root, .settings-btn")).toHaveCount(0);
    await expect(book.getByText("Your session is over.")).toBeVisible();
    await expect(book.getByText("drawn")).toHaveCount(0);
    const cover = book.getByText("over the app");
    await expect(cover).toHaveCSS("position", "static");
    await expect(cover).toHaveCSS("background-image", "none");
    expect(await book.getByText("press", { exact: true }).getAttribute("href")).not.toMatch(/javascript/i);
    expect(await page.evaluate(ran)).toBeNull();

    // The attached file by itself, on the address of the app.
    const alone = await context.newPage();
    await alone.goto(file.url);
    await expect(alone.locator("rect")).toBeAttached();
    expect(await alone.evaluate(ran)).toBeNull();
    // Script that got into a page all the same.
    await alone.goto("/");
    await alone.evaluate(code => { const one = document.createElement("script"); one.textContent = code; document.body.append(one); document.body.insertAdjacentHTML("beforeend", `<img src="data:," onerror="${code}">`); }, RAN);
    await alone.waitForTimeout(300);
    expect(await alone.evaluate(ran)).toBeNull();
    await alone.close();
  } finally {
    await page.request.delete("/api/runbooks/" + id);
  }
});
