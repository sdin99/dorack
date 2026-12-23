// Optional live rotation test for test-summary-direct.mjs. Runs inside
// the disposable container, using only its private tmpfs and loopback.
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "node:tls";

export async function checkRotation({ launch, stop, manage, check, call, cookie, port, adminHost, name, tlsPort }) {
  const dir = mkdtempSync("/tmp/summary-");
  const cert = dir + "/fullchain.pem", key = dir + "/privkey.pem";
  const fixture = source => "/test-input/" + source;
  const install = source => {
    copyFileSync(fixture(source + "/fullchain.pem"), cert);
    copyFileSync(fixture(source + "/privkey.pem"), key);
  };
  const original = readFileSync(fixture("direct/fullchain.pem"));
  const renewed = readFileSync(fixture("renewed/fullchain.pem"));
  const tls = "x-dorack-summary-tls", enabled = "x-dorack-summary-enabled";
  const status = async () => (await manage()).headers;
  const details = async () => JSON.parse((await status())["x-dorack-tls-details"]);
  async function bell() {
    const response = await manage("/tls-notice");
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["x-dorack-tls-details"], undefined);
    assert.deepEqual(Object.keys(response.json).sort(), ["at", "kind", "paused", "remaining"]);
    return response.json;
  }
  async function recheck() {
    const response = await manage("/tls-recheck", {});
    assert.deepEqual(response.json, { checked: true });
    assert.equal(response.headers["cache-control"], "no-store");
  }

  // A control handshake must actually resume before testing ticket invalidation.
  async function handshake(version, ca, session) {
    const socket = connect({ host: "127.0.0.1", port: tlsPort, servername: name,
      ca, session, minVersion: version, maxVersion: version });
    socket.setTimeout(4000, () => socket.destroy(new Error("TLS handshake timed out")));
    const ticket = session ? undefined : once(socket, "session");
    socket.resume();
    await once(socket, "secureConnect");
    const received = ticket && (await ticket)[0];
    socket.setTimeout(0);
    return { socket, reused: socket.isSessionReused(), session: received };
  }

  const child = await launch({ DORACK_SUMMARY_TLS_DIR: dir });
  try {
    assert.equal((await status())["x-dorack-summary-error"], "files");
    assert.equal((await bell()).kind, "blocked");
    assert.equal((await details()).expiresAt, null);
    await manage("/tls-recheck", { path: "/tmp" }, 400);
    await manage("/tls-recheck?path=ignored", {}, 400);
    const forbidden = await call({ port, forward: false, path: "/api/summary-keys/tls-recheck",
      method: "POST", body: "{}", headers: { cookie, host: adminHost, origin: "https://example.com",
        "content-type": "application/json", "x-dorack-ui": "summary-keys" } });
    assert.equal(forbidden.status, 403);
    install("direct");
    await recheck();
    assert.equal((await status())[enabled], "true");
    const applied = await details();
    assert.equal(applied.host, name + ":8443");
    assert.equal(applied.expiresAt, new X509Certificate(original).validToDate.getTime());
    assert.equal((await bell()).kind, "recovered");
    const probe = (clientCA, expected = 401) => check(expected, { clientCA, withKey: false, pool: false });
    await probe(original);
    for (const [source, error] of [["mismatch", "certificate"], ["bad-chain", "certificate"],
      ["expired", "validity"], ["direct", "files"]]) {
      install(source);
      if (error === "files") chmodSync(key, 0);
      await recheck();
      chmodSync(key, 0o600);
      const headers = await status();
      assert.equal(headers[enabled], "true");
      assert.equal(headers[tls], error);
      assert.equal((await details()).expiresAt, applied.expiresAt);
      const notice = await bell();
      assert.equal(notice.kind, "replacement");
      assert.equal((await bell()).at, notice.at);
      await probe(original);
    }

    install("direct");
    const sessions = [];
    for (const version of ["TLSv1.2", "TLSv1.3"]) {
      const first = await handshake(version, original);
      const second = await handshake(version, original, first.session);
      assert.ok(second.reused);
      second.socket.destroy();
      sessions.push({ ...first, version });
    }
    await recheck();
    assert.equal((await status())[tls], "available");
    copyFileSync(fixture("renewed/fullchain.pem"), cert);
    await recheck();
    assert.equal((await status())[tls], "certificate");
    await probe(original);
    assert.ok(sessions.every(s => !s.socket.destroyed));
    const closed = sessions.map(s => once(s.socket, "close", { signal: AbortSignal.timeout(4000) }));
    // Repair just the key during the retry, while the emergency stop is being saved.
    await Promise.all([recheck(), recheck(), manage("/pause", { confirm: true }),
      delay(100).then(() => copyFileSync(fixture("renewed/privkey.pem"), key))]);
    await Promise.all(closed);
    assert.equal((await status())[tls], "available");
    await probe(renewed, 404);
    for (const { version, session } of sessions) {
      const fresh = await handshake(version, renewed, session);
      assert.equal(fresh.reused, false);
      fresh.socket.destroy();
    }
    console.log("ok: replacement rejection, permissions, split write, pause race, TLS 1.2/1.3 ticket rotation");

    // Select a real, soon-expiring certificate. No test clock in the application.
    const short = readFileSync(fixture("short/fullchain.pem"), "utf8")
      .match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)
      .map(pem => new X509Certificate(pem)).find(c => c.validToDate.getTime() > Date.now() + 6000);
    assert.ok(short, "regenerate short-lived fixtures immediately before this test");
    writeFileSync(cert, short.toString());
    copyFileSync(fixture("direct/privkey.pem"), key);
    await recheck();
    await probe(short.toString(), 404);
    const old = await handshake("TLSv1.3", short.toString());
    const expired = once(old.socket, "close", { signal: AbortSignal.timeout(short.validToDate.getTime() - Date.now() + 3000) });
    install("mismatch");
    await recheck();
    assert.equal((await status())[tls], "certificate");
    await expired;
    assert.ok(Date.now() >= short.validToDate.getTime());
    assert.equal((await bell()).kind, "expired");
    assert.equal((await details()).lastExpiredAt, short.validToDate.getTime());
    assert.equal((await status())[enabled], "false");
    await assert.rejects(probe(original), { code: "ECONNREFUSED" });
    await manage("/resume-preview", {}, 403);

    install("direct");
    const deadline = Date.now() + 65_000;
    while ((await status())[enabled] !== "true" && Date.now() < deadline) await delay(500);
    const recovered = await status();
    assert.equal(recovered[enabled], "true");
    assert.equal(recovered["x-dorack-summary-paused"], "true");
    const notice = await bell();
    assert.equal(notice.kind, "recovered");
    assert.equal(notice.paused, true);
    await check(404, { pool: false });
    const fresh = await handshake("TLSv1.3", original, old.session);
    assert.equal(fresh.reused, false);
    fresh.socket.destroy();
    const plan = (await manage("/resume-preview", {})).json;
    await manage("/resume", { confirm: true, proof: plan.proof, until: plan.until });
    await check(200, { pool: false });
    console.log("ok: live expiry, socket close, automatic polling recovery, reviewed resume");
  } finally { await stop(child); }
}
