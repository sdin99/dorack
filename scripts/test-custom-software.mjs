import assert from "node:assert/strict";
import { validateNode, ValidationError } from "../api/dist/lib/validate.js";
import { serviceSoftwareError } from "../api/dist/lib/service-software.js";

const id = "custom-" + "a".repeat(32), another = "custom-" + "b".repeat(32);
const custom = { name: "Pulse API", version: "1.4.2", icon: "code" };
const meta = { software: ["nginx", id], softwareSettings: { [id]: { custom } } };
const tcp = { type: "tcp", host: "192.0.2.2", port: 8080 };
const http = { type: "http", url: "https://metrics.example.com/health" };
const monitor = probe => ({ ...meta, softwareProbes: { [id]: probe } });
const create = (type, data) => validateNode({ id: "metrics", name: "metrics", type, meta: data });
for (const type of ["host", "vm", "ct", "container", "k8s_service", "svc", "hosted_app"]) {
  create(type, meta);
  create(type, monitor(tcp));
  create(type, monitor(http));
  for (const changes of [{ name: "" }, { name: "Nginx" }, { name: "a".repeat(81) },
    { icon: "https://example.com" }, { version: false }, { unrecognized: 1 }]) {
    assert.throws(() => create(type, { ...meta, softwareSettings: { [id]: { custom: { ...custom, ...changes } } } }), ValidationError);
  }
  for (const invalid of [
    { software: [id] }, { software: ["custom-abc"] }, { software: ["nginx"], softwareSettings: meta.softwareSettings },
    { ...meta, softwareSettings: { nginx: { custom } } },
    { ...meta, software: [id, another], softwareSettings: { ...meta.softwareSettings,
      [another]: { custom: { ...custom, name: "pulse  api" } } } },
    { ...monitor(http), probe: http }, { ...monitor(tcp), probe: tcp },
    monitor({ type: "system" }), monitor({ ...http, method: "POST" }), monitor({ ...http, intervalMs: -1 }),
    monitor({ ...tcp, port: 0 }), monitor({ ...http, url: "file:///invalid" }),
  ]) assert.throws(() => create(type, invalid), ValidationError);
  assert.equal(serviceSoftwareError(type, {}, monitor(tcp)), undefined);
}
for (const type of ["k8s_namespace", "ns", "k8s_pvc", "external_service", "k8s_cluster"]) {
  assert.throws(() => create(type, meta), ValidationError);
}
// An MCP server is an entry of its own kind: only its own check fits, and one
// without a network address has none.
const server = (mcp, probe, changes) => ({ software: [id], softwareSettings: { [id]: { custom: { name: "MCP 서버", version: "", icon: "plug", mcp, ...changes } } },
  ...(probe && { softwareProbes: { [id]: probe } }) });
const ask = { type: "mcp", url: "https://mcp.example.com/mcp" }, full = { transport: "http", made: "Python · FastMCP", repo: "https://git.example.com/docs", tools: 12 };
for (const type of ["host", "container", "k8s_service", "hosted_app"]) {
  create(type, server(full, ask));
  create(type, server({ transport: "sse" }, { ...ask, intervalMs: 60_000 }));
  create(type, server({ transport: "stdio", client: "Claude Desktop", tools: 0 }));
  for (const invalid of [
    server(full, tcp), server(full, http), monitor(ask), server({ transport: "stdio" }, ask),
    server({ ...full, url: ask.url }), server({ ...full, transport: "udp" }), server({ ...full, tools: -1 }), server({}),
    server({ ...full, repo: "https://me:key@git.example.com/docs" }), server(full, { ...ask, url: "https://me:key@mcp.example.com/mcp" }),
    server(full, { ...ask, url: "https://mcp.example.com/mcp?key=1" }), server(full, { ...ask, token: "x" }), server(full, null, { icon: "code" }),
    server(undefined),
  ]) assert.throws(() => create(type, invalid), ValidationError);
}
create("external_service", { probe: ask });
console.log("ok: custom registrations, MCP servers, name collisions, supported targets, invalid probes and unregistration");
