// Entry points must share the Dorack lockup, offline fonts and the login probe.
// Run with --self-test to verify that deliberate regressions are rejected.
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "../web");
const read = (path) => readFileSync(resolve(web, path), "utf8");

export function checkBranding({ indexHtml, loginTsx, appTsx, logoTsx, themeCss }) {
  const errors = [];
  if (!indexHtml.includes("<title>Dorack · Control Plane</title>")) {
    errors.push("index.html: incorrect product title");
  }
  if (!indexHtml.includes('href="/assets/dorack.svg"')) {
    errors.push("index.html: missing Dorack favicon");
  }
  if (!indexHtml.includes("/src/styles/theme.css") || !indexHtml.includes("getItem('sorack-theme')")) {
    errors.push("index.html: missing first-paint theme or saved preference");
  }
  if (!logoTsx.includes('aria-label="Dorack"')) errors.push("DorackLogo: missing accessible name");
  for (const [file, source] of [["LoginOverlay", loginTsx], ["App", appTsx]]) {
    if (!source.includes("<DorackLogo />") || />\s*(sorack|homelab\.?)\s*</i.test(source)) {
      errors.push(file + ": expected the shared Dorack logo");
    }
  }
  if (!loginTsx.includes('data-testid="login-submit"')) {
    errors.push("LoginOverlay: missing operational login-submit hook");
  }
  if (/fonts\.(googleapis|gstatic)\.com/.test(indexHtml + themeCss)) {
    errors.push("entry: unexpected remote font dependency");
  }
  for (const file of ["PretendardVariable.woff2", "JetBrainsMono-Regular.woff2"]) {
    if (!themeCss.includes("/assets/fonts/" + file)) errors.push("Missing font: " + file);
  }
  return errors;
}

const files = {
  indexHtml: read("index.html"),
  loginTsx: read("src/features/auth/LoginOverlay.tsx"),
  appTsx: read("src/App.tsx"),
  logoTsx: read("src/components/DorackLogo.tsx"),
  themeCss: read("src/styles/theme.css"),
};

const errors = checkBranding(files);
if (errors.length) throw new Error(errors.join("\n"));
for (const font of ["PretendardVariable.woff2", "JetBrainsMono-Regular.woff2"]) {
  const bytes = readFileSync(resolve(web, "public/assets/fonts", font));
  if (bytes.toString("ascii", 0, 4) !== "wOF2" || bytes.readUInt32BE(8) !== bytes.length) {
    throw new Error("Invalid WOFF2 asset: " + font);
  }
}
for (const license of ["Pretendard-LICENSE.txt", "JetBrainsMono-OFL.txt"]) {
  if (!/SIL OPEN FONT LICENSE/i.test(read("public/assets/fonts/" + license))) {
    throw new Error("Missing font license: " + license);
  }
}
if (!read("public/assets/dorack.svg").includes("<svg")) throw new Error("Missing SVG favicon");

if (process.argv.includes("--self-test")) {
  const mutations = [
    ["indexHtml", "Dorack ·", "sorack ·"],
    ["indexHtml", "getItem('sorack-theme')", "getItem('new-theme')"],
    ["indexHtml", "dorack.svg", "missing.svg"],
    ["loginTsx", "<DorackLogo />", "<div>homelab.</div>"],
    ["appTsx", "<DorackLogo />", ""],
    ["logoTsx", 'aria-label="Dorack"', ""],
    ["loginTsx", 'data-testid="login-submit"', ""],
    ["themeCss", "PretendardVariable.woff2", ""],
    ["themeCss", "JetBrainsMono-Regular.woff2", ""],
    ["indexHtml", "</head>", '<link href="https://fonts.googleapis.com/"></head>'],
  ];
  for (const [key, from, to] of mutations) {
    const broken = { ...files, [key]: files[key].replace(from, to) };
    if (!checkBranding(broken).length) throw new Error("Undetected mutation: " + from);
  }
  console.log("ok: all " + mutations.length + " deliberate breakage mutations failed as expected");
}
console.log("ok: Dorack entry branding, saved theme, login hook and local fonts");
