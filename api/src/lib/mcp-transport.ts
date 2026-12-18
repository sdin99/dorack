// No production startup hook. Only the isolated lab creates this loopback
// listener, with ephemeral material and a dedicated directly signing CA.
import { createHash, createPrivateKey, X509Certificate } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { Duplex } from "node:stream";
import { TLSSocket } from "node:tls";
import { mcpSummary, type McpPeer } from "./mcp-reads.js";
import { issueMcpSession } from "./mcp-session.js";

type Identity = {
  hostname: string;
  cert: string;
  key: string;
  clientCa: string;
};

const base = "/internal/mcp/v1/";
const sessionPath = base + "session";
const summaryPath = base + "status-summary";
const allowedHeaders = new Set(["host", "authorization", "accept", "user-agent", "connection", "content-length"]);
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const live = (x: X509Certificate) => x.validFromDate.getTime() <= Date.now() && Date.now() < x.validToDate.getTime();
const purpose = (x: X509Certificate, role: "server" | "client") =>
  !x.ca && x.keyUsage?.length === 1 && x.keyUsage[0] === "1.3.6.1.5.5.7.3." + (role === "server" ? "1" : "2");

function reply(res: ServerResponse, status: number, payload?: object) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "Cache-Control": "no-store", "Connection": "close",
    "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(payload ?? { error: "unavailable" }));
}

function validRequest(req: IncomingMessage, authority: string) {
  if (req.httpVersion !== "1.1" || req.headers.host !== authority ||
      (req.headers["content-length"] !== undefined && req.headers["content-length"] !== "0")) return false;
  return Object.entries(req.headersDistinct).every(([k, v]) => allowedHeaders.has(k) && v?.length === 1);
}

export async function listenMcp(identity: Identity) {
  const { hostname, cert, key, clientCa } = identity;
  const leaf = new X509Certificate(cert);
  const ca = new X509Certificate(clientCa);
  if (!/^[a-z0-9.-]+$/.test(hostname) || !leaf.checkHost(hostname, { subject: "never", wildcards: false }) ||
      !purpose(leaf, "server") || !leaf.checkPrivateKey(createPrivateKey(key)) ||
      !ca.ca || !live(ca) || !live(leaf)) throw new Error("Invalid MCP identity");

  let open = true;
  let port = 0;
  const sockets = new Set<Duplex>();
  const arrivals: number[] = [];
  const server = createServer({
    cert: leaf.toString(), key, ca: ca.toString(), requestCert: true, rejectUnauthorized: true,
    minVersion: "TLSv1.3", handshakeTimeout: 5000, maxHeaderSize: 4096,
    headersTimeout: 5000, requestTimeout: 10000,
  }, (req, res) => {
    void handle(req, res).catch(() => {
      // Do not emit driver diagnostics, raw HTTP or credentials.
      if (res.headersSent) res.destroy();
      else reply(res, 503);
    });
  });
  server.maxConnections = 64;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(15000, socket => socket.destroy());
  server.on("connection", socket => {
    const now = performance.now();
    while (arrivals.length && arrivals[0] <= now - 60_000) arrivals.shift();
    if (!open || arrivals.length >= 300) return socket.destroy();
    arrivals.push(now);
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("clientError", (_err, socket) => socket.destroy());
  server.on("checkContinue", (_req, res) => reply(res, 400));
  server.on("checkExpectation", (_req, res) => reply(res, 400));
  server.on("upgrade", (_req, socket) => socket.destroy());
  server.on("connect", (_req, socket) => socket.destroy());

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const socket = req.socket;
    if (!(socket instanceof TLSSocket) || !socket.authorized || socket.isSessionReused() ||
        socket.servername !== hostname || !validRequest(req, hostname + ":" + port)) return reply(res, 403);
    const x = socket.getPeerX509Certificate();
    if (!x || !purpose(x, "client") || !x.checkIssued(ca) || !x.verify(ca.publicKey)) return reply(res, 403);
    const peer: McpPeer = {
      peerHash: digest(x.publicKey.export({ format: "der", type: "spki" })),
      leafHash: digest(x.raw),
      expiresAtMs: Math.min(...[x, ca, leaf].map(c => c.validToDate.getTime())),
      isOpen: () => open && !socket.destroyed && !res.destroyed && live(x) && live(ca) && live(leaf),
    };
    if (!peer.isOpen()) return reply(res, 403);
    if (req.url === sessionPath && req.method === "POST" && req.headers.authorization === undefined) {
      const result = await issueMcpSession(peer);
      if (!peer.isOpen()) return res.destroy();
      return reply(res, result.status, result.status === 200 ? result.session : undefined);
    }
    if (req.url !== summaryPath || req.method !== "GET") return reply(res, 404);
    const token = /^Bearer (dorack_mcp_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!token) return reply(res, 403);
    const result = await mcpSummary({ ...peer, token });
    if (!peer.isOpen()) return res.destroy();
    return reply(res, result.status, "summary" in result ? result.summary : undefined);
  }

  // Replacing the server identity or trust root requires closing the old
  // instance, including handshakes and any requests waiting on PostgreSQL.
  let closing: Promise<void> | undefined;
  function close() {
    if (!closing) {
      open = false;
      closing = new Promise<void>(resolve => server.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
    }
    return closing;
  }
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      server.on("error", () => { void close(); });
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await close();
    throw new Error("Missing MCP socket");
  }
  port = address.port;
  return { port, close };
}
