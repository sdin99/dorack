// Verifies that user-facing entry surfaces (HTML <title>, LoginOverlay, and
// App topbar) carry the unified "sorack" product brand rather than the
// pre-rename "homelab." label, while keeping the login-submit operational
// probe hook intact.
//
// Run:
//   node scripts/test-web-branding.mjs
//   node scripts/test-web-branding.mjs --self-test

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function checkBranding({ indexHtml, loginTsx, appTsx }) {
  const errors = [];

  if (!/<title>\s*sorack\s*·\s*control plane\s*<\/title>/.test(indexHtml)) {
    errors.push('web/index.html: <title> must be "sorack · control plane"');
  }
  if (/homelab\s*·\s*control plane/i.test(indexHtml)) {
    errors.push('web/index.html: legacy "homelab · control plane" title remains');
  }

  if (!/<div className="login-brand-name">sorack<\/div>/.test(loginTsx)) {
    errors.push('LoginOverlay.tsx: .login-brand-name must render "sorack"');
  }
  if (/login-brand-name">\s*homelab\.?\s*</i.test(loginTsx)) {
    errors.push('LoginOverlay.tsx: legacy "homelab." brand label remains');
  }
  if (!/data-testid="login-submit"/.test(loginTsx)) {
    errors.push('LoginOverlay.tsx: operational contract data-testid="login-submit" is missing');
  }

  if (!/<div className="topbar-brand-name">sorack<\/div>/.test(appTsx)) {
    errors.push('App.tsx: .topbar-brand-name must render "sorack"');
  }

  return errors;
}

const files = {
  indexHtml: readFileSync(resolve(root, "web/index.html"), "utf8"),
  loginTsx: readFileSync(resolve(root, "web/src/features/auth/LoginOverlay.tsx"), "utf8"),
  appTsx: readFileSync(resolve(root, "web/src/App.tsx"), "utf8"),
};

if (process.argv.includes("--self-test")) {
  const mutations = [
    {
      name: "legacy index.html <title>",
      input: { ...files, indexHtml: files.indexHtml.replace("sorack · control plane", "homelab · control plane") },
    },
    {
      name: "legacy LoginOverlay brand",
      input: { ...files, loginTsx: files.loginTsx.replace('login-brand-name">sorack<', 'login-brand-name">homelab.<') },
    },
    {
      name: "dropped login-submit testid",
      input: { ...files, loginTsx: files.loginTsx.replace('data-testid="login-submit"', 'data-testid="broken"') },
    },
  ];

  for (const m of mutations) {
    const errs = checkBranding(m.input);
    if (errs.length === 0) {
      console.error(`FAIL [self-test]: mutation "${m.name}" was not caught`);
      process.exit(1);
    }
    console.log(`  [mutation caught] ${m.name} -> ${errs[0]}`);
  }
  console.log(`ok: all ${mutations.length} deliberate breakage mutations failed as expected`);
}

const realErrors = checkBranding(files);
if (realErrors.length > 0) {
  for (const err of realErrors) console.error(`FAIL: ${err}`);
  process.exit(1);
}
console.log("ok: web entry branding unified to sorack");
