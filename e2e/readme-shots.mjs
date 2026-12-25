// Pictures of the README. readme-shots.yaml starts this file twice over:
//   node readme-shots.mjs serve <port>…   one server of the example network
//   node readme-shots.mjs                 fills Dorack and takes the pictures
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";

const STOP = 8999; // A request to this port ends an example server.

if (process.argv[2] === "serve") {
  for (const port of process.argv.slice(3).map(Number))
    createServer((_, res) => res.end(port === 9100 ? metrics() : "")).listen(port);
  createServer((_, res) => res.end(() => process.exit())).listen(STOP);
} else {
  await takePictures();
}

/** What a node_exporter on the Proxmox host would answer. */
function metrics() {
  const GB = 1024 ** 3, now = Date.now() / 1000, up = 1_900_000 + process.uptime();
  return `node_os_info{pretty_name="Debian GNU/Linux 13 (trixie)"} 1
node_uname_info{release="6.14.8-2-pve",sysname="Linux",nodename="pve-01"} 1
node_time_seconds ${now}
node_boot_time_seconds ${now - up}
node_memory_MemTotal_bytes ${64 * GB}
node_memory_MemAvailable_bytes ${38 * GB}
node_filesystem_size_bytes{mountpoint="/",fstype="ext4",device="/dev/sda1"} ${930 * GB}
node_filesystem_avail_bytes{mountpoint="/",fstype="ext4",device="/dev/sda1"} ${518 * GB}
node_cpu_seconds_total{cpu="0",mode="idle"} ${up * 0.77}
node_cpu_seconds_total{cpu="0",mode="user"} ${up * 0.23}
`;
}

async function takePictures() {
  const { chromium } = await import("@playwright/test");
  const { BASE_URL: baseURL, ADMIN_PASSWORD: password, OUT: out } = process.env;
  mkdirSync(out, { recursive: true });

  const tcp = (port, host) => ({ type: "tcp", port, ...(host && { host }) });
  const nodes = [
    { id: "router", type: "router", tags: ["network"], ip: "192.0.2.1", probe: tcp(443) },
    { id: "nas", type: "host", parentId: "router", tags: ["storage"], ip: "192.0.2.10", probe: tcp(22) },
    { id: "pve-01", type: "host", parentId: "router", tags: ["rack-a"], ip: "192.0.2.11", probe: { type: "system", port: 9100 }, softwareProbes: { "proxmox-ve": tcp(8006) } },
    { id: "gpu-01", type: "host", parentId: "router", tags: ["rack-a"], ip: "192.0.2.12", probe: tcp(22), softwareProbes: { ollama: tcp(11434) } },
    { id: "media", type: "share", parentId: "nas", tags: ["storage"], probe: tcp(445, "192.0.2.10") },
    { id: "photos", type: "share", parentId: "nas", tags: ["storage"], probe: tcp(2049, "192.0.2.10") },
    { id: "db-01", type: "vm", parentId: "pve-01", tags: ["env:prod"], ip: "192.0.2.21", probe: tcp(22), softwareProbes: { postgresql: tcp(5432) } },
    { id: "jellyfin", type: "container", parentId: "pve-01", tags: ["media"], ip: "192.0.2.23", probe: tcp(8096) },
    { id: "immich", type: "container", parentId: "pve-01", tags: ["media"], ip: "192.0.2.24", probe: tcp(2283) },
  ];
  const edges = [["jellyfin", "media", "mounts"], ["immich", "photos", "mounts"], ["immich", "db-01", "depends"]];

  const languages = {
    en: {
      locale: "en-US", title: "Restore the database", summary: "How to restore the photo database from a backup",
      markdown: `Restore the database of [[node:immich]] from the nightly backup.

## Before you start

- [x] Find the latest backup on [[node:nas]]
- [ ] Stop [[node:immich]]

:::warning[This deletes the current data]
Make a copy of the current database first.
:::

## Restore on [[node:db-01]]

\`\`\`bash
pg_restore --clean -d photos photos.dump
\`\`\`
`,
    },
    ko: {
      locale: "ko-KR", title: "데이터베이스 복원", summary: "백업에서 사진 데이터베이스를 복원하는 절차",
      markdown: `야간 백업에서 [[node:immich]]의 데이터베이스를 복원합니다.

## 시작하기 전에

- [x] [[node:nas]]에서 최신 백업 확인
- [ ] [[node:immich]] 중지

:::warning[기존 데이터가 지워집니다]
복원하기 전에 현재 데이터베이스를 따로 보관합니다.
:::

## [[node:db-01]]에서 복원

\`\`\`bash
pg_restore --clean -d photos photos.dump
\`\`\`
`,
    },
  };

  const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });
  const painter = await browser.newPage();

  /** Save as WebP. A border keeps a light picture visible on a white page. */
  async function save(name, png, border) {
    const url = await painter.evaluate(async ([source, color]) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const pen = canvas.getContext("2d");
      if (color) {
        pen.beginPath();
        pen.roundRect(1, 1, canvas.width - 2, canvas.height - 2, 20);
        pen.clip();
      }
      pen.drawImage(image, 0, 0);
      if (color) {
        pen.strokeStyle = color;
        pen.lineWidth = 4;
        pen.stroke();
      }
      return canvas.toDataURL("image/webp", 0.86);
    }, ["data:image/png;base64," + png.toString("base64"), border]);
    writeFileSync(`${out}/${name}.webp`, Buffer.from(url.split(",")[1], "base64"));
  }

  const pages = {};
  for (const [lang, { locale }] of Object.entries(languages)) {
    const context = await browser.newContext({ baseURL, viewport: { width: 1120, height: 660 }, deviceScaleFactor: 2, locale, timezoneId: "Asia/Seoul" });
    await context.addInitScript((value) => localStorage.setItem("dorack-lang", value), lang);
    // A theme change fades the colors. Without this, a picture can catch them halfway.
    await context.addInitScript(() => addEventListener("DOMContentLoaded", () => {
      document.head.append(Object.assign(document.createElement("style"), { textContent: "* { transition: none !important; }" }));
    }));
    pages[lang] = await context.newPage();
    await call(pages[lang], "post", "/api/auth/login", { username: "admin", password });
  }

  async function call(page, method, path, data) {
    const response = await page.request[method](path, { data, headers: { origin: baseURL } });
    if (!response.ok()) throw new Error(`${path} ${response.status()} ${await response.text()}`);
    return response.json().catch(() => null);
  }

  async function both(name, lang, border, picture) {
    for (const theme of ["light", "dark"]) {
      await pages[lang].evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await pages[lang].waitForTimeout(400);
      await save(`${name}-${lang}-${theme}`, await picture(), border && { light: "#d1d9e0", dark: "#3d444d" }[theme]);
      console.log(`${name}-${lang}-${theme}`);
    }
  }

  for (const { id, type, parentId, tags, ip, probe, softwareProbes } of nodes)
    await call(pages.en, "post", "/api/nodes", { id, type, parentId, name: id, tags, meta: { manual: { ip }, probe, software: Object.keys(softwareProbes ?? {}), softwareProbes } });
  for (const [sourceId, targetId, type] of edges) await call(pages.en, "post", "/api/edges", { sourceId, targetId, type });

  for (const [lang, { title, summary, markdown }] of Object.entries(languages)) {
    const page = pages[lang];
    await page.goto("/?node=pve-01");
    for (const check of ["infra", "proxmox-ve"]) await page.locator(`[data-check="${check}"][data-state="ok"]`).waitFor({ timeout: 90_000 });
    // CPU use is the difference between two checks, so it comes last.
    await page.getByText(/^cpu$/i).first().waitFor({ timeout: 90_000 });
    await page.waitForTimeout(1200);
    await page.locator(".react-flow__controls-fitview").first().click();
    await page.mouse.move(200, 640);
    await page.waitForTimeout(900);
    await both("map", lang, true, () => page.screenshot());

    const { id } = await call(page, "post", "/api/runbooks", { title, summary, markdown, category: "sop", nodeRefs: ["db-01", "nas"] });
    await page.setViewportSize({ width: 960, height: 900 });
    await page.goto("/runbooks/" + id);
    await page.waitForTimeout(1800);
    const heading = await page.getByRole("heading", { name: title, exact: true, level: 1 }).boundingBox();
    const x = Math.round(heading.x) - 26, width = Math.round((960 - x) * 0.752);
    await both("runbook", lang, true, () => page.screenshot({ clip: { x, y: Math.round(heading.y) - 58, width, height: Math.round(width / 1.228) } }));
    await call(page, "delete", "/api/runbooks/" + id);
  }

  for (const host of ["nas", "jellyfin", "immich"]) await fetch(`http://${host}:${STOP}`);
  for (const [lang, page] of Object.entries(pages)) {
    await page.setViewportSize({ width: 1120, height: 660 });
    // The alert is complete once the NAS and the four checks behind it failed.
    for (let left = 60; ; left--) {
      await page.goto("/");
      await page.locator("#alert-bell").click();
      const others = page.locator(".alert-others > button").first();
      if (await others.filter({ hasText: "4" }).waitFor({ timeout: 2500 }).then(() => true, () => false)) {
        await others.click();
        break;
      }
      if (!left) throw new Error("the example outage did not appear as one alert");
    }
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600);
    await both("alerts", lang, false, () => page.locator(".fs-overlay--alerts").screenshot());
  }
  await browser.close();
}
