import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, expect, login } from "./fixtures.js";

// What is written in a runbook stays text, and front matter stays data.
const DIR = process.env.DORACK_E2E_RUNBOOKS_DIR;
const formula = (end: string) => `---js\n{ summary: ["a", "b"].join("-") }\n---\n${end}`;

test.beforeEach(({ page }) => login(page));

test("a runbook that starts with a line of dashes is kept as it was written", async ({ page }) => {
  for (const [i, markdown] of ["---\n\nafter a line", "---\ntitle: inside\nowner: nobody\n---\ntext", "---\nnot: [closed", formula("text"), "---json\n{\"owner\": 1}"].entries()) {
    const made = await page.request.post("/api/runbooks", { data: { title: "Dashes " + i + " " + Date.now(), summary: "", markdown: "first" } });
    expect(made.status()).toBe(201);
    const path = "/api/runbooks/" + (await made.json()).id, read = async () => (await page.request.get(path)).json();
    try {
      const { meta } = await read();
      expect((await page.request.patch(path, { data: { markdown } })).status(), markdown).toBe(200);
      // A save takes the file into account, so the second one reads what the first one wrote.
      expect((await page.request.patch(path, { data: { status: "completed" } })).status()).toBe(200);
      expect(await read()).toMatchObject({ markdown, summary: "", status: "completed", meta });
    } finally {
      await page.request.delete(path);
    }
  }
});

test("a file with front matter in another format is left alone", async ({ page }) => {
  test.skip(!DIR, "needs DORACK_E2E_RUNBOOKS_DIR to write a runbook file");
  const stamp = "text-" + Date.now(), file = (name: string) => join(DIR!, `${stamp}-${name}.md`);
  const files: Record<string, string> = { formula: formula("text"), long: formula("text").replace("js", "JavaScript"), json: `---json\n{ "summary": "as json" }\n---\ntext\n`, yaml: "---\nsummary: as yaml\n---\ntext\n" };
  const get = (name: string) => page.request.get(`/api/runbooks/${stamp}-${name}`);
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(file(name), text);
    for (const name of ["json", "yaml"]) {
      await expect.poll(async () => (await get(name)).status(), { timeout: 15_000 }).toBe(200);
      expect(await (await get(name)).json()).toMatchObject({ summary: "as " + name, markdown: "text" });
    }
    // One more round of the watcher, in case it came to these last.
    writeFileSync(file("yaml"), files.yaml.replace("as yaml", "again"));
    await expect.poll(async () => (await (await get("yaml")).json()).summary, { timeout: 15_000 }).toBe("again");
    for (const name of ["formula", "long"]) {
      expect((await get(name)).status(), name).toBe(404);
      expect(readFileSync(file(name), "utf8")).toBe(files[name]);
    }
  } finally {
    for (const name of Object.keys(files)) rmSync(file(name), { force: true });
  }
});
