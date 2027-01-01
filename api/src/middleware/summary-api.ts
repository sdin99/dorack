import { TLSSocket } from "node:tls";
import type { IncomingMessage } from "node:http";
import type { MiddlewareHandler } from "hono";
import { db } from "../db/index.js";
import { anyToken, tokenAddress } from "../lib/ai-token.js";
import { clientAddress, plainAddress as address } from "../lib/client-address.js";
import { env } from "../lib/env.js";
import { summaryState } from "../lib/summary-control.js";
import { summaryStatus } from "../lib/summary-transport.js";
import { SUMMARY_PREFIX } from "../lib/summary-access.js";
import { externalSummary, recordDenial } from "../lib/summary-reads.js";
import { remoteMcp, remotePaths, tokenMcp } from "../routes/remote-mcp.js";

const path = "/api/v1/status-summary";
const bearer = new RegExp("^Bearer (" + SUMMARY_PREFIX + "[A-Za-z0-9_-]{43})$");
const errors = {
  400: "invalid_request", 401: "unauthorized", 403: "forbidden", 404: "not_found",
  429: "rate_limited", 503: "unavailable",
} as const;

// Trust only the socket peer. A configured TLS terminator must replace
// both forwarding headers with single values, never append to client input.
function source(req: IncomingMessage) {
  const peer = address(req.socket.remoteAddress);
  if (!peer) return null;
  if (env.SUMMARY_TRANSPORT === "direct") {
    return req.socket instanceof TLSSocket && req.socket.encrypted ? peer : null;
  }
  if (peer !== address(env.SUMMARY_TRUSTED_PROXY_IP) || req.headers["x-forwarded-proto"] !== "https" ||
      req.headersDistinct["x-forwarded-proto"]?.length !== 1 ||
      req.headersDistinct["x-forwarded-for"]?.length !== 1) return null;
  const ip = req.headers["x-forwarded-for"];
  return typeof ip === "string" ? address(ip) : null;
}

// Pre-authentication load shedding per process, independent of the shared
// PostgreSQL key quota. Keep at most one minute of accepted socket sources.
function shed(perSource: number, perProcess: number) {
  const ingress: { at: number; source: string }[] = [];
  return (ip: string) => {
    const now = performance.now();
    while (ingress.length && ingress[0].at <= now - 60_000) ingress.shift();
    const bucket = ingress.filter(v => v.source === ip);
    const oldest = bucket.length >= perSource ? bucket[0] : ingress.length >= perProcess ? ingress[0] : null;
    if (oldest) return Math.ceil((oldest.at + 60_000 - now) / 1000);
    ingress.push({ at: now, source: ip });
    return 0;
  };
}
const throttle = shed(60, 300);
// Behind a proxy that nobody listed, all apps together are one source.
const tokenThrottle = shed(300, 600);

// This namespace terminates before CORS, logging, session auth and all
// general API routes. Check the wire method even when Hono maps HEAD to GET.
export const summaryApi: MiddlewareHandler = async (c, next) => {
  const req: IncomingMessage = c.env.incoming;
  const https = req.socket instanceof TLSSocket && req.socket.encrypted;
  // The proxy must preserve Host. Never route the summary authority to
  // the UI, session endpoints, general API or static file fallback.
  const host = c.req.header("host")?.toLowerCase() ?? "";
  // Proxy mode owns the whole hostname. A direct listener may share the
  // name with management on another port, but can never fall through to it.
  const reserved = !!env.SUMMARY_HOST && host.replace(/:\d*$/, "").replace(/\.$/, "") ===
    env.SUMMARY_HOST.replace(/:\d+$/, "");
  const dedicated = reserved && host.replace(/:443$/, "") === env.SUMMARY_HOST;
  // A bare Host on the HTTP socket means port 80, not the default TLS
  // port 443. Keep that management route available on single-host installs.
  const isolated = https || (env.SUMMARY_TRANSPORT === "direct" ? dedicated && /:\d+$/.test(host) : reserved);
  const byToken = !isolated && c.req.path === "/mcp";
  if (!isolated && !remotePaths.has(c.req.path) &&
      c.req.path !== "/api/v1" && !c.req.path.startsWith("/api/v1/")) return next();
  c.header("Cache-Control", "no-store");
  function reject(status: keyof typeof errors, retryAfter?: number) {
    if (status === 401) c.header("WWW-Authenticate", "Bearer");
    if (status === 429) c.header("Retry-After", String(retryAfter));
    return c.json({ error: errors[status] }, status);
  }

  try {
    if (byToken) {
      const { host: hosts, authorization } = req.headersDistinct;
      if (!tokenAddress(host) || hosts?.length !== 1 || (authorization?.length ?? 0) > 1) return reject(404);
      const peer = req.socket.remoteAddress, forwarded = c.req.header("x-forwarded-for"), ip = clientAddress(peer, forwarded, env.TRUSTED_PROXIES);
      const wait = tokenThrottle(ip);
      if (wait) return reject(429, wait);
      if (!await anyToken()) return reject(404);
      // Whoever is behind a proxy that nobody listed stays unknown.
      return await tokenMcp(c, forwarded && ip === address(peer) ? null : ip);
    }
    if (summaryStatus() !== "ready" || !dedicated) return reject(404);
    if (remotePaths.has(c.req.path)) {
      const ip = source(req);
      if (!ip || req.headersDistinct.host?.length !== 1 || req.url?.split("?")[0] !== c.req.path ||
          (req.headersDistinct.authorization?.length ?? 0) > 1 ||
          (req.headersDistinct.origin?.length ?? 0) > 1) return reject(404);
      const wait = throttle(ip);
      if (wait) return reject(429, wait);
      return remoteMcp(c, ip);
    }
    if (c.req.path !== path) return reject(404);
    const ip = source(req);
    if (!ip || req.headersDistinct.host?.length !== 1 || req.url?.split("?")[0] !== path) return reject(404);
    if (req.method !== "GET") {
      c.header("Allow", "GET");
      return c.body(null, 405);
    }
    const wait = throttle(ip);
    if (wait) return reject(429, wait);
    const control = await summaryState();
    if (control.paused) return reject(404);

    const headers = req.headers;
    if (req.url.includes("?") || headers["transfer-encoding"] !== undefined ||
        (headers["content-length"] !== undefined && headers["content-length"] !== "0") ||
        ["x-http-method-override", "x-http-method", "x-method-override"].some(h => headers[h] !== undefined)) {
      await recordDenial(db, "invalid");
      return reject(400);
    }
    const token = bearer.exec(headers.authorization ?? "")?.[1];
    if (!token || req.headersDistinct.authorization?.length !== 1 ||
        headers.cookie !== undefined || headers["proxy-authorization"] !== undefined ||
        headers["x-api-key"] !== undefined || headers.origin !== undefined) {
      await recordDenial(db, "unauthorized");
      return reject(401);
    }
    const result = await externalSummary(token, control.revision);
    if (result.status === 200) return summaryStatus() === "ready" ? c.json(result.summary) : reject(404);
    return result.status === 429 ? reject(429, result.retryAfter) : reject(result.status);
  } catch {
    // A failed reservation or audit commit must never release data. Avoid
    // the framework's default error logger, which can include SQL parameters.
    return reject(503);
  }
};
