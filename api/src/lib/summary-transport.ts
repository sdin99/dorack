import { createHash, createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import { constants, open } from "node:fs/promises";
import type { RequestListener } from "node:http";
import { createServer, type Server } from "node:https";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { join } from "node:path";
import { createSecureContext } from "node:tls";
import { setTimeout as delay } from "node:timers/promises";
import { env } from "./env.js";
import { TlsHistory, type Chain, type TlsFailure as Failure } from "./summary-tls-notice.js";

const history = new TlsHistory();
let active: Chain | undefined;
let failure: Failure | undefined;
let handler: RequestListener | undefined;
let server: Server | undefined;
let polling: NodeJS.Timeout | undefined;
let expiryTimer: NodeJS.Timeout | undefined;
let checking: Promise<void> | undefined;
const connections = new Set<Duplex>();

function dateFailure(chain: Chain) {
  const now = Date.now();
  return now >= chain.until ? "expired" : now < chain.from ? "early" : undefined;
}

function diagnostic() {
  return failure === "early" || failure === "expired" ? "validity" : failure;
}

export function summaryStatus() {
  if (!env.SUMMARY_REQUESTED) return "off";
  if (!env.SUMMARY_CONFIG_VALID) return "config";
  if (env.SUMMARY_TRANSPORT === "proxy") return "ready";
  if (!active || !server?.listening) return diagnostic() ?? "bind";
  return dateFailure(active) ? "validity" : "ready";
}

// Only exposed to the session-only administration routes.
export function summaryTlsCheck() {
  if (!handler) return undefined;
  return summaryStatus() === "ready" && failure ? diagnostic() : "available";
}

export function summaryTlsDetails() {
  return handler ? history.details(env.SUMMARY_HOST!, active, failure, Date.now()) : null;
}

function disconnect() {
  // Include pending handshakes and keep-alive sockets, not just HTTP requests.
  for (const socket of connections) socket.destroy();
  connections.clear();
}

function closeListener() {
  clearTimeout(expiryTimer);
  active = undefined;
  server?.close();
  server = undefined;
  disconnect();
}

export function stopSummaryTls() {
  handler = undefined;
  clearInterval(polling);
  closeListener();
}

function failed(reason: Failure, checked = false) {
  const fallback = active && !dateFailure(active) && server?.listening;
  if (!fallback) closeListener();
  // Never log native errors (paths, PEM data). Avoid repeating a warning each minute.
  if (failure !== reason) console.warn("[summary]", fallback ? "TLS replacement rejected:" : "external reads disabled:", reason);
  failure = reason;
  history.update(active, failure, Date.now(), checked);
}

async function readPem(dir: string, name: string) {
  const file = await open(join(dir, name), constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > 256 * 1024) throw new Error("Invalid PEM file");
    return await file.readFile();
  } finally {
    await file.close();
  }
}

function validateChain(cert: Buffer, key: Buffer, authority: string) {
  const pem = cert.toString("utf8");
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
  if (!blocks || blocks.length > 16 || blocks.join("").replace(/\s/g, "") !== pem.replace(/\s/g, "")) {
    throw new Error("Invalid chain");
  }
  const chain = blocks.map(block => new X509Certificate(block));
  const leaf = chain[0];
  const name = new URL("https://" + authority).hostname.replace(/^\[|\]$/g, "");
  const match = isIP(name) ? leaf.checkIP(name) :
    leaf.checkHost(name, { subject: "never", partialWildcards: false });
  if (!match || !leaf.checkPrivateKey(createPrivateKey(key))) throw new Error("Mismatched certificate");
  // Check the supplied chain in leaf-first order. The client decides which
  // root to trust, including for a private CA or an explicitly pinned leaf.
  for (let i = 1; i < chain.length; i++) {
    const issuer = chain[i], child = chain[i - 1];
    if (!issuer.ca || !child.checkIssued(issuer) || !child.verify(issuer.publicKey)) {
      throw new Error("Invalid issuer");
    }
  }
  return {
    digest: createHash("sha256").update(cert).digest("hex"),
    from: Math.max(...chain.map(c => c.validFromDate.getTime())),
    until: Math.min(...chain.map(c => c.validToDate.getTime())),
  };
}

function expireWhenDue() {
  if (!active) return;
  const invalid = dateFailure(active);
  if (invalid) return failed(invalid);
  expiryTimer = setTimeout(expireWhenDue, Math.min(active.until - Date.now(), 2_147_483_647)).unref();
}

async function readPair() {
  const dir = env.SUMMARY_TLS_DIR!;
  const [cert, key] = await Promise.all([readPem(dir, "fullchain.pem"), readPem(dir, "privkey.pem")]);
  return { cert, key };
}

async function inspectPair(): Promise<Failure | undefined> {
  let stage: Failure = "files";
  try {
    const { cert, key } = await readPair();
    stage = "certificate";
    const chain = validateChain(cert, key, env.SUMMARY_HOST!);
    const invalid = dateFailure(chain);
    if (invalid) return invalid;
    if (active?.digest === chain.digest && server?.listening) return;

    // Reopen both paths in case a directory/symlink was replaced between reads.
    stage = "files";
    const next = await readPair();
    if (!cert.equals(next.cert) || !key.equals(next.key)) return "files";
    if (!handler) return;
    stage = "certificate";
    const options = {
      cert, key, minVersion: "TLSv1.2" as const,
      sessionIdContext: randomBytes(16).toString("hex"), ticketKeys: randomBytes(48),
    };
    if (server?.listening) {
      // Preflight OpenSSL before touching the live listener. A fresh context
      // and ticket keys prevent sessions from outliving this certificate.
      createSecureContext(options);
      const issue = dateFailure(chain);
      if (issue) return issue;
      server.setSecureContext(options);
      disconnect();
    } else {
      const listener = createServer(options, handler);
      server = listener;
      listener.on("connection", socket => {
        connections.add(socket);
        socket.once("close", () => connections.delete(socket));
      });
      stage = "bind";
      await new Promise<void>((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(env.SUMMARY_TLS_PORT, env.SUMMARY_TLS_BIND, () => {
          listener.off("error", reject);
          listener.on("error", () => {
            if (server === listener) {
              closeListener();
              failed("bind");
            }
          });
          resolve();
        });
      });
      if (server !== listener) {
        listener.close();
        return;
      }
    }
    const issue = dateFailure(chain);
    if (issue) {
      closeListener();
      return issue;
    }
    active = chain;
    clearTimeout(expiryTimer);
    expireWhenDue();
  } catch {
    return stage;
  }
}

async function reload() {
  let error = await inspectPair();
  if (handler && error && error !== "bind") {
    await delay(300);
    error = await inspectPair();
  }
  if (!handler) return;
  if (error) return failed(error, true);
  if (failure) console.info("[summary] TLS certificate check recovered");
  failure = undefined;
  history.update(active, failure, Date.now(), true);
}

export function recheckSummaryTls() {
  if (!handler) return;
  return checking ??= reload().finally(() => { checking = undefined; });
}

// Poll independently of the current listener, including after expiry or a failed bind.
export async function startSummaryTls(requestHandler: RequestListener) {
  if (!env.SUMMARY_REQUESTED || !env.SUMMARY_CONFIG_VALID || env.SUMMARY_TRANSPORT !== "direct") return;
  handler = requestHandler;
  polling = setInterval(recheckSummaryTls, 60_000).unref();
  await recheckSummaryTls();
}
