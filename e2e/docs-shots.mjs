// Takes the pictures of the quickstart, in both languages and themes:
//   BASE_URL=http://127.0.0.1:18301 ADMIN_PASSWORD=... node docs-shots.mjs
// Run it on a new, empty installation where 192.0.2.10 answers on port 22.
// It adds the node of the guide and writes to site/src/assets/shots.
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const out = process.env.OUT ?? new URL("../site/src/assets/shots/", import.meta.url).pathname;
const words = {
  ko: { locale: "ko-KR", first: "첫 노드 만들기", host: "물리 호스트", agent: "추가 후 에이전트 연결", method: "검사 방식", enable: "상태 검사 사용", test: "연결 테스트", ok: "정상", save: "모니터링 저장", newRunbook: "새 런북", template: "운영 절차", create: "만들고 편집" },
  en: { locale: "en-US", first: "Add your first node", host: "Physical host", agent: "Connect an agent after adding", method: "Check method", enable: "Enable check", test: "Test connection", ok: "Healthy", save: "Save monitoring", newRunbook: "New runbook", template: "Operating procedure", create: "Create and edit" },
};
const browser = await chromium.launch();
const painter = await browser.newPage();

async function save(name, png) {
  const url = await painter.evaluate(async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas.toDataURL("image/webp", 0.86);
  }, "data:image/png;base64," + png.toString("base64"));
  writeFileSync(`${out}/${name}.webp`, Buffer.from(url.split(",")[1], "base64"));
  console.log(name);
}

for (const [lang, w] of Object.entries(words)) {
  const context = await browser.newContext({
    baseURL: process.env.BASE_URL, viewport: { width: 1024, height: 640 }, deviceScaleFactor: 2,
    locale: w.locale, timezoneId: "Asia/Seoul",
  });
  await context.addInitScript(value => localStorage.setItem("dorack-lang", value), lang);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const button = name => page.getByRole("button", { name, exact: true });
  const theme = async value => {
    await page.evaluate(v => { document.documentElement.dataset.theme = v; }, value);
    await page.waitForTimeout(400);
  };
  const signIn = await context.request.post("/api/auth/login", { data: { username: "admin", password: process.env.ADMIN_PASSWORD } });
  if (!signIn.ok()) throw new Error(`Sign-in failed: ${signIn.status()}`);

  // The steps of the guide, with the words of the guide.
  await page.goto("/");
  await button(w.first).click();
  await page.getByText(w.host, { exact: true }).first().waitFor();
  await page.getByTestId("create-name").fill("nas");
  await page.getByTestId("create-ip").fill("192.0.2.10");
  await page.getByRole("checkbox", { name: w.agent }).uncheck({ force: true });
  for (const value of ["light", "dark"]) {
    await theme(value);
    await save(`add-${lang}-${value}`, await page.locator(".rw-dialog:has(#create-node)").screenshot({ omitBackground: true }));
  }
  await page.getByTestId("create-submit").click();
  await page.locator("#create-node").waitFor({ state: "detached" });

  await page.goto("/?node=nas");
  await page.locator("[data-tab=monitor]").click();
  await page.locator('[data-check="infra"]').click();
  await page.getByRole("switch", { name: w.enable }).click();
  await page.getByRole("combobox", { name: w.method }).click();
  await page.getByRole("option", { name: "TCP", exact: true }).click();
  await page.locator(".check-settings input:not([type=checkbox]):not([role=switch])").nth(1).fill("22");
  await button(w.test).click();
  await page.locator(".check-settings").getByText(w.ok).first().waitFor();
  await button(w.save).click();
  // The first check runs within one interval of 30 seconds.
  await page.locator(".check-settings").waitFor({ state: "detached" });
  await page.goto("/?node=nas");
  await page.locator('[data-check="infra"][data-state="ok"]').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1000);
  for (const value of ["light", "dark"]) {
    await theme(value);
    await save(`first-${lang}-${value}`, await page.screenshot());
  }

  await page.goto("/runbooks");
  await button(w.newRunbook).first().click();
  await page.getByText(w.template, { exact: true }).first().waitFor();
  await button(w.create).waitFor();

  // Leave the map empty for the next language.
  await context.request.delete("/api/nodes/nas");
  const [row] = await (await context.request.get("/api/nodes/archive/list")).json();
  const purged = await context.request.post("/api/nodes/archive/purge", { data: row });
  if (!purged.ok()) throw new Error(`The node was not removed: ${purged.status()}`);
  await context.close();
}
await browser.close();
