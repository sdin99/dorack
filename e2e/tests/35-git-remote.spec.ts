import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
// Needs SORACK_E2E_RUNBOOKS_DIR, because it starts from an empty directory.
const DIR = process.env.SORACK_E2E_RUNBOOKS_DIR;

test.describe.serial("git remote", () => {
  test.skip(!DIR, "needs SORACK_E2E_RUNBOOKS_DIR to empty the runbook directory");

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
    await page.addInitScript(() => localStorage.setItem("sorack-lang", "ko"));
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

  test("changes on both sides can be joined through a branch", async ({ page }) => {
    addFile("second", "their-change.md");
    await addRunbook(page, "Our change");
    const refused = await (await page.request.post("/api/git/commit-push", { data: { message: "our change" } })).json();
    expect(refused).toMatchObject({ ok: false, code: "diverged" });

    await open(page);
    await expect(page.locator(".settings-field-value")).toHaveText("1개 push 대기 · 1개 pull 대기");
    await expect(page.locator(".settings-panel")).toContainText("새 브랜치를 만들어 push하고");
    await page.getByPlaceholder("새 브랜치 이름").fill("ours");
    await button(page, "생성").click();
    await expect(page.locator(".git-branch-row--current")).toContainText("ours");
    // The untouched form follows the switch instead of undoing it on save.
    await expect(page.locator(".settings-panel form .settings-input").nth(1)).toHaveValue("ours");
    await button(page, "push").click();
    await expect(page.locator(".settings-field-value")).toHaveText("변경 없음");
    expect(files("second", "ours")).toContain("our-change.md");

    elsewhere("second", dir => git("-C", dir, ...as, "merge", "-q", "-m", "join", "origin/ours"));
    await page.locator(".git-branch-row").filter({ hasText: "main" }).click();
    await expect(page.locator(".git-branch-row--current")).toContainText("main");
    await button(page, "pull").click();
    await expect(page.locator(".settings-field-value")).toHaveText("변경 없음");
    await expect.poll(() => runbooks(page)).toEqual(expect.arrayContaining(["our-change", "their-change"]));
  });
});
