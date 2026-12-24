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
console.log("ok: custom registrations, name collisions, supported targets, invalid probes and unregistration");
