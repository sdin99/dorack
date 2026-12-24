// Synthetic data only. No credentials, live backend or configurable targets.
import { Server, type Tool } from "@modelcontextprotocol/server";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import tool from "../tool.json";
import fixtures from "../fixtures.json";

const MODERN = "2026-07-28", LEGACY = "2025-11-25";
const LIMIT = 16384, COUNT = 8;
const mode = process.env.DORACK_MOCK;
const keys = tool.outputSchema.required;
let next = 0;
type Dict = Record<string, unknown>;
const object = (v: unknown): v is Dict => !!v && typeof v === "object" && !Array.isArray(v);

// Count separators outside strings before relying on a last-key-wins parser.
function decode(raw: string): unknown {
  let members = 0;
  const value = JSON.parse(raw, (_, item) => {
    if (object(item)) members += Object.keys(item).length;
    return item;
  });
  for (const token of raw.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) if (token[0] === ":") members--;
  if (members !== 0) throw Error("Invalid request");
  return value;
}

async function read(signal: AbortSignal) {
  const f = fixtures[mode === "suite" ? next++ : 0];
  if (!f || f.approved === false || f.revoked || f.paused || (f.expiresAt ?? Infinity) <= 1 ||
      (f.scope ?? "status.summary.read") !== "status.summary.read" || (f.status ?? 200) !== 200) return;
  const delay = mode === "slow" ? 250 : f.delay;
  if (delay) await sleep(delay, undefined, { signal: AbortSignal.any([signal, AbortSignal.timeout(mode === "slow" ? 500 : 80)]) });
  const body = f.body + (f.oversize ? " ".repeat(1024) : "");
  // Match u32 wire encoding, including rejection of rounded fractions.
  if (Buffer.byteLength(body) > 1024 || /[-.eE]/.test(body.replace(/"(?:[^"\\]|\\.)*"/g, ""))) return;
  const data = decode(body);
  if (!object(data) || Object.keys(data).length !== keys.length) return;
  const counts: Record<string, number> = {};
  let sum = 0;
  for (const key of keys) {
    const n = data[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 10000) return;
    counts[key] = n;
    sum += n;
  }
  if (sum === COUNT && f.audit !== false && !signal.aborted) return counts;
}

const transportInput = new PassThrough();
const transport = new StdioServerTransport(transportInput, process.stdout, { maxBufferSize: LIMIT });
serveStdio(() => {
  const server = new Server({ name: "dorack-mock", version: "0.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler("tools/list", () => ({ tools: [tool as Tool] }));
  server.setRequestHandler("tools/call", async ({ params }, ctx) => {
    const signal = ctx.mcpReq.signal;
    const valid = params.name === tool.name && object(params.arguments) && !Object.keys(params.arguments).length;
    const counts = valid ? await read(signal).catch(() => undefined) : undefined;
    if (!counts || signal.aborted) return { isError: true, content: [{ type: "text" as const, text: "Unavailable" }] };
    return { structuredContent: counts, content: [{ type: "text" as const, text: JSON.stringify(counts) }] };
  });
  return server;
}, { transport });

const validId = (id: unknown) => typeof id === "string" || Number.isSafeInteger(id);
let legacy = false, ready = false;
function check(v: Dict) {
  const invalid = { code: -32602, message: "Invalid request" };
  const p = object(v.params) ? v.params : {};
  const method = v.method;
  if (v.jsonrpc !== "2.0" || typeof method !== "string") return invalid;
  if (!("id" in v)) {
    if (legacy && method === "notifications/initialized") { ready = true; return; }
    return method === "notifications/cancelled" ? undefined : invalid;
  }
  if (!validId(v.id)) return invalid;
  const version = object(p._meta) ? p._meta["io.modelcontextprotocol/protocolVersion"] : undefined;
  const init = method === "initialize";
  if (init || !legacy || version !== undefined) {
    const ver = init ? p.protocolVersion : version;
    if (ver !== (init ? LEGACY : MODERN) || (legacy && !init)) {
      return { code: -32022, message: "Unsupported protocol version",
        data: { supported: [MODERN, LEGACY], requested: typeof ver === "string" && /^[\d-]{10}$/.test(ver) ? ver : "unknown" } };
    }
  }
  if (init) {
    if (legacy || !object(p.capabilities) || !object(p.clientInfo) ||
        typeof p.clientInfo.name !== "string" || typeof p.clientInfo.version !== "string") return invalid;
    legacy = true;
    return;
  }
  if (legacy && !ready) return invalid;
  if (["server/discover", "ping", "tools/list"].includes(method)) return;
  if (method !== "tools/call") return { code: -32601, message: "Method not found" };
  if (p.name !== tool.name || !object(p.arguments) || Object.keys(p.arguments).length ||
      Object.keys(p).some(k => !["name", "arguments", "_meta"].includes(k))) return invalid;
}

function frame(bytes: Buffer) {
  let v: unknown;
  try { v = decode(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { /* fixed error below */ }
  const error = object(v) ? check(v) : { code: -32600, message: "Invalid request" };
  if (!error) return transportInput.write(bytes);
  if (!object(v) || "id" in v) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: object(v) && validId(v.id) ? v.id : null, error }) + "\n");
  }
  return true;
}

async function input() {
  let tail = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    const data = Buffer.concat([tail, chunk]);
    let start = 0;
    for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
      if (end + 1 - start > LIMIT) return;
      if (!frame(data.subarray(start, end + 1))) await new Promise(resolve => transportInput.once("drain", resolve));
      start = end + 1;
    }
    tail = data.subarray(start);
    if (tail.length >= LIMIT) return;
  }
}
input().finally(() => transportInput.end());
