// Run with compiled API modules. No DB, collector, or network.
import assert from "node:assert/strict";
import { servicePrograms, serviceSoftwareError, newDuplicate } from "../api/dist/lib/service-software.js";
import { validateNode, ValidationError } from "../api/dist/lib/validate.js";

const http = { type: "http", url: "https://dash.example.com/" };
const tcp = { type: "tcp", host: "192.0.2.20", port: 5432 };
const app = { ...http, url: http.url + "api/health" };
const meta = { probe: http, software: ["grafana", "postgresql"], softwareProbes: { grafana: app, postgresql: tcp } };
const create = (type, data) => validateNode({ id: "metrics", type, name: "metrics", meta: data });
for (const type of ["svc", "k8s_service", "hosted_app"]) {
  create(type, meta);
  create(type, { software: [...servicePrograms] });
  create(type, { software: "redis", softwareSettings: { redis: { endpoint: { type: "tcp" } } } });
  for (const invalid of [
    { software: ["docker"] }, { software: ["grafana", "grafana"] },
    { softwareProbes: { grafana: app } },
    { ...meta, softwareProbes: { postgresql: app } },
    { ...meta, softwareProbes: { grafana: { type: "system" } } },
    { ...meta, softwareProbes: { grafana: { ...app, expect: [999] } } },
    { ...meta, softwareProbes: { grafana: { ...http, url: "https://DASH.example.com:443" } } },
    { ...meta, probe: { type: "tcp", port: tcp.port }, manual: { ip: tcp.host } },
    { ...meta, softwareSettings: { postgresql: { endpoint: { ...tcp, type: "postgresql", database: "app" } } } },
  ]) assert.throws(() => create(type, invalid), ValidationError);
}
for (const type of ["ns", "k8s_namespace", "external_service"]) {
  assert.throws(() => create(type, meta), ValidationError);
}
const pair = { ...meta, software: ["grafana", "nginx"],
  softwareProbes: { grafana: { ...app, expect: [200, 204] }, nginx: { ...app, expect: [204, 200] } } };
assert.deepEqual(newDuplicate({}, pair), ["grafana", "nginx"]);
assert.equal(newDuplicate(pair, { ...pair, manual: { version: "1" } }), undefined);
assert.equal(newDuplicate({}, { ...meta, probe: { ...app, expect: 204 } }), undefined);
const legacy = { software: ["docker"], softwareProbes: { docker: tcp } };
assert.equal(serviceSoftwareError("svc", { ...legacy, software: ["docker", "nginx"] }, legacy), undefined);
assert.equal(serviceSoftwareError("svc", {}, legacy), undefined);
console.log("ok: service catalog, aliases, TCP fallback, HTTP matching, legacy records and inactive endpoints");
