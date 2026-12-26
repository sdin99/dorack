import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, login, ADMIN_USER, ADMIN_PASS } from "./fixtures.js";

// Living with a git remote after the first setup: connecting an empty app,
// a wrong token, a push that fails, a new address, and both sides moving on.
//
// Like 05-git-adopt this talks to a real git server. A small proxy in front
// asks for a password and can refuse pushes, which the bare server cannot.
//
// ‼ Serial: each test continues from the repository the one before it left.
// Needs DORACK_E2E_RUNBOOKS_DIR, because it starts from an empty directory.
const DIR = process.env.DORACK_E2E_RUNBOOKS_DIR;

test.describe.serial("git remote", () => {
  test.skip(!DIR, "needs DORACK_E2E_RUNBOOKS_DIR to empty the runbook directory");

  let root: string;
  let server: ChildProcess;
  let proxy: http.Server;
  let origin: string;
  let refusePush = false;

  const git = (...args: string[]) => execFileSync("git", args, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  const as = ["-c", "user.email=e2e@example.com", "-c", "user.name=e2e"];
  const bare = (name: string) => join(root, `${name}.git`);
  const files = (name: string, branch = "main") => git("-C", bare(name), "ls-tree", "--name-only", branch).split("\n").sort();
  const commits = (name: string) => git("-C", bare(name), "log", "--all", "--format=%s").split("\n").filter(Boolean);
  // Someone else's change, made in a clone of the remote.
  const elsewhere = (name: string, work: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), "e2e-clone-"));
    git("clone", "-q", bare(name), dir);
    git("-C", dir, "checkout", "-q", "-B", "main");
    work(dir);
    git("-C", dir, "push", "-q", "origin", "main");
    rmSync(dir, { recursive: true, force: true });
  };
  const addFile = (name: string, file: string) => elsewhere(name, dir => {
    writeFileSync(join(dir, file), `# ${file}\n`);
    git("-C", dir, "add", "-A");
    git("-C", dir, ...as, "commit", "-qm", `add ${file}`);
  });

  const empty = () => { for (const f of readdirSync(DIR!)) rmSync(join(DIR!, f), { recursive: true, force: true }); };
  const runbooks = async (page: Page) => (await (await page.request.get("/api/runbooks")).json()).map((r: { id: string }) => r.id).sort();
  const addRunbook = async (page: Page, title: string) =>
    expect((await page.request.post("/api/runbooks", { data: { title, summary: "", markdown: `# ${title}\n` } })).status()).toBe(201);
  const open = async (page: Page) => {
    await page.goto("/settings/runbook");
    const item = page.locator(".settings-nav-item").filter({ hasText: "런북 저장소" });
    if (await item.isVisible()) await item.click();
    await expect(page.getByRole("button", { name: "저장", exact: true })).toBeVisible();
  };
  const button = (page: Page, name: string) => page.locator(".settings-panel").getByRole("button", { name, exact: true });

  test.beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "e2e-remote-"));
    for (const name of ["first", "second"]) git("init", "--bare", "-q", "-b", "main", bare(name));
    server = spawn("node", [new URL("../support/git-server.mjs", import.meta.url).pathname, root, "0"]);
    const inner = await new Promise<number>((resolve, reject) => {
      server.stdout!.on("data", d => { const m = /PORT=(\d+)/.exec(String(d)); if (m) resolve(Number(m[1])); });
      server.on("exit", c => reject(new Error(`git server exited: ${c}`)));
    });
    const password = `Basic ${Buffer.from("e2e:right").toString("base64")}`;
    proxy = http.createServer((req, res) => {
      if (req.headers.authorization !== password) return void res.writeHead(401, { "www-authenticate": "Basic" }).end();
      if (refusePush && req.url!.includes("receive-pack")) return void res.writeHead(503).end();
      req.pipe(http.request({ host: "127.0.0.1", port: inner, path: req.url, method: req.method, headers: req.headers },
        r => { res.writeHead(r.statusCode!, r.headers); r.pipe(res); }));
    });
    await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("dorack-lang", "ko"));
    await login(page);
  });

  test.afterAll(async ({ request }) => {
    // The other specs expect plain local files.
    await request.post("/api/auth/login", { data: { username: ADMIN_USER, password: ADMIN_PASS } }).catch(() => {});
    await request.patch("/api/git/config", { data: { enabled: false, remote: null, branch: null, username: null, token: null } }).catch(() => {});
    proxy?.closeAllConnections();
    proxy?.close();
    server?.kill();
    if (root) rmSync(root, { recursive: true, force: true });
    if (DIR) rmSync(join(DIR, ".git"), { recursive: true, force: true });
  });

  test("an empty app brings in what the remote already has", async ({ page }) => {
    empty();
    await expect.poll(() => runbooks(page)).toEqual([]);
    // Longer than what a clone brings in, for the change of address below.
    elsewhere("first", dir => { for (let i = 0; i < 60; i++) git("-C", dir, ...as, "commit", "-q", "--allow-empty", "-m", `old ${i}`); });
    addFile("first", "from-remote.md");
    await page.request.patch("/api/git/config", { data: {
      enabled: true, remote: `${origin}/first.git`, branch: "main", username: "e2e", token: "wrong" } });

    // A wrong token is reported at once, in the reader's language.
    await open(page);
    await expect(page.locator(".settings-err").first()).toContainText("로그인 정보를 받아들이지 않았습니다");
    await page.locator('.settings-panel input[type="password"]').fill("right");
    await button(page, "저장").click();
    await expect(page.locator(".settings-ok")).toContainText("원격 저장소에 연결됩니다");
    await expect(page.locator(".settings-err")).toHaveCount(0);

    await button(page, "원격에서 가져오기").click();
    await expect(page.locator(".settings-field-value")).toHaveText("변경 없음");
    await expect(button(page, "원격에서 가져오기")).toHaveCount(0);
    await expect.poll(() => runbooks(page)).toEqual(["from-remote"]);
  });

  test("a push that failed can be sent again", async ({ page }) => {
    await addRunbook(page, "Kept here");
    await open(page);
    refusePush = true;
    await button(page, "commit & push").click();
    const dialog = page.locator(".git-modal-panel");
    await dialog.getByRole("button", { name: "commit & push" }).click();
    await expect(dialog.getByRole("alert")).toContainText("연결하지 못했습니다");
    await expect(dialog).toContainText("commit은 이 서버에 남아 있습니다");
    await dialog.getByRole("button", { name: "취소" }).click();
    await expect(page.locator(".settings-field-value")).toHaveText("1개 push 대기");

    refusePush = false;
    await button(page, "push").click();
    await expect(page.locator(".settings-field-value")).toHaveText("변경 없음");
    expect(files("first")).toEqual(["from-remote.md", "kept-here.md"]);
  });

  test("after a change of address nothing goes to the old one", async ({ page }) => {
    const before = commits("first");
    await open(page);
    const address = page.locator(".settings-panel form .settings-input").first();
    await address.fill(`${origin}/missing.git`);
    await button(page, "저장").click();
    await expect(page.locator(".settings-panel")).toContainText("저장했지만 원격 저장소에 연결하지 못했습니다");
    await expect(page.locator(".settings-err").first()).toContainText("Git 저장소를 찾지 못했습니다");

    await address.fill(`${origin}/second.git`);
    await button(page, "저장").click();
    await expect(page.locator(".settings-ok")).toBeVisible();
    // The new one is empty, so everything here is still to be pushed.
    await expect(page.locator(".settings-field-value")).toContainText("push 대기");
    await addRunbook(page, "After the move");
    const sent = await (await page.request.post("/api/git/commit-push", { data: { message: "after the move" } })).json();
    expect(sent.ok, JSON.stringify(sent)).toBe(true);
    expect(files("second")).toEqual(["after-the-move.md", "from-remote.md", "kept-here.md"]);
    expect(commits("second")).toContain("old 0");
    expect(commits("first")).toEqual(before);
  });

  test("different runbooks changed on both sides are merged", async ({ page }) => {
    addFile("second", "their-change.md");
    await addRunbook(page, "Our change");
    await open(page);
    await button(page, "commit & push").click();
    const dialog = page.locator(".git-modal-panel");
    await dialog.getByRole("button", { name: "commit & push" }).click();
    await expect(dialog.getByRole("alert")).toContainText("원격에도 새 commit이 있습니다");
    await expect(page.locator(".settings-field-value")).toHaveText("1개 push 대기 · 1개 pull 대기");

    // The window that was refused leads on from there.
    await dialog.getByRole("button", { name: "pull" }).click();
    await expect(dialog.getByRole("status")).toContainText("원격의 변경과 합쳤습니다");
    await expect(page.locator(".settings-field-value")).toHaveText("2개 push 대기");
    await expect.poll(() => runbooks(page)).toEqual(expect.arrayContaining(["our-change", "their-change"]));
    await dialog.getByRole("button", { name: "push" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".settings-field-value")).toHaveText("변경 없음");
    expect(files("second")).toEqual(expect.arrayContaining(["our-change.md", "their-change.md"]));
  });

  test("only what both sides changed in the same place is asked", async ({ page }) => {
    const text = async (id: string) => (await (await page.request.get(`/api/runbooks/${id}`)).json()).markdown.trim();
    const change = async (id: string, data: object) =>
      expect((await page.request.patch(`/api/runbooks/${id}`, { data })).status()).toBe(200);
    const long = (first: string, last: string) => [first, "", "one", "two", "three", "four", "", last].join("\n");
    await change("after-the-move", { markdown: long("start", "end") });
    expect((await (await page.request.post("/api/git/commit-push", { data: { message: "a longer one" } })).json()).ok).toBe(true);

    elsewhere("second", dir => {
      const replace = (file: string, from: string, to: string) => {
        const old = readFileSync(join(dir, file), "utf8");
        expect(old).toContain(from);
        writeFileSync(join(dir, file), old.replace(from, to));
      };
      replace("after-the-move.md", "end", "their end");
      replace("kept-here.md", "# Kept here", "# Their heading");
      rmSync(join(dir, "our-change.md"));
      git("-C", dir, "add", "-A");
      git("-C", dir, ...as, "commit", "-qm", "their edits");
    });
    await change("after-the-move", { markdown: long("our start", "end") });
    await change("kept-here", { markdown: "# Our heading" });
    await change("our-change", { markdown: "# Still needed" });
    expect((await (await page.request.post("/api/git/commit-push", { data: { message: "our edits" } })).json()).code).toBe("diverged");

    await open(page);
    await button(page, "pull").click();
    const dialog = page.getByRole("dialog", { name: "남길 내용 고르기" });
    await expect(dialog.locator("fieldset")).toHaveCount(2);
    const apply = dialog.getByRole("button", { name: "고른 내용으로 합치기" });
    await expect(apply).toBeDisabled();
    // Leaving the question open changes nothing, and stays in the settings.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".settings-err")).toContainText("같은 부분을 양쪽에서 다르게 고쳤습니다");
    await expect(page.locator(".settings-field-value")).toHaveText("1개 push 대기 · 1개 pull 대기");
    expect(await text("after-the-move")).toBe(long("our start", "end"));
    // Neither does an answer to an older question.
    const stale = await (await page.request.post("/api/git/pull", { data: { at: "old", files: { "kept-here.md": "here", "our-change.md": "here" } } })).json();
    expect(stale).toMatchObject({ ok: false, code: "overlap" });

    await button(page, "pull").click();
    const kept = dialog.getByRole("group", { name: "Kept here" });
    await kept.getByText("비교").click();
    await expect(kept.locator(".rb-diff-line--del", { hasText: "# Our heading" })).toBeVisible();
    await expect(kept.locator(".rb-diff-line--add", { hasText: "# Their heading" })).toBeVisible();
    await kept.getByLabel("원격의 내용").check();
    await expect(apply).toBeDisabled();
    const ours = dialog.getByRole("group", { name: "Our change" });
    await expect(ours.getByLabel("원격처럼 삭제")).toBeVisible();
    await ours.getByLabel("이 서버의 내용").check();
    await apply.click();
    await expect(dialog).toHaveCount(0);
    // Two edits in one runbook that did not touch each other were joined.
    await expect(page.locator(".settings-ok")).toContainText("내용을 확인하세요: After the move");
    await expect.poll(() => text("after-the-move")).toBe(long("our start", "their end"));
    await expect.poll(() => text("kept-here")).toBe("# Their heading");
    expect(await text("our-change")).toBe("# Still needed");
    await button(page, "push").click();
    await expect(page.locator(".settings-field-value")).toHaveText("변경 없음");
    expect(git("-C", bare("second"), "show", "main:our-change.md")).toContain("# Still needed");
    expect(git("-C", bare("second"), "show", "main:kept-here.md")).toContain("# Their heading");
  });

  test("a file whose front matter cannot be read is never merged without asking", async ({ page }) => {
    const file = join(DIR!, "formula.md"), body = ["first", "", "one", "two", "three", "four", "", "last", ""];
    const text = (first: string, last: string) => `---js\n{ summary: ["a", "b"].join("-") }\n---\n` + body.join("\n").replace("first", first).replace("last", last);
    const send = async (message: string) => (await page.request.post("/api/git/commit-push", { data: { message } })).json();
    writeFileSync(file, text("first", "last"));
    chmodSync(file, 0o666); // the server may be another user, and writes to it below
    expect((await send("a formula")).ok).toBe(true);
    elsewhere("second", dir => {
      writeFileSync(join(dir, "formula.md"), text("first", "their last"));
      git("-C", dir, ...as, "commit", "-qam", "their formula");
    });
    writeFileSync(file, text("our first", "last"));
    expect((await send("our formula")).code).toBe("diverged");
    const asked = await (await page.request.post("/api/git/pull", { data: {} })).json();
    expect(asked).toMatchObject({ ok: false, code: "overlap", overlaps: [{ path: "formula.md", here: text("our first", "last"), remote: text("first", "their last") }] });
    expect(readFileSync(file, "utf8")).toBe(text("our first", "last"));
    expect(await (await page.request.post("/api/git/pull", { data: { at: asked.at, files: { "formula.md": "remote" } } })).json()).toMatchObject({ ok: true });
    expect(readFileSync(file, "utf8")).toBe(text("first", "their last"));
    expect(await runbooks(page)).not.toContain("formula");
    rmSync(file);
    expect((await send("no formula")).ok).toBe(true);
  });

  test("a remote that was started over is joined through a branch", async ({ page }) => {
    elsewhere("second", dir => {
      git("-C", dir, "checkout", "-q", "--orphan", "fresh");
      git("-C", dir, ...as, "commit", "-qm", "start over");
      git("-C", dir, "push", "-q", "-f", "origin", "fresh:main");
      git("-C", dir, "checkout", "-q", "-B", "main");
    });
    await addRunbook(page, "One more");
    expect((await (await page.request.post("/api/git/commit-push", { data: { message: "one more" } })).json()).code).toBe("diverged");
    await open(page);
    await button(page, "pull").click();
    await expect(page.locator(".settings-panel")).toContainText("새 브랜치를 만들어 push하고");
    await page.getByPlaceholder("새 브랜치 이름").fill("ours");
    await button(page, "생성").click();
    await expect(page.locator(".git-branch-row--current")).toContainText("ours");
    // The untouched form follows the switch instead of undoing it on save.
    await expect(page.locator(".settings-panel form .settings-input").nth(1)).toHaveValue("ours");
    await button(page, "push").click();
    await expect(page.locator(".settings-field-value")).toHaveText("변경 없음");
    expect(files("second", "ours")).toContain("one-more.md");

    elsewhere("second", dir => git("-C", dir, ...as, "merge", "-q", "--allow-unrelated-histories", "-m", "join", "origin/ours"));
    await page.locator(".git-branch-row").filter({ hasText: "main" }).click();
    await expect(page.locator(".git-branch-row--current")).toContainText("main");
    await button(page, "pull").click();
    await expect(page.locator(".settings-field-value")).toHaveText("변경 없음");
    await expect.poll(() => runbooks(page)).toEqual(expect.arrayContaining(["one-more", "our-change"]));
  });
});
