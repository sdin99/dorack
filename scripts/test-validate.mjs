// Validator tests. No test runner on purpose — this is one module with pure
// functions, and adding a framework to check it would be more moving parts
// than the thing under test.
//
// These exist because the validators are the boundary a script hits. A
// script cannot tell "my request is wrong" from "the server broke" unless
// bad input reliably produces a 400 that names the field, and "reliably" is
// only true if something checks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { getAdapter } from "../api/dist/health/registry.js";
import { programApis } from "../api/dist/lib/program-apis.js";
import { NODE_TYPES } from "../api/dist/lib/node-types.js";
import { isMonitored, withMonitored } from "../api/dist/lib/monitored.js";
import { coordinateId, probeClaims, probeForCoordinate } from "../api/dist/health/coordinates.js";
import { validateNode, validateEdge, ValidationError } from "../api/dist/lib/validate.js";

let pass = 0;
const failures = [];

const accepts = (name, fn) => {
  try { fn(); pass++; }
  catch (e) { failures.push(`${name}: should have been accepted, got "${e.message}"`); }
};

const rejects = (name, fn, expect) => {
  try { fn(); failures.push(`${name}: should have been rejected`); return; }
  catch (e) {
    if (!(e instanceof ValidationError)) { failures.push(`${name}: threw ${e.name}, not ValidationError`); return; }
    if (expect && !e.message.includes(expect)) { failures.push(`${name}: message was "${e.message}", expected it to contain "${expect}"`); return; }
    pass++;
  }
};

rejects("edit version is server assigned", () => validateNode({ editVersion: "fake" }, { partial: true }), "editVersion");
rejects("node identity is server assigned", () => validateNode({ uid: "override" }, { partial: true }), "uid");
rejects("archive only via lifecycle routes", () => validateNode({ archivedAt: null }, { partial: true }), "archivedAt");
const patchModes = fieldModes => validateNode({
  meta: { softwareSettings: { postgresql: { fieldModes } } },
}, { partial: true });
accepts("mixed field modes", () => patchModes({ pgVersion: "manual", pgDatabase: "auto", dbSize: "unset" }));
rejects("unrecognized mode", () => patchModes({ pgVersion: "automatic" }), "fieldModes");
rejects("invalid mode map", () => patchModes(["auto"]), "fieldModes");

const pg = { type: "postgresql", host: "db.example.com", port: 5432, database: "app" };
const patchPg = (probe) => validateNode({ meta: { softwareProbes: { postgresql: probe } } }, { partial: true });
accepts("PostgreSQL public endpoint", () => patchPg({ ...pg, intervalMs: 30000, failureThreshold: 3 }));
accepts("remove PostgreSQL monitoring", () => patchPg(null));
rejects("no PostgreSQL password", () => patchPg({ ...pg, password: "sample" }), "PostgreSQL");
rejects("no PostgreSQL URL", () => patchPg({ ...pg, host: "postgresql://db.example.com" }), "PostgreSQL");
rejects("no PostgreSQL SQL override", () => patchPg({ ...pg, query: "SELECT 1" }), "PostgreSQL");
rejects("no PostgreSQL invalid port", () => patchPg({ ...pg, port: 65536 }), "PostgreSQL");
rejects("no login on inactive profile", () => validateNode({
  meta: { softwareSettings: { postgresql: { endpoint: { ...pg, username: "sample" } } } },
}, { partial: true }), "PostgreSQL");

accepts("minimal node", () => validateNode({ id: "k8s-master", type: "host", name: "k8s-master" }));
accepts("full node", () => validateNode({
  id: "ns-app", type: "k8s_namespace", name: "app", parentId: "k8s-cluster",
  status: "ok", meta: { a: 1 }, tags: ["x"], position: { x: 1, y: 2 },
}));
accepts("partial patch", () => validateNode({ name: "renamed" }, { partial: true }));
accepts("null parentId clears it", () => validateNode({ parentId: null }, { partial: true }));
accepts("minimal edge", () => validateEdge({ sourceId: "a", targetId: "b" }));
const patchLinks = edgeIds => validateNode({
  meta: { softwareSettings: { postgresql: { edgeIds } } },
}, { partial: true });
accepts("clear software links", () => patchLinks([]));
accepts("canonical edge reference", () => patchLinks(["00000000-0000-4000-8000-000000000001"]));
rejects("malformed link list", () => patchLinks("not-an-array"), "edgeIds");
rejects("malformed link id", () => patchLinks(["not-a-uuid"]), "edgeIds");
rejects("non-string link id", () => patchLinks([null]), "edgeIds");

rejects("missing id", () => validateNode({ type: "host", name: "x" }), "id is required");
rejects("uppercase id", () => validateNode({ id: "K8s", type: "host", name: "x" }), "lowercase");
rejects("id with a space", () => validateNode({ id: "a b", type: "host", name: "x" }), "lowercase");
rejects("blank name", () => validateNode({ id: "a", type: "host", name: "   " }), "must not be empty");
rejects("unknown status", () => validateNode({ id: "a", type: "host", name: "x", status: "green" }), "status must be one of");
rejects("tags not an array", () => validateNode({ id: "a", type: "host", name: "x", tags: "a" }), "array of strings");
rejects("tags holding a number", () => validateNode({ id: "a", type: "host", name: "x", tags: [1] }), "only strings");
rejects("half a position", () => validateNode({ id: "a", type: "host", name: "x", position: { x: 1 } }), "finite numbers");
rejects("meta as an array", () => validateNode({ id: "a", type: "host", name: "x", meta: [] }), "must be an object");
rejects("over-long name", () => validateNode({ id: "a", type: "host", name: "z".repeat(257) }), "256 characters");
rejects("empty patch", () => validateNode({}, { partial: true }), "no known fields");
rejects("null body", () => validateNode(null), "body must be a JSON object");
rejects("array body", () => validateNode([]), "body must be a JSON object");
rejects("self-referencing edge", () => validateEdge({ sourceId: "a", targetId: "a" }), "must differ");
rejects("edge without a source", () => validateEdge({ targetId: "b" }), "sourceId is required");

// The type that started this: the infra sync sent its own vocabulary and 9 of
// 13 nodes landed as something nothing recognises — a fallback icon and an
// empty detail panel, with no error anywhere.
rejects("a type from somebody else's vocabulary",
  () => validateNode({ id: "a", type: "app", name: "x" }), "type must be one of");
rejects("a type that is merely plausible",
  () => validateNode({ id: "a", type: "service", name: "x" }), "type must be one of");
accepts("a short-form type", () => validateNode({ id: "a", type: "svc", name: "x" }));

// ── monitored: derived, and the collector must agree with it ──────────────
// "Nothing is watching this" and "something looked and could not tell" were
// the same grey until now. The test that matters is that this uses the same
// rule the collector uses to choose what to probe — if they drift, a node
// reads as monitored and is never probed, or the reverse.
{
  const cases = [
    ["empty meta", {}, false],
    ["infra probe", { probe: { type: "tcp", host: "h", port: 1 } }, true],
    ["probe with no type", { probe: { host: "h" } }, false],
    ["software probe only", { softwareProbes: { cnpg: { type: "http" } } }, true],
    ["empty software bag", { softwareProbes: {} }, false],
    ["probe: null", { probe: null }, false],
  ];
  for (const [label, meta, want] of cases) {
    const got = isMonitored(meta);
    if (got === want) pass++;
    else failures.push(`monitored: ${label} → ${got}, expected ${want}`);
  }
  const w = withMonitored({ id: "x", meta: { probe: { type: "tcp" } } });
  if (w.monitored === true && w.id === "x") pass++;
  else failures.push("monitored: withMonitored dropped fields or the flag");
}

// ── discovery: coordinates, and who claims them ───────────────────────────
// The reconciler's database half is exercised in scripts/test-discovery.mjs
// (it needs a Postgres). These are the two pure decisions inside it, and both
// were wrong in an earlier draft: ids built from names rather than
// coordinates, and a claim test that compared names.
{
  const cases = [
    [{ namespace: "portal", kind: "cronjob", name: "portal-backup" }, "portal/cronjob/portal-backup"],
    [{ namespace: "pace", kind: "cronjob", name: "db-backup" }, "pace/cronjob/db-backup"],
    [{ namespace: "kube-system", kind: "service", name: "kube-dns" }, "kube-system/service/kube-dns"],
    [{ namespace: "shop", kind: "cnpg", name: "orders-db" }, "shop/cnpg/orders-db"],
  ];
  for (const [coord, want] of cases) {
    const got = coordinateId(coord);
    if (got !== want) failures.push(`coordinateId: ${JSON.stringify(coord)} → ${got}`);
    // And the result has to be a legal node id, or discovery writes rows the
    // api would reject from anyone else.
    else if (!/^[a-z0-9][a-z0-9/_-]{0,127}$/.test(got)) failures.push(`coordinateId: ${got} is not a valid node id`);
    else pass++;
  }

  // Claiming is by coordinate, not by name. The case that matters is the one
  // where the two differ: an inventory entry called `portal-backup` whose
  // probe points at a CronJob actually named `db-backup`.
  const claims = [
    ["matching names", { probe: { type: "k8s", namespace: "portal", cronjob: "portal-backup" } }, "portal backup",
      { namespace: "portal", kind: "cronjob", name: "portal-backup" }, true],
    ["differing names", { probe: { type: "k8s", namespace: "pace", cronjob: "db-backup" } }, "pace backup",
      { namespace: "pace", kind: "cronjob", name: "db-backup" }, true],
    ["a database cluster", { probe: { type: "k8s", namespace: "shop", cnpg: "orders-db" } }, "Orders",
      { namespace: "shop", kind: "cnpg", name: "orders-db" }, true],
    ["right name, wrong namespace", { probe: { type: "k8s", namespace: "other", cronjob: "db-backup" } }, "x",
      { namespace: "pace", kind: "cronjob", name: "db-backup" }, false],
    ["right name, wrong kind", { probe: { type: "k8s", namespace: "pace", service: "db-backup" } }, "x",
      { namespace: "pace", kind: "cronjob", name: "db-backup" }, false],
    ["namespace probe defaults to the node name", { probe: { type: "k8s" } }, "pace",
      { namespace: "pace", kind: "cronjob", name: "db-backup" }, false],
    ["no probe at all", {}, "x", { namespace: "pace", kind: "cronjob", name: "db-backup" }, false],
  ];
  for (const [label, meta, name, coord, want] of claims) {
    const got = probeClaims(meta, name, coord);
    if (got === want) pass++;
    else failures.push(`probeClaims: ${label} → ${got}, expected ${want}`);
  }

  // A discovered node arrives already watched. The pair that matters is that
  // the probe it gets is one that would claim its own coordinate — otherwise
  // a re-sweep would fail to recognise the node it just made and create a
  // second one beside it.
  for (const [, , , coord] of claims.slice(0, 2)) {
    const probe = probeForCoordinate(coord);
    if (probeClaims({ probe }, "irrelevant", coord)) pass++;
    else failures.push(`probeForCoordinate: ${JSON.stringify(coord)} produced a probe that does not claim it`);
  }
}

// ── the api's type list vs the schemas it claims to describe ──────────────
// api/src/lib/node-types.ts is a copy: the two packages share nothing. A type
// accepted here with no schema in the web package is the exact failure the
// validation was added to prevent, reintroduced from the other side.
{
  const schema = readFileSync(
    new URL("../web/src/features/lab/node-detail-schema.ts", import.meta.url), "utf8");
  const detail = schema.slice(schema.indexOf("export const TYPE_DETAIL"),
                              schema.indexOf("export interface SoftwareTemplate"));
  const canonical = [...detail.matchAll(/^ {2}([a-z0-9_]+):\s*\[/gm)].map((m) => m[1]);
  const aliasBlock = schema.slice(schema.indexOf("export const TYPE_ALIAS"));
  const aliases = [...aliasBlock.slice(0, aliasBlock.indexOf("}")).matchAll(/^ {2}([a-z0-9_]+):/gm)]
    .map((m) => m[1]);

  if (canonical.length === 0 || aliases.length === 0) {
    // Parsed nothing is not the same as found no drift.
    failures.push(`type drift: parsed ${canonical.length} canonical and ${aliases.length} alias types from the web schema — the parse is broken, not the lists`);
  } else {
    const want = [...canonical, ...aliases].sort();
    const have = [...NODE_TYPES].sort();
    const missing = want.filter((t) => !have.includes(t));
    const extra = have.filter((t) => !want.includes(t));
    if (missing.length || extra.length) {
      failures.push(
        `type drift: api NODE_TYPES vs web schemas — ` +
        `${missing.length ? `web has ${missing.join(", ")} and the api rejects them; ` : ""}` +
        `${extra.length ? `the api accepts ${extra.join(", ")} with no detail schema` : ""}`);
    } else {
      pass++;
    }
  }

  // ── the same list again, from the third place that holds it ──────────────
  // INFRA_META is what the type picker is built from (InfraTypeDialog
  // maps over it). NODE_TYPES vs TYPE_DETAIL above says a type has a detail
  // schema; it says nothing about whether anyone can choose it. All three of
  // k8s_cronjob, external_service and hosted_app shipped accepted by the api,
  // with full schemas, and absent from the picker — the check above passed on
  // all three, because it compares the two lists that agreed.
  //
  // Symptoms of the gap, none of which fail anything: the type is unreachable
  // for an operator (only a sync can set it), a node that already has one
  // renders it as a raw string under "Other", and defaultProbeType falls back
  // to "tcp" — a port check on a CronJob, which has no port.
  {
    const metaBlock = schema.slice(schema.indexOf("export const INFRA_META"));
    const picker = [...metaBlock.slice(0, metaBlock.indexOf("\n};")).matchAll(/^ {2}([a-z0-9_]+):\s*\{/gm)]
      .map((m) => m[1]);
    if (picker.length === 0) {
      failures.push("picker drift: parsed 0 entries from INFRA_META — the parse is broken, not the list");
    } else {
      const unpickable = canonical.filter((t) => !picker.includes(t));
      const noSchema = picker.filter((t) => !canonical.includes(t));
      // An alias here would put two cards on screen for one type.
      const aliased = picker.filter((t) => aliases.includes(t));
      if (unpickable.length || noSchema.length || aliased.length) {
        failures.push(
          `picker drift: INFRA_META vs TYPE_DETAIL — ` +
          `${unpickable.length ? `${unpickable.join(", ")} cannot be picked in the UI; ` : ""}` +
          `${noSchema.length ? `${noSchema.join(", ")} is offered with no detail schema; ` : ""}` +
          `${aliased.length ? `${aliased.join(", ")} is an alias and would show a duplicate card` : ""}`);
      } else {
        pass++;
      }

      // A category missing from the order list is omitted from the
      // picker, so check every declared category.
      const detailSrc = readFileSync(
        new URL("../web/src/features/lab/InfraTypeDialog.tsx", import.meta.url), "utf8");
      const orderLine = detailSrc.match(/const categories = \[([^\]]*)\]/);
      if (!orderLine) {
        failures.push("picker drift: categories not found in InfraTypeDialog.tsx — cannot check category order");
      } else {
        const known = [...orderLine[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
        const cats = [...new Set([...metaBlock.slice(0, metaBlock.indexOf("\n};"))
          .matchAll(/category:\s*"([^"]+)"/g)].map((m) => m[1]))];
        const unordered = cats.filter((c) => !known.includes(c));
        if (unordered.length) {
          failures.push(`picker drift: category ${unordered.join(", ")} is not in categories — those options are missing from the picker`);
        } else {
          pass++;
        }
      }
    }
  }
}

// ── Programs that are checked through their own API ────────────────────────
const ollama = { type: "ollama", url: "http://192.0.2.30:11434" };
const patchCheck = (id, probe) => validateNode({ meta: { softwareProbes: { [id]: probe } } }, { partial: true });
accepts("program check", () => patchCheck("ollama", { ...ollama, intervalMs: 60000, failureThreshold: 3 }));
accepts("program check behind a path", () => patchCheck("ollama", { ...ollama, url: "https://ai.example.com/ollama/" }));
accepts("a program may be checked over HTTP", () => patchCheck("ollama", { type: "http", url: ollama.url }));
for (const [name, id, probe] of [
  ["of another program", "vllm", ollama], ["with a key", "ollama", { ...ollama, apiKey: "sample" }],
  ["with a path of its own", "ollama", { ...ollama, path: "/api/generate" }], ["without an address", "ollama", { type: "ollama" }],
  ["with a login", "ollama", { ...ollama, url: "http://user:sample@192.0.2.30:11434" }],
  ["with a query", "ollama", { ...ollama, url: ollama.url + "/?token=sample" }],
  ["of a file", "ollama", { ...ollama, url: "file:///etc/hosts" }], ["with a broken policy", "ollama", { ...ollama, timeoutMs: 0 }],
]) rejects("program check " + name, () => patchCheck(id, probe), id === "vllm" ? "ollama" : id);
rejects("a node itself has no program check", () => validateNode({ meta: { probe: ollama } }, { partial: true }), "ollama");
rejects("no login on an inactive program check", () => validateNode({
  meta: { softwareSettings: { ollama: { endpoint: { ...ollama, url: "http://user:sample@192.0.2.30" } } } } }, { partial: true }), "ollama");

// Answers as the programs give them. Only Ollama and Magnitude were recorded
// from a running one, the others follow their source and documentation.
const json = body => [200, JSON.stringify(body)];
const answers = {
  ollama: { "/api/version": json({ version: "0.40.18" }), "/api/ps": json({ models: [
    { name: "qwen3:8b", model: "qwen3:8b", size: 6_000_000_000, size_vram: 4_500_000_000, details: { family: "qwen3" } }] }) },
  magnitude: { "/health": json({ service: "magnitude-acn", version: "0.3.44", state: { _tag: "Ready" } }) },
  strata: { "/health": json({ status: "ok" }) },
  vllm: { "/health": [200, ""], "/version": json({ version: "0.9.1" }) },
  llamacpp: { "/health": json({ status: "ok" }), "/props": json({ build_info: "b6987-1a2b3c4" }) },
  litellm: { "/health/liveliness": json("I'm alive!") },
  openwebui: { "/health": json({ status: true }), "/api/version": json({ version: "0.6.36" }) },
  comfyui: { "/system_stats": json({ system: { comfyui_version: "0.3.68" }, devices: [] }) },
  qdrant: { "/readyz": [200, "all shards are ready"], "/": json({ title: "qdrant - vector search engine", version: "1.21.0" }) },
  langfuse: { "/api/public/health": json({ status: "OK", version: "4.104.0" }) },
  n8n: { "/healthz": json({ status: "ok" }) },
};
let served = {}, asked = [];
const server = createServer((req, res) => {
  asked.push(req.method + " " + req.url);
  const [status, body, headers] = served[req.url] ?? [404, "not found"];
  if (body === undefined) return; // never answers
  res.writeHead(status, headers).end(body);
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const base = "http://127.0.0.1:" + server.address().port;
const check = (type, routes, timeoutMs = 2000, url = base) => {
  served = routes; asked = [];
  return getAdapter(type).probe({ type, url }, { signal: AbortSignal.timeout(timeoutMs), timeoutMs });
};
const program = async (name, fn) => {
  try { await fn(); pass++; } catch (e) { failures.push(`${name}: ${e.message}`); }
};
const versions = { ollama: "0.40.18", magnitude: "0.3.44", vllm: "0.9.1", llamacpp: "b6987-1a2b3c4", openwebui: "0.6.36",
  comfyui: "0.3.68", qdrant: "1.21.0", langfuse: "4.104.0" };
await program("every program has an example answer", () => assert.deepEqual(Object.keys(answers).sort(), Object.keys(programApis).sort()));
for (const [type, routes] of Object.entries(answers)) await program(type + " answers", async () => {
  const result = await check(type, routes);
  assert.equal(result.status, "ok");
  assert.equal(result.observed[type + "Version"], versions[type]);
  assert.equal(result.message, versions[type] ? "version " + versions[type] : "HTTP 200");
  // Nothing else is asked for, so nothing runs a model.
  assert.deepEqual(asked.sort(), Object.keys(routes).map(path => "GET " + path).sort());
});
await program("models in memory, and the part on the GPU", async () => {
  assert.deepEqual((await check("ollama", answers.ollama)).observed.loadedModels, [{ name: "qwen3:8b", size: 6_000_000_000, gpu: 75 }]);
  const idle = await check("ollama", { ...answers.ollama, "/api/ps": json({ models: [] }) });
  assert.deepEqual([idle.status, idle.observed.loadedModels], ["ok", []]);
  const many = Array.from({ length: 50 }, (_, i) => ({ name: "m" + i, size: 1, size_vram: 0 }));
  assert.equal((await check("ollama", { ...answers.ollama, "/api/ps": json({ models: many }) })).observed.loadedModels.length, 20);
});
await program("a program below a path", async () => {
  await check("strata", { "/ai/health": json({}) }, 2000, base + "/ai/");
  assert.deepEqual(asked, ["GET /ai/health"]);
});
await program("a key for the version is no fault", async () => {
  const result = await check("llamacpp", { ...answers.llamacpp, "/props": [401, "{}"] });
  assert.deepEqual([result.status, result.message, result.observed], ["ok", "HTTP 200", {}]);
});
await program("a slow or refused list of models is no fault", async () => {
  for (const ps of [[503, "busy"], [200, undefined]]) {
    const result = await check("ollama", { ...answers.ollama, "/api/ps": ps }, 300);
    assert.deepEqual([result.status, result.observed], ["ok", { ollamaVersion: "0.40.18" }]);
  }
});
const page = [200, "<!doctype html><title>sign in</title>"];
for (const [name, type, routes, message] of [
  ["a web page", "ollama", { "/api/version": page, "/api/ps": page }, "another program answers"],
  ["a program with a version but no models", "ollama", { "/api/version": json({ version: "0.6.36" }) }, "another program answers"],
  ["a version that is not one", "langfuse", { "/api/public/health": json({ version: "<img src=x>" }) }, "another program answers"],
  ["an answer without end", "magnitude", { "/health": [200, JSON.stringify({ version: "1.0.0", pad: "x".repeat(300_000) })] }, "another program answers"],
  ["a program that is starting", "llamacpp", { "/health": [503, "{}"] }, "HTTP 503"],
  ["a key for everything", "strata", { "/health": [401, "{}"] }, "HTTP 401"],
  ["a redirect", "strata", { "/health": [302, "", { location: "/elsewhere" }], "/elsewhere": json({}) }, "HTTP 302"],
  ["no answer in time", "strata", { "/health": [200, undefined] }, "timeout after 300ms"],
]) await program(name, async () => {
  const result = await check(type, routes, 300);
  assert.deepEqual([result.status, result.message, result.observed], ["err", message, undefined]);
  assert.ok(!asked.includes("GET /elsewhere"));
});
server.closeAllConnections();
server.close();

if (failures.length) {
  console.error(`validate: ${failures.length} failure(s), ${pass} passed\n`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`validate: ${pass} checks passed`);
