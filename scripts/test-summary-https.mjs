// Test fixture only. Run from test-external-summary.mjs in the same
// disposable container. No host ports, external DNS or OS trust changes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, request, Agent } from "node:https";
import { request as forward } from "node:http";
import { once } from "node:events";

const host = "summary.example.com";
const endpoint = "/api/v1/status-summary";

export async function checkHttps({ key, summary, pause, resume }) {
  const ca = readFileSync(new URL("./cert.pem", import.meta.url));
  const tls = { key: readFileSync(new URL("./key.pem", import.meta.url)), cert: ca };
  let connected = true;
  const log = [];
  const server = createServer(tls, (req, res) => {
    res.on("finish", () => log.push({ status: res.statusCode }));
    res.setHeader("Cache-Control", "no-store");
    if (!connected || req.headers.host !== host || req.url.split("?")[0] !== endpoint) {
      res.writeHead(404).end();
      return;
    }
    // Preserve duplicate authorization fields and mixed credentials so
    // the application sees what was received. Replace forwarding data.
    const headers = { host, "x-forwarded-for": req.socket.remoteAddress, "x-forwarded-proto": "https" };
    for (const h of ["authorization", "cookie", "origin", "proxy-authorization", "x-api-key",
      "x-http-method-override", "content-length", "transfer-encoding"]) {
      if (req.headersDistinct[h]) headers[h] = req.headersDistinct[h];
    }
    const upstream = forward({ hostname: "127.0.0.1", port: 3001, path: req.url,
      method: req.method, headers }, r => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    upstream.on("error", () => res.writeHead(503).end());
    req.pipe(upstream);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const agent = new Agent({ keepAlive: true });
  const auth = "Bearer " + key;
  function send({ path = endpoint, method = "GET", headers, servername = host, trust = ca,
    pool = agent, withKey = true } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port: server.address().port, servername, ca: trust,
        agent: pool, method, path, headers: { host, ...(withKey ? { authorization: auth } : {}), ...headers } },
      res => {
        let data = "";
        res.on("data", chunk => { data += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, data, headers: res.headers, reused: req.reusedSocket }));
      });
      req.on("error", reject);
      req.end();
    });
  }
  async function check(status, options) {
    const result = await send(options);
    assert.equal(result.status, status);
    assert.equal(result.headers["cache-control"], "no-store");
    if (status === 200) assert.deepEqual(JSON.parse(result.data), summary);
    if (status === 401) assert.equal(result.headers["www-authenticate"], "Bearer");
    if (status === 405) assert.equal(result.headers.allow, "GET");
    if (status === 429) assert.ok(Number(result.headers["retry-after"]) > 0);
    return result;
  }

  try {
    await assert.rejects(send({ trust: [], pool: false, withKey: false }), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
    await assert.rejects(send({ servername: "other.example.com", pool: false, withKey: false }),
      { code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    assert.equal(log.length, 0);
    await check(404, { path: "/api/inventory" });
    await check(404, { headers: { host: "other.example.com" } });
    await check(401, { withKey: false });
    await check(401, { headers: { authorization: [auth, auth] } });
    await check(401, { headers: { cookie: "test=private-cookie-fixture" } });
    await check(400, { path: endpoint + "?q=private-query-fixture" });
    await check(405, { method: "HEAD" });
    await check(200, { headers: { "x-forwarded-proto": "http", "x-forwarded-for": "192.0.2.20" } });
    await pause();
    assert.ok((await check(404)).reused);
    await check(404, { pool: false });
    await resume();
    await check(200);
    connected = false;
    assert.ok((await check(404)).reused);
    await check(404, { pool: false });
    connected = true;
    for (let i = 0; i < 4; ++i) await check(200);
    await check(429);
    assert.ok(log.length > 0 && log.every(row => Object.keys(row).join() === "status"));
    console.log("ok: temporary HTTPS, certificate trust and name, host, auth, limits, new and pooled connections");
  } finally {
    agent.destroy();
    server.close();
    server.closeAllConnections();
  }
}
