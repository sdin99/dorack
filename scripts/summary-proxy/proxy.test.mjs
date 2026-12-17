import assert from "node:assert/strict";
import test from "node:test";
import { caddyLogs, nginxLogs, traefikLogs } from "./proxy.mjs";

test("two identical client statuses can have different origins", () => {
  const expected = [{ status: 404, origin: 0 }, { status: 404, origin: 404 }];
  const nginx = '{"status":"404","upstream":"-"}\n{"status":"404","upstream":"404"}';
  const traefik = '{"DownstreamStatus":404}\n{"DownstreamStatus":404,"OriginStatus":404}';
  assert.deepEqual(nginxLogs(nginx).records, expected);
  assert.deepEqual(traefikLogs(traefik).records, expected);
});

test("native errors remain available to the marker scan, outside the access record sequence", () => {
  const error = "2026/01/01 00:00:00 [error] upstream fixture";
  const { records, errors } = nginxLogs(error + '\r\n{"status":"504","upstream":"504"}\r\n');
  assert.deepEqual(errors, [error]);
  assert.deepEqual(records, [{ status: 504, origin: 504 }]);
});

test("unexpected fields, multiple attempts and unknown output cannot prove isolation", () => {
  assert.throws(() => nginxLogs('{"status":"400","upstream":"-","extra":"fixture"}'));
  assert.throws(() => nginxLogs('{"status":"400","upstream":"502, 400"}'));
  assert.throws(() => nginxLogs("unknown"));
  assert.throws(() => traefikLogs('{"DownstreamStatus":400,"extra":"fixture"}'));
  assert.throws(() => traefikLogs('{"DownstreamStatus":400,"OriginStatus":"-"}'));
});

function access(fields) {
  return JSON.stringify({ logger: "http.log.access.contract", ...fields });
}

test("Caddy separates a proxy rejection, app 404 and failed upstream connection", () => {
  const failure = JSON.stringify({ logger: "http.log.error.contract", level: "error", status: 502, msg: "fixture" });
  const input = [
    access({ status: 404, source: "edge" }),
    access({ status: 404, source: "proxy", origin: "404" }),
    failure,
    access({ status: 502, source: "proxy" }),
    access({ status: 503, source: "proxy", origin: 503 }),
  ];
  const { records, errors } = caddyLogs(input.join("\r\n"));
  assert.deepEqual(records, [
    { status: 404, origin: 0 }, { status: 404, origin: 404 },
    { status: 502, origin: null }, { status: 503, origin: 503 },
  ]);
  assert.deepEqual(errors, [failure]);
});

test("Caddy requires positive evidence of edge handling and rejects unrecognized access fields", () => {
  for (const fields of [
    {}, { source: "proxy" }, { source: "edge", origin: "404" }, { source: "proxy", origin: [404] },
    { source: "edge", request: {} }, { source: "edge", logger: "http.log.access.unexpected" },
  ]) {
    assert.throws(() => caddyLogs(access({ status: 404, ...fields })));
  }
  assert.throws(() => caddyLogs("unknown"));
});
