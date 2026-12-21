import assert from "node:assert/strict";
import { decodeMcp, supportedVersions } from "../api/dist/lib/mcp-protocol.js";

const version = "2026-07-28";
const versionKey = "io.modelcontextprotocol/protocolVersion";
const capsKey = "io.modelcontextprotocol/clientCapabilities";
const meta = { [versionKey]: version, [capsKey]: {} };
const name = "get_status_summary";
const method = "tools/call";
const headers = { "mcp-protocol-version": [version], "mcp-method": [method], "mcp-name": [name] };
const message = { jsonrpc: "2.0", id: 0, method, params: { name, _meta: meta } };
const parse = (body = {}, extra = {}) =>
  decodeMcp(JSON.stringify({ ...message, ...body }), { ...headers, ...extra });
const rejected = (res, code) => {
  assert.equal(res.kind, "reject");
  assert.equal(res.body.error.code, code);
};

assert.equal(parse().modern, true);
for (const [key, value] of Object.entries(headers)) {
  rejected(parse({}, { [key]: undefined }), -32020);
  rejected(parse({}, { [key]: [...value, ...value] }), -32020);
}
for (const badName of ["another_tool", "=?base64?%%%?=", "=?base64?QQ==?="]) {
  rejected(parse({}, { "mcp-name": [badName] }), -32020);
}
const encoded = "=?base64?" + Buffer.from(name).toString("base64") + "?=";
assert.equal(parse({}, { "mcp-name": [encoded] }).kind, "request");
rejected(parse({ method: "tools/list" }), -32020);
rejected(parse({ params: { name } }), -32020);
rejected(parse({ params: { name, _meta: { ...meta, [capsKey]: [] } } }), -32602);
rejected(parse({ params: { name, _meta: { [capsKey]: {} } } }, { "mcp-protocol-version": undefined }), -32602);
rejected(parse({}, { "mcp-protocol-version": ["2025-11-25"] }), -32020);
const newer = "2099-01-01";
const unsupported = parse({ params: { name, _meta: { ...meta, [versionKey]: newer } } },
  { "mcp-protocol-version": [newer] });
rejected(unsupported, -32022);
assert.deepEqual(unsupported.body.error.data, { supported: supportedVersions, requested: newer });
rejected(decodeMcp("{", {}), -32700);
rejected(decodeMcp("[]", {}), -32600);
for (const id of [null, undefined, 1.5, {}]) rejected(parse({ id }), -32600);
const notification = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
assert.equal(decodeMcp(notification, {}).kind, "notification");
rejected(decodeMcp(notification, { "mcp-protocol-version": ["2025-06-18", "2025-06-18"] }), -32020);
const old = JSON.stringify({ ...message, params: { name } });
assert.equal(decodeMcp(old, {}).modern, false);
for (const v of ["2025-11-25", "2025-06-18", "2025-03-26"]) {
  assert.equal(decodeMcp(old, { "mcp-protocol-version": [v] }).modern, false);
}
console.log("ok: MCP request versions, metadata, header matching, IDs and legacy notifications");
