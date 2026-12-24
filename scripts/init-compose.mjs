// Usage: node scripts/init-compose.mjs
// Prepare an installation outside the checkout. Never print or replace secrets.
import { randomBytes } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const dir = resolve(homedir(), ".dorack");
const file = join(dir, "compose.env");

function insideCheckout(path) {
  const rel = relative(checkout, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

function init() {
  if (insideCheckout(dir) || insideCheckout(realpathSync(homedir()))) {
    throw new Error("Choose a home directory outside the checkout.");
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (insideCheckout(realpathSync(dir))) throw new Error("Refusing to store credentials in the checkout.");

  const lines = [
    "# Private installation settings. Keep a secure backup with your database.",
    "POSTGRES_PASSWORD=" + randomBytes(32).toString("hex"),
    "DORACK_AUTH_SECRET=" + randomBytes(48).toString("base64"),
    "DORACK_GIT_TOKEN_KEY=" + randomBytes(32).toString("base64"),
    "DORACK_ADMIN_USERNAME=admin",
    "DORACK_ADMIN_PASSWORD=" + randomBytes(24).toString("base64url"),
    "DORACK_BIND_PORT=18301",
    "DORACK_HEALTH_ENABLED=false",
    "",
    "# Optional HTTPS proxy settings for compose.mcp.yaml. See AI-CONNECTIONS.md.",
    "# DORACK_MCP_UI_ORIGIN=https://dorack.example.com",
    "# DORACK_SUMMARY_HOST=mcp.example.com",
    "# DORACK_SUMMARY_TRUSTED_PROXY_IP=192.0.2.10",
    "",
  ];
  writeFileSync(file, lines.join("\n"), { flag: "wx", mode: 0o600 });
  console.log("Created ~/.dorack/compose.env. Read DORACK_ADMIN_PASSWORD there for the first login.");
}

try {
  init();
} catch (error) {
  console.error(error.code === "EEXIST" ? "Kept the existing ~/.dorack/compose.env. Reuse it to restart." : error.message);
  process.exitCode = 1;
}
