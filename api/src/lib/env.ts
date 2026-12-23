import { validMultiplier } from "../health/current.js";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import { proxyList } from "./client-address.js";

// A dedicated HTTPS authority (Host, optionally with port), never a URL,
// wildcard or list. Reject invalid configuration without opening the endpoint.
function summaryHost(value: string | undefined) {
  const host = value?.trim().toLowerCase();
  if (!host || !/^[a-z0-9.:\[\]-]+$/.test(host)) return undefined;
  try {
    const url = new URL("https://" + host);
    if (url.host !== host && url.host + ":443" !== host) return undefined;
    if (url.port === "0" || url.hostname.length > 253) return undefined;
    if (!url.hostname.startsWith("[") && url.hostname.split(".").some(
      label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
    )) return undefined;
    return url.host;
  } catch { return undefined; }
}

// Installations from before the rename used SORACK_ names. Ignoring them would
// generate new keys and make stored tokens unreadable, so stop before touching
// the database. Remove once those installations have moved.
const renamed = Object.keys(process.env).filter(name =>
  /^SORACK_(ADMIN|ALLOWED|AUTH|COOKIE|GIT|HEALTH|MCP|PG|PROXMOX|RUNBOOKS|STATIC|SUMMARY)_/.test(name)).sort();
if (renamed.length) {
  throw new Error("Rename these settings and keep their values: " +
    renamed.map(name => name + " -> " + name.replace("SORACK_", "DORACK_")).join(", "));
}

const summaryAuthority = summaryHost(process.env.DORACK_SUMMARY_HOST);
const summaryPeer = process.env.DORACK_SUMMARY_TRUSTED_PROXY_IP?.trim();
const summaryMode = process.env.DORACK_SUMMARY_TRANSPORT?.trim() ?? "proxy";
const tlsDir = process.env.DORACK_SUMMARY_TLS_DIR?.trim();
const tlsBind = process.env.DORACK_SUMMARY_TLS_BIND?.trim() ?? "127.0.0.1";
const tlsPort = process.env.DORACK_SUMMARY_TLS_PORT?.trim() ?? "8443";
const port = Number(process.env.PORT ?? 3001);
const validTransport = summaryMode === "direct"
  ? !summaryPeer && !!tlsDir && isAbsolute(tlsDir) && !!isIP(tlsBind) &&
    /^[1-9]\d{0,4}$/.test(tlsPort) && Number(tlsPort) <= 65535 && Number(tlsPort) !== port
  : summaryMode === "proxy" && !!summaryPeer && !!isIP(summaryPeer) &&
    !tlsDir && !process.env.DORACK_SUMMARY_TLS_BIND && !process.env.DORACK_SUMMARY_TLS_PORT;

// Centralized env access. Throws early if a required var is missing.
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env: ${name}`);
  return v;
}

// AUTH_SECRET is the pepper mixed into session-token and API-key hashes
// (lib/session.ts, lib/api-key.ts). We don't force it (keeps first-run
// friction low for self-hosters), but a missing secret means a fresh random
// one each boot, so neither sessions nor API keys survive a restart. The
// warning used to name sessions only; a script's key failing with 401 after
// a routine restart is the more expensive surprise. Never ship a hardcoded
// default.
function configuredSecret(value: string | undefined) {
  // Compare with both published examples, including older installs. Preserve
  // the exact bytes of a real secret so existing sessions survive upgrades.
  switch (value?.trim()) {
    case undefined:
    case "":
    case "replace-with-random-base64-secret":
    case "change-me-random-secret":
      return undefined;
    default:
      return value;
  }
}

const persistentSecret = configuredSecret(process.env.DORACK_AUTH_SECRET);
function authSecret(): string {
  if (persistentSecret) return persistentSecret;
  // eslint-disable-next-line no-console
  console.warn(
    "[auth] DORACK_AUTH_SECRET missing or a placeholder — external reads disabled. Generated a random value. " +
      "Sessions and API keys will stop working on restart. " +
      "Set DORACK_AUTH_SECRET before creating API keys.",
  );
  return randomBytes(32).toString("base64");
}

// AES-256-GCM key for PATs stored in docs.git_config. Same model as
// AUTH_SECRET — missing → random + warn, but the consequence is that
// stored tokens become unreadable on restart and the user re-enters the
// PAT in Settings. 32 bytes base64 (`openssl rand -base64 32`).
function gitTokenKey(): string {
  const v = process.env.DORACK_GIT_TOKEN_KEY;
  if (v) {
    if (Buffer.from(v, "base64").length !== 32) {
      throw new Error(
        "DORACK_GIT_TOKEN_KEY must be 32 bytes base64 — " +
          "generate with `openssl rand -base64 32`.",
      );
    }
    return v;
  }
  // eslint-disable-next-line no-console
  console.warn(
    "[git] DORACK_GIT_TOKEN_KEY not set — generated a random key. " +
      "Stored PATs become unreadable on restart. " +
      "Set DORACK_GIT_TOKEN_KEY (`openssl rand -base64 32`) to persist.",
  );
  return randomBytes(32).toString("base64");
}

const freshnessMultiplier = Number(process.env.DORACK_HEALTH_FRESHNESS_MULTIPLIER ?? 2);
if (!validMultiplier(freshnessMultiplier)) throw new Error("DORACK_HEALTH_FRESHNESS_MULTIPLIER must be an integer from 2 to 10");

export const env = {
  HEALTH_FRESHNESS_MULTIPLIER: freshnessMultiplier,
  PORT: port,
  POSTGRES_HOST: process.env.POSTGRES_HOST ?? "dorack-postgres.dorack.svc.cluster.local",
  POSTGRES_PORT: Number(process.env.POSTGRES_PORT ?? 5432),
  POSTGRES_DB: process.env.POSTGRES_DB ?? "dorack",
  POSTGRES_USERNAME: required("POSTGRES_USERNAME"),
  POSTGRES_PASSWORD: required("POSTGRES_PASSWORD"),

  // ── auth ──
  AUTH_SECRET: authSecret(),
  AUTH_SECRET_SET: !!persistentSecret,
  // Proxies whose X-Forwarded-For counts when sign-in attempts are limited.
  TRUSTED_PROXIES: proxyList(process.env.DORACK_TRUSTED_PROXIES),
  SUMMARY_REQUESTED: process.env.DORACK_SUMMARY_API_ENABLED === "true",
  SUMMARY_CONFIG_VALID: !!summaryAuthority && validTransport && !!persistentSecret,
  SUMMARY_TRANSPORT: summaryMode,
  SUMMARY_TLS_DIR: tlsDir,
  SUMMARY_TLS_BIND: tlsBind,
  SUMMARY_TLS_PORT: Number(tlsPort),
  SUMMARY_HOST: summaryAuthority,
  SUMMARY_TRUSTED_PROXY_IP: summaryPeer,
  GIT_TOKEN_KEY: gitTokenKey(),
  ADMIN_USERNAME: process.env.DORACK_ADMIN_USERNAME ?? "admin",
  ADMIN_PASSWORD: process.env.DORACK_ADMIN_PASSWORD, // optional → bootstrap generates
  COOKIE_SECURE: (process.env.DORACK_COOKIE_SECURE ?? "true") !== "false",

  // ── health collector ── (all optional; degrade gracefully)
  HEALTH_ENABLED: (process.env.DORACK_HEALTH_ENABLED ?? "true") !== "false",
  HEALTH_INTERVAL_MS: Number(process.env.DORACK_HEALTH_INTERVAL_MS ?? 30_000),
  HEALTH_TIMEOUT_MS: Number(process.env.DORACK_HEALTH_TIMEOUT_MS ?? 5_000),

  // ── runbooks ── file is the source of truth for content, DB is meta cache.
  // Created at startup if absent. Override per deployment (k8s PV mount,
  // docker -v, or local dir bind).
  RUNBOOKS_DIR: process.env.DORACK_RUNBOOKS_DIR ?? "/runbooks",

  // ── static web bundle ── set only in the packaged image, where the built
  // `web/dist` is copied next to the api. Unset in dev: Vite serves the
  // frontend on :5173 and proxies /api here, so the api must NOT also try to
  // serve a (nonexistent) bundle. Path is relative to the process cwd.
  STATIC_DIR: process.env.DORACK_STATIC_DIR, // e.g. "./public"
};

export const DATABASE_URL = `postgres://${env.POSTGRES_USERNAME}:${encodeURIComponent(
  env.POSTGRES_PASSWORD,
)}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${env.POSTGRES_DB}`;
