import { createPrivateKey, X509Certificate } from "node:crypto";
import { constants, open } from "node:fs/promises";
import type { RequestListener } from "node:http";
import { createServer, type Server } from "node:https";
import { isIP } from "node:net";
import { join } from "node:path";
import { env } from "./env.js";

type Failure = "config" | "files" | "certificate" | "bind" | "validity";
let failure: Failure | undefined = env.SUMMARY_CONFIG_VALID ? undefined : "config";
let server: Server | undefined;
let expiryTimer: NodeJS.Timeout | undefined;
let validFrom = 0;
let validUntil = 0;

export function summaryStatus() {
  if (!env.SUMMARY_REQUESTED) return "off";
  if (failure) return failure;
  if (env.SUMMARY_TRANSPORT === "proxy") return "ready";
  if (!server?.listening) return "bind";
  const now = Date.now();
  return now >= validFrom && now < validUntil ? "ready" : "validity";
}

export function stopSummaryTls() {
  clearTimeout(expiryTimer);
  if (server?.listening) server.close();
  server?.closeAllConnections();
  server = undefined;
}

function disable(reason: Failure) {
  failure = reason;
  stopSummaryTls();
  // Native errors can include private paths and certificate details.
  console.warn("[summary] external reads disabled:", reason);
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
    from: Math.max(...chain.map(c => c.validFromDate.getTime())),
    until: Math.min(...chain.map(c => c.validToDate.getTime())),
  };
}

function expireWhenDue() {
  const remaining = validUntil - Date.now();
  if (remaining <= 0) return disable("validity");
  expiryTimer = setTimeout(expireWhenDue, Math.min(remaining, 2_147_483_647)).unref();
}

// One extra listener only. Its handler must not include management routes.
export async function startSummaryTls(handler: RequestListener) {
  if (!env.SUMMARY_REQUESTED) return;
  if (!env.SUMMARY_CONFIG_VALID) return disable("config");
  if (env.SUMMARY_TRANSPORT !== "direct") return;

  let stage: Failure = "files";
  try {
    const dir = env.SUMMARY_TLS_DIR!;
    const [cert, key] = await Promise.all([readPem(dir, "fullchain.pem"), readPem(dir, "privkey.pem")]);
    stage = "certificate";
    const { from, until } = validateChain(cert, key, env.SUMMARY_HOST!);
    const now = Date.now();
    if (!(from <= now && now < until)) return disable("validity");
    validFrom = from;
    validUntil = until;
    const listener = createServer({ cert, key, minVersion: "TLSv1.2" }, handler);
    server = listener;
    stage = "bind";
    await new Promise<void>((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(env.SUMMARY_TLS_PORT, env.SUMMARY_TLS_BIND, () => {
        listener.off("error", reject);
        listener.on("error", () => disable("bind"));
        resolve();
      });
    });
    expireWhenDue();
  } catch {
    disable(stage);
  }
}
