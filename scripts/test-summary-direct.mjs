// Loaded by test-external-summary.mjs only in a disposable, unpublished
// container. The TLS endpoint below is the application's own listener.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { Agent, request } from "node:https";

const name = "summary.example.com";
const authority = name + ":8443";
const path = "/api/v1/status-summary";
const tlsPort = 3443;
const fixtures = "/test-input";
const ca = readFileSync(fixtures + "/direct/fullchain.pem");

export async function checkDirect({ start, call, cookie, id, key, summary }) {
  const port = 3010;
  const adminHost = name + ":" + port;
  const authorization = "Bearer " + key;
  const agent = new Agent({ keepAlive: true });
  const config = {
    DORACK_SUMMARY_TRANSPORT: "direct", DORACK_SUMMARY_TLS_PORT: String(tlsPort),
    DORACK_SUMMARY_TLS_DIR: fixtures + "/direct",
  };
  const launch = (extra = {}, host = authority, enabled = true) =>
    start(port, enabled, "", undefined, host, { ...config, ...extra });

  async function stop(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }

  async function manage(suffix = "", data, status = 200) {
    const response = await call({ port, path: "/api/summary-keys" + suffix, forward: false,
      method: data ? "POST" : "GET", body: JSON.stringify(data), headers: {
        cookie, host: adminHost, origin: "http://" + adminHost, "x-dorack-ui": "summary-keys",
        "content-type": "application/json",
      } });
    assert.equal(response.status, status, "administration " + suffix);
    return { ...response, json: JSON.parse(response.data) };
  }

  function send({ headers, target = path, method = "GET", pool = agent, clientCA = ca,
    servername = name, withKey = true } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port: tlsPort, servername, ca: clientCA,
        agent: pool, method, path: target,
        headers: { host: authority, ...(withKey ? { authorization } : {}), ...headers } }, res => {
        let data = "";
        res.on("data", chunk => { data += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, data, reused: req.reusedSocket }));
      });
      req.setTimeout(5000, () => req.destroy(new Error("HTTPS test timed out")));
      req.on("error", reject);
      req.end();
    });
  }

  async function check(status, options) {
    const result = await send(options);
    assert.equal(result.status, status, "direct HTTPS " + (options?.target ?? path));
    assert.equal(result.headers["cache-control"], "no-store");
    assert.equal(result.headers["x-content-type-options"], "nosniff");
    assert.equal(result.headers["access-control-allow-origin"], undefined);
    assert.equal(result.headers["set-cookie"], undefined);
    if (status === 200) assert.deepEqual(JSON.parse(result.data), summary);
    if (status === 404) assert.deepEqual(JSON.parse(result.data), { error: "not_found" });
    if (status === 401) assert.equal(result.headers["www-authenticate"], "Bearer");
    if (status === 405) assert.equal(result.headers.allow, "GET");
    return result;
  }

  // A failed TLS start must leave management working without accepting
  // summary traffic on HTTP, even with apparently valid proxy headers.
  async function httpIsolation(summaryHost = authority) {
    assert.equal((await call({ port, forward: false, path: "/api/health", headers: { host: adminHost } })).status, 200);
    for (const host of [authority, adminHost]) {
      assert.equal((await call({ port, headers: { host, authorization } })).status, 404);
    }
    assert.equal((await call({ port, path: "/api/health", headers: { host: summaryHost } })).status, 404);
  }
  async function unavailable(error, extra, host, enabled) {
    const child = await launch(extra, host, enabled);
    try {
      const { headers } = await manage();
      assert.equal(headers["x-dorack-summary-enabled"], "false");
      assert.equal(headers["x-dorack-summary-error"], error);
      if (!error || error === "config") assert.equal((await manage("/tls-notice")).json, null);
      if (!error || error === "config") await manage("/tls-recheck", {}, 403);
      await manage("/" + id + "/access-preview", {}, 403);
      await httpIsolation(host);
      await assert.rejects(send({ pool: false, withKey: false }), { code: "ECONNREFUSED" });
    } finally { await stop(child); }
  }

  await unavailable(undefined, {}, authority, false);
  await unavailable("config", { DORACK_SUMMARY_TRUSTED_PROXY_IP: "127.0.0.1" });
  await unavailable("config", { DORACK_SUMMARY_TLS_PORT: String(port) });
  await unavailable("config", { DORACK_SUMMARY_TLS_BIND: "bad-address" });
  await unavailable("config", { DORACK_SUMMARY_TLS_DIR: "" });
  await unavailable("files", { DORACK_SUMMARY_TLS_DIR: fixtures + "/missing" });
  await unavailable("certificate", {}, "other.example.com:8443");
  await unavailable("certificate", { DORACK_SUMMARY_TLS_DIR: fixtures + "/mismatch" });
  await unavailable("certificate", { DORACK_SUMMARY_TLS_DIR: fixtures + "/bad-chain" });
  await unavailable("validity", { DORACK_SUMMARY_TLS_DIR: fixtures + "/expired" });

  // Distinguish standard HTTP and HTTPS authorities on the same hostname.
  const standard = await launch({}, name);
  try {
    assert.equal((await call({ port, path: "/api/health", forward: false, headers: { host: name } })).status, 200);
    assert.equal((await call({ port, headers: { host: name, authorization } })).status, 404);
    for (const host of [name, name + ":443"]) {
      await check(401, { headers: { host }, pool: false, withKey: false });
    }
    await check(404, { headers: { host: authority }, pool: false });
  } finally { await stop(standard); }

  const numeric = await launch({}, "192.0.2.20:8443");
  try {
    await check(401, { headers: { host: "192.0.2.20:8443" }, pool: false, withKey: false });
  } finally { await stop(numeric); }

  let child = await launch();
  try {
    await httpIsolation();
    assert.equal((await manage()).headers["x-dorack-summary-enabled"], "true");
    const conflict = await start(3011, true, "", undefined, authority, config);
    const failed = await call({ port: 3011, forward: false, path: "/api/summary-keys",
      headers: { cookie, "x-dorack-ui": "summary-keys" } });
    assert.equal(failed.headers["x-dorack-summary-error"], "bind");
    await stop(child);
    const repaired = await call({ port: 3011, forward: false, method: "POST", path: "/api/summary-keys/tls-recheck",
      headers: { cookie, host: "localhost:3011", origin: "http://localhost:3011", "x-dorack-ui": "summary-keys",
        "content-type": "application/json" }, body: "{}" });
    assert.equal(repaired.status, 200);
    await check(401, { pool: false, withKey: false });
    await stop(conflict);
    child = await launch();

    await assert.rejects(send({ clientCA: [], pool: false, withKey: false }), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
    await assert.rejects(send({ servername: "other.example.com", pool: false, withKey: false }),
      { code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    for (const target of ["/", "/api/health", "/api/auth/me", "/api/inventory", "/api/summary-keys",
      "/api/runbooks", "/api/summary-keys/tls-notice", "/settings/api-keys", "/assets/index.js", path + "/"]) {
      await check(404, { target, headers: { cookie }, withKey: false });
      await check(404, { target, headers: { host: adminHost }, withKey: false });
    }
    for (const host of [name, adminHost, "other.example.com:8443"]) {
      await check(404, { headers: { host, "x-forwarded-host": authority } });
    }
    await check(401, { withKey: false });
    await check(401, { headers: { cookie } });
    await check(401, { headers: { authorization: [authorization, authorization] } });
    await check(405, { method: "HEAD" });
    await check(400, { target: path + "?q=private-query-fixture" });
    await check(403);
    const { proof, until } = (await manage("/" + id + "/access-preview", {})).json;
    await manage("/" + id + "/allow", { proof, until, confirm: true });
    await check(200, { headers: { "x-forwarded-for": "192.0.2.20", "x-forwarded-proto": "http" } });
    await manage("/pause", { confirm: true });
    assert.ok((await check(404)).reused);
    await check(404, { pool: false });
    await stop(child);
    child = await launch();
    await check(404, { pool: false });
    assert.equal((await manage()).headers["x-dorack-summary-paused"], "true");
    const plan = (await manage("/resume-preview", {})).json;
    assert.ok(plan.rows.some(row => row.id === id));
    await manage("/resume", { confirm: true, proof: plan.proof, until: plan.until });
    for (let i = 0; i < 5; i++) await check(200);
    assert.ok(Number((await check(429)).headers["retry-after"]) > 0);
    console.log("ok: native HTTPS, chain, name, key, dates, bind, port isolation, credentials, pause, restart, quota");
  } finally {
    agent.destroy();
    await stop(child);
  }
  if (process.env.SUMMARY_TEST_ROTATION === "true") {
    const { checkRotation } = await import("/test-input/test-summary-rotation.mjs");
    await checkRotation({ launch, stop, manage, check, call, cookie, port, adminHost, name, tlsPort });
  }
}
