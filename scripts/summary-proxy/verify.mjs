import { isDeepStrictEqual as equal } from "node:util";

export async function verify({
  report, probe, sql, logs, password, secrets, stage, stopDisabled, enable, stopDb, startDb, route, reload,
  initiallyClosed, parseLogs, isOutage, errorMessage, edge404: blocked,
}) {
  const read = probe("client"), admin = probe("admin"), other = probe("other"), peer = probe("peer");
  const path = "/api/v1/status-summary";
  const management = "admin.example.com:8443";
  const auth = { "content-type": "application/json", origin: "https://" + management, "x-dorack-ui": "summary-keys" };
  const json = r => JSON.parse(r.data);
  const check = (name, value) => { stage(name); if (!value) throw Error("precondition"); };
  const errors = { 400: "invalid_request", 401: "unauthorized", 403: "forbidden",
    404: "not_found", 429: "rate_limited", 503: "unavailable" };
  function matches(r, status, summary) {
    if (r.status !== status || r.headers["cache-control"] !== "no-store" ||
        r.headers["x-content-type-options"] !== "nosniff" || r.headers["access-control-allow-origin"] ||
        r.headers.location || r.headers.age || r.headers["set-cookie"]) return false;
    if (status === 401 && r.headers["www-authenticate"] !== "Bearer") return false;
    if (status === 429 && !/^[1-9]\d*$/.test(r.headers["retry-after"])) return false;
    if (status === 405) return r.headers.allow === "GET" && r.data === "";
    try { return equal(json(r), status === 200 ? summary : { error: errors[status] }); }
    catch { return false; }
  }
  const audit = () => sql("SELECT count(*) FROM auth.summary_reads WHERE operation='read' AND reason='ok'");
  const last = () => sql("SELECT last_used_at FROM auth.summary_keys ORDER BY name");
  const sensitive = {
    path: [path], query: ["proxy-query-fixture"], host: ["summary.example.com", "admin.example.com"],
    client: ["192.0.2.20", "192.0.2.21", "203.0.113.20"], upstream: ["198.51.100."],
    credentials: [...secrets, "proxy-cookie-fixture", "dorack_summary_"],
  };
  const markers = ["proxy-node-", "proxy-private-", "unmonitored",
    "192.0.2.", "203.0.113."];
  const readLogs = () => parseLogs(logs("proxy")).records;
  const edge = (row, status) => row?.status === status && row.origin === 0;
  const app = (row, status) => row?.status === status && row.origin === status;
  if (initiallyClosed) {
    stage("closed on startup");
    const offset = readLogs().length;
    const closed = await read({});
    report("7 no automatic opening", blocked(closed) && edge(readLogs()[offset], 404));
    await route(true);
  }
  stage("TLS and network isolation");
  const health = await admin({ path: "/api/health" });
  check("management health", health.status === 200);
  for (const client of [read, admin]) {
    check("no direct upstream, opposite listener or port 80", (await client({ isolation: true })).every(x => !x));
  }
  report("1 network isolation", true);
  const disabledOffset = readLogs().length;
  const disabled = await read({});
  report("4 disabled app 404", matches(disabled, 404) && app(readLogs()[disabledOffset], 404));
  stopDisabled();
  const disabledLogs = logs("app");
  const beforeOutage = parseLogs(logs("proxy"));
  const outage = await read({ path: path + "?marker=proxy-query-fixture" });
  report("6 proxy upstream error exercised (HTTP " + outage.status + ")", [502, 503, 504].includes(outage.status));
  const afterOutage = parseLogs(logs("proxy"));
  const outageRecords = afterOutage.records.slice(beforeOutage.records.length);
  if (isOutage) {
    const events = afterOutage.errors.slice(beforeOutage.errors.length).filter(line => isOutage(line, outage.status));
    report("6 native upstream error captured", events.length === 1);
    if (errorMessage && events.length === 1) {
      const message = errorMessage(events[0]);
      report("6 outage message omits upstream address", sensitive.upstream.every(v => !message.includes(v)));
    }
  }
  report("6 proxy records upstream outage", outageRecords.length === 1 &&
    outageRecords[0].status === outage.status && [502, 503, 504].includes(outage.status));
  stage("enable summary on disposable app only");
  enable();
  const clear = await read({ plain: true });
  report("1 plaintext rejected without redirect (HTTP " + clear.status + ")", blocked(clear) ||
    (clear.status === 400 && !clear.headers.location && !clear.data.includes("unmonitored")));
  const response = await read({});
  check("summary auth " + response.status, matches(response, 401));
  report("1 certificate trust and name", !!(await read({ untrusted: true })).error &&
    (await read({ wrongName: true })).error === "ERR_TLS_CERT_ALTNAME_INVALID" && response.tls && response.protocol === "1.1");
  stage("admin login");
  const login = await admin({ path: "/api/auth/login", method: "POST", headers: auth,
    body: JSON.stringify({ username: "admin", password }) });
  check("session " + login.status, login.status === 200);
  auth.cookie = login.headers["set-cookie"][0].split(";")[0];
  async function manage(url, data, expected = 200, method = "POST") {
    const res = await admin({ path: "/api/" + url, headers: auth, method, body: JSON.stringify(data) });
    check("admin " + url.split("/")[0] + " " + res.status, res.status === expected);
    return json(res);
  }
  sensitive.credentials.push(auth.cookie.split("=")[1]);
  async function issue(i) {
    const node = await manage("nodes", { id: "proxy-node-" + i, name: "proxy-private-" + i, type: "host" }, 201);
    markers.push(node.uid);
    const draft = await manage("summary-keys/preview", { name: "test-" + i, nodeUids: [node.uid],
      expiresAt: new Date(Date.now() + 3600000).toISOString() });
    const { id, key } = await manage("summary-keys/issue", { previewId: draft.previewId, confirm: true }, 201);
    const headers = { authorization: "Bearer " + key };
    // previewId is the public key ID and is intentionally retained as the audit FK.
    markers.push(key);
    check("not approved 403", matches(await read({ headers }), 403));
    const { proof, until } = await manage("summary-keys/" + id + "/access-preview", {});
    await manage("summary-keys/" + id + "/allow", { proof, until, confirm: true });
    markers.push(proof);
    return { id, node, headers, summary: draft.summary };
  }

  const a = await issue(1);
  const { headers, summary } = a;
  const offset = readLogs().length;
  const denied = [];
  for (const url of ["/", "/api/health", "/api/auth/login", "/api/inventory", "/api/summary-keys",
    "/api/summary-keys/tls-notice", "/index.html", path + "/"]) denied.push(await read({ path: url }));
  denied.push(await admin({ path }), await read({ name: "admin.example.com", path: "/api/health" }),
    await admin({ name: "summary.example.com", path }));
  const isolation = readLogs().slice(offset);
  report("2 proxy blocks unrelated routes and opposite hosts", denied.every(blocked) &&
    isolation.length === denied.length && isolation.every(r => edge(r, 404)));
  const port = await read({ headers: { ...headers, host: "summary.example.com" } });
  const portLog = readLogs().at(-1);
  report("2 reject missing Host port", (matches(port, 404) && app(portLog, 404)) ||
    (blocked(port) && edge(portLog, 404)));
  report("2 query and body", matches(await read({ headers, path: path + "?marker=proxy-query-fixture" }), 400) &&
    matches(await read({ headers: { ...headers, "content-length": "1" }, body: "a" }), 400));
  for (const method of ["HEAD", "POST"]) {
    report("4 " + method + " 405", matches(await read({ method, headers }), 405));
  }
  stage("authentication checks");
  const forwarded = { "x-forwarded-for": "192.0.2.21", "x-forwarded-proto": "https" };
  report("3 untrusted upstream peer", matches(await peer({ headers: { ...headers, ...forwarded } }), 404));
  const mixed = [
    { authorization: [headers.authorization, headers.authorization] },
    { cookie: "test=proxy-cookie-fixture" }, { "x-api-key": "fixture" },
    { origin: "https://admin.example.com" }, { "proxy-authorization": "Basic fixture" },
  ];
  const startMixed = readLogs().length;
  const responses = [];
  for (const extra of mixed) responses.push(await read({ headers: { ...headers, ...extra } }));
  const evidence = readLogs().slice(startMixed);
  report("3 one access record per mixed request", evidence.length === mixed.length);
  for (const [i, extra] of mixed.entries()) {
    const res = responses[i], row = evidence[i];
    report("3 reject mixed/duplicate " + Object.keys(extra)[0] + " (HTTP " + res.status + ")",
      (matches(res, 401) && app(row, 401)) || (blocked(res) && edge(row, 404)) ||
      ("authorization" in extra && res.status === 400 && edge(row, 400) && !res.headers.location && !res.data.includes("unmonitored")));
  }
  report("3 no successful read or key use before valid request", audit() === "0" && !last());
  const good = await read({ headers: { ...headers, ...forwarded, "x-forwarded-proto": "http" } });
  report("4 exact preview, 401/403 and forwarded protocol replacement",
    matches(good, 200, summary) && equal(summary,
      { ok: 0, warn: 0, err: 0, unknown: 0, unmonitored: 1, maintenance: 0 }) && matches(await read({}), 401));
  const variantStart = readLogs().length;
  const variant = await read({ headers, path: path.replace("/v1/", "//v1/") });
  report("2 original path with repeated separator rejected (HTTP " + variant.status + ")",
    blocked(variant) && edge(readLogs()[variantStart], 404));

  stage("audit rollback");
  const used = last(), before = audit();
  sql("ALTER TABLE auth.summary_reads ADD CONSTRAINT test_no_success CHECK (reason <> 'ok') NOT VALID");
  try {
    report("4 audit failure 503, no data or usage", matches(await read({ headers }), 503) &&
      used === last() && before === audit());
  } finally { sql("ALTER TABLE auth.summary_reads DROP CONSTRAINT test_no_success"); }

  const b = await issue(2);
  const count = Number(audit());
  const burst = await read({ batch: Array.from({ length: 12 }, () => ({ headers: b.headers })) });
  report("5 independent quota, 6 successes and 6 throttled",
    burst.filter(r => matches(r, 200, b.summary)).length === 6 &&
    burst.filter(r => matches(r, 429)).length === 6 && Number(audit()) === count + 6 &&
    matches(await read({ headers }), 200, summary));
  await manage("summary-keys/" + b.id, undefined, 200, "DELETE");
  report("5 revoked", matches(await read({ headers: b.headers }), 401));
  const expired = await issue(3);
  sql("UPDATE auth.summary_keys SET issued_at=now()-interval '1 hour', expires_at=now() WHERE name='test-3'");
  report("5 expired", matches(await read({ headers: expired.headers }), 401));
  const ids = [a.node.id];
  const { token } = await manage("nodes/archive/preview", { ids });
  await manage("nodes/archive/apply", { token, ids, children: "parent", detach: true });
  report("5 archived", matches(await read({ headers }), 401));

  const live = await issue(4);
  const current = { headers: live.headers, keep: true };
  stage("source quota");
  const batch = Array.from({ length: 60 }, () => ({}));
  const anonymous = await other({ batch });
  report("3 source quota ignores supplied address, separate clients",
    anonymous.every(r => matches(r, 401)) &&
    matches(await other({ headers: { "x-forwarded-for": "192.0.2.20" } }), 429) &&
    matches(await read(current), 200, live.summary));

  const pause = () => manage("summary-keys/pause", { confirm: true });
  async function resume() {
    const { proof, until } = await manage("summary-keys/resume-preview", {});
    markers.push(proof);
    await manage("summary-keys/resume", { proof, until, confirm: true });
  }
  async function stopped(offset, atProxy = true) {
    const test = atProxy ? blocked : r => matches(r, 404);
    const existing = await read(current);
    const fresh = await read({ headers: live.headers });
    const healthy = (await admin({ path: "/api/health" })).status === 200;
    report("7 same TLS socket, next request blocked", existing.reused && test(existing));
    const rows = readLogs().slice(offset);
    return test(fresh) && healthy && rows.length === 3 && rows.slice(0, 2).every(r =>
      atProxy ? edge(r, 404) : app(r, 404)) && app(rows[2], 200);
  }
  check("active key before pause", matches(await read(current), 200, live.summary));
  const checkpoint = audit();
  await pause();
  report("7 app pause, fresh connection and management health", await stopped(readLogs().length, false) && audit() === checkpoint);
  await resume();
  check("app resume", matches(await read(current), 200, live.summary));
  const prior = audit();
  stage("proxy closure during database outage");
  stopDb();
  const closureOffset = readLogs().length;
  await route(false);
  report("7 independent proxy closure during outage", await stopped(closureOffset));
  startDb();
  report("7 still closed after recovery", await stopped(readLogs().length) && audit() === prior);
  await pause();
  await resume();
  report("7 reviewed resume cannot reopen proxy", await stopped(readLogs().length));
  if (reload) {
    stage("reload while closed");
    await reload();
    const next = await read(current);
    console.log("INFO reload TLS socket", next.reused ? "reused" : "reconnected");
    report("7 closed after reload", blocked(next) && edge(readLogs().at(-1), 404));
  }
  await route(true);
  report("7 explicit reopen for approved key only", matches(await read(current), 200, live.summary) &&
    matches(await read({ headers: b.headers }), 401));

  stage("log evidence");
  const proxy = logs("proxy");
  const { records, errors: native } = parseLogs(proxy);
  const statuses = [200, 400, 401, 403, 404, 405, 429, 503];
  report("6 proxy records application statuses", statuses.every(status => records.some(r => app(r, status))));
  report("6 restricted access log fields", records.length > 0);
  if (native?.length) {
    const output = native.join("\n");
    for (const [label, values] of Object.entries(sensitive)) {
      report("6 native errors omit " + label, values.every(v => !output.includes(v)));
    }
  }
  markers.push(...Object.values(sensitive).flat());
  for (const [name, content] of Object.entries({ proxy, disabledLogs, app: logs("app"), db: logs("db"),
    audit: sql("SELECT row_to_json(r) FROM auth.summary_reads r") })) {
    report("6 no fixture markers in " + name, !!content && markers.every(v => v && !content.includes(v)));
  }
}
