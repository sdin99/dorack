// Checks an MCP server the way an AI program would connect to it, and reads
// what it says about itself. It lists the tools and never calls one.
//
// The current specification has no session: every request stands alone. Older
// servers want an initialize first, and the oldest answer over a second
// connection (HTTP+SSE). Which one a server speaks is found by asking, as the
// specification describes under backward compatibility.
//
// Dorack keeps no token. A server that wants one has still answered.

import { mcpUrl, type McpReading } from "../../lib/mcp-servers.js";
import type { ProbeAdapter, ProbeResult } from "../types.js";
import { errMsg } from "./http.js";

const CURRENT = "2026-07-28";
const LEGACY = "2025-11-25"; // the newest that starts with initialize
const MAX_BYTES = 4 * 1024 * 1024; // a hundred tools with their schemas
const MAX_PAGES = 50;
const client = { name: "Dorack", version: "1" };

type Bag = Record<string, unknown>;
const bag = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Bag;
interface Reply { status: number; message?: Bag; session?: string }
type Ask = (method: string, params: Bag) => Promise<Reply>;
interface Server { transport: "http" | "sse"; ask: Ask; about: Bag; spec: string; info: unknown; latencyMs: number; close?: () => void }

class Refused extends Error {}
class NeedsLogin extends Error {}

// Asking an old server the new way every time would fill its log with errors.
// It is asked again after a while, since it may have been updated.
const old = new Map<string, number>();
const ASK_AGAIN = 60 * 60 * 1000;

export const mcpAdapter: ProbeAdapter = {
  type: "mcp",
  async probe(config, ctx): Promise<ProbeResult> {
    const url = mcpUrl(config.url);
    if (!url) return { status: "unknown", message: "MCP check needs an address" };
    const start = performance.now();
    let server: Server | undefined;
    try {
      server = await connect(url, ctx.signal, ctx.timeoutMs);
      const mcp = about(server);
      try {
        // A server may offer documents or prompts only.
        mcp.tools = bag(server.about.capabilities).tools ? await countTools(server.ask) : 0;
      } catch (e) {
        if (e instanceof NeedsLogin) return login(server.latencyMs, mcp);
        // The collector keeps the last count.
        return { status: "warn", latencyMs: server.latencyMs, message: "tools could not be listed" };
      }
      return { status: "ok", latencyMs: server.latencyMs, message: "connected", observed: { mcp } };
    } catch (e) {
      const latencyMs = since(start);
      if (e instanceof NeedsLogin) return login(latencyMs, {});
      return { status: "err", latencyMs, message: ctx.signal.aborted ? `timeout after ${ctx.timeoutMs}ms`
        : e instanceof Refused ? e.message : errMsg(e) };
    } finally {
      server?.close?.();
    }
  },
};

const since = (start: number) => Math.round(performance.now() - start);
const login = (latencyMs: number, mcp: McpReading): ProbeResult =>
  ({ status: "ok", latencyMs, message: "login required", observed: { mcp: { ...mcp, auth: true } } });

async function connect(url: string, signal: AbortSignal, timeoutMs: number): Promise<Server> {
  if ((old.get(url) ?? 0) < Date.now()) {
    old.delete(url);
    // An old server may never answer a method it does not know. Leave time for it.
    const server = await current(url, AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(timeoutMs / 3))]), signal)
      .catch(e => { if (e instanceof NeedsLogin || signal.aborted || !timedOut(e)) throw e; });
    if (server) return server;
  }
  const server = await legacy(url, signal);
  if (old.size >= 1000) old.clear();
  old.set(url, Date.now() + ASK_AGAIN);
  return server;
}
const timedOut = (e: unknown) => e instanceof Error && e.name === "TimeoutError";

async function current(url: string, first: AbortSignal, signal: AbortSignal): Promise<Server | undefined> {
  const ask = (method: string, params: Bag, until = signal) => post(url, {
    id: 1, method, params: { ...params, _meta: {
      "io.modelcontextprotocol/protocolVersion": CURRENT,
      "io.modelcontextprotocol/clientInfo": client,
      "io.modelcontextprotocol/clientCapabilities": {},
    } },
  }, until, { "MCP-Protocol-Version": CURRENT, "Mcp-Method": method });
  const start = performance.now();
  const { message } = await ask("server/discover", {}, first);
  const result = bag(message?.result);
  if (!Array.isArray(result.supportedVersions)) return;
  return { transport: "http", ask, about: result, spec: CURRENT, latencyMs: since(start),
    info: bag(result._meta)["io.modelcontextprotocol/serverInfo"] };
}

const hello = { protocolVersion: LEGACY, capabilities: {}, clientInfo: client };

async function legacy(url: string, signal: AbortSignal): Promise<Server> {
  const start = performance.now();
  const reply = await post(url, { id: 1, method: "initialize", params: hello }, signal);
  const result = bag(reply.message?.result);
  if (typeof result.protocolVersion !== "string") {
    // These are the answers of a server that takes no request at this address.
    if ([400, 404, 405].includes(reply.status)) return twoConnections(url, signal, reply);
    throw refusal(reply);
  }
  const latencyMs = since(start);
  const headers = { "MCP-Protocol-Version": result.protocolVersion, ...(reply.session && { "Mcp-Session-Id": reply.session }) };
  await post(url, { method: "notifications/initialized" }, signal, headers);
  let id = 1;
  return { transport: "http", about: result, spec: result.protocolVersion, info: result.serverInfo, latencyMs,
    ask: (method, params) => post(url, { id: ++id, method, params }, signal, headers),
    // Otherwise the server would collect one for every check.
    close: () => { if (reply.session) void fetch(url, { method: "DELETE", headers, redirect: "manual", signal: AbortSignal.timeout(3000) })
      .then(res => res.body?.cancel()).catch(() => undefined); } };
}

// Requests go to an address the server names, and the answers come back over
// the connection that stays open.
async function twoConnections(url: string, signal: AbortSignal, before: Reply): Promise<Server> {
  const start = performance.now();
  const closed = new AbortController();
  const until = AbortSignal.any([signal, closed.signal]);
  try {
    const res = await fetch(url, { headers: { Accept: "text/event-stream" }, redirect: "manual", signal: until });
    if (res.status === 401) throw new NeedsLogin();
    if (!res.ok || !streams(res)) throw refusal(res.ok ? { status: res.status } : before);
    const events = read(res);
    const first = (await events.next()).value;
    const to = first?.event === "endpoint" && URL.canParse(first.data, url) ? new URL(first.data, url) : undefined;
    if (!to || to.origin !== new URL(url).origin) throw refusal({ status: res.status });
    let id = 0;
    const ask: Ask = async (method, params) => {
      const { status } = await post(to.href, { id: ++id, method, params }, until);
      if (status >= 300) return { status };
      for (let next = await events.next(); !next.done; next = await events.next()) {
        const message = parse(next.value.data);
        if (message.id === id && ("result" in message || "error" in message)) return { status, message };
      }
      return { status };
    };
    const reply = await ask("initialize", hello);
    const result = bag(reply.message?.result);
    if (typeof result.protocolVersion !== "string") throw refusal(reply);
    await post(to.href, { method: "notifications/initialized" }, until);
    return { transport: "sse", ask, about: result, spec: result.protocolVersion, info: result.serverInfo, latencyMs: since(start),
      close: () => closed.abort() };
  } catch (e) {
    closed.abort();
    throw e;
  }
}

function refusal({ status, message }: Reply) {
  if (status >= 300 && status < 400) return new Refused(`redirected (HTTP ${status})`);
  if (message?.error) return new Refused(`MCP error ${Number(bag(message.error).code) || "without a code"}`);
  // Most often the path is missing: servers usually answer at /mcp.
  return new Refused(status < 300 || status === 404 || status === 405 ? "no MCP server at this address" : `HTTP ${status}`);
}

async function countTools(ask: Ask) {
  let count = 0;
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const reply = await ask("tools/list", cursor === undefined ? {} : { cursor });
    const { tools, nextCursor } = bag(reply.message?.result);
    if (!Array.isArray(tools)) throw refusal(reply);
    count += tools.length;
    // An empty string is a page like any other.
    if (typeof nextCursor !== "string" || nextCursor === cursor) break;
    cursor = nextCursor;
  }
  return count;
}

function about({ transport, spec, info }: Server): McpReading {
  const text = (value: unknown) => typeof value === "string" && /^[^\u0000-\u001f\u007f]{1,64}$/.test(value.trim()) ? value.trim() : undefined;
  return { transport, spec: text(spec), version: text(bag(info).version) };
}

async function post(url: string, body: Bag, signal: AbortSignal, headers: Record<string, string> = {}): Promise<Reply> {
  const res = await fetch(url, {
    method: "POST", signal, redirect: "manual",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", ...body }),
  });
  if (res.status === 401) {
    await res.body?.cancel();
    throw new NeedsLogin();
  }
  const session = res.headers.get("mcp-session-id") ?? undefined;
  // Without an id nothing is asked, so nothing is answered.
  if (body.id === undefined || res.status === 202) {
    await res.body?.cancel();
    return { status: res.status, session };
  }
  if (!streams(res)) return { status: res.status, session, message: parse(await whole(res)) };
  for await (const { data } of read(res)) {
    const message = parse(data);
    // The server may say other things first.
    if (message.id === body.id && ("result" in message || "error" in message)) return { status: res.status, session, message };
  }
  return { status: res.status, session };
}

const streams = (res: Response) => /^text\/event-stream\b/i.test(res.headers.get("content-type") ?? "");
function parse(text: string): Bag {
  try { return bag(JSON.parse(text)); } catch { return {}; }
}

async function* chunks(res: Response) {
  const decoder = new TextDecoder();
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Refused("the answer is too large"); // also ends the transfer
    yield decoder.decode(chunk, { stream: true });
  }
}
async function whole(res: Response) {
  let text = "";
  for await (const part of chunks(res)) text += part;
  return text;
}

// Server-sent events: lines of "field: value", and an empty line after each event.
async function* read(res: Response) {
  let rest = "", event = "", data: string[] = [];
  for await (const part of chunks(res)) {
    const lines = (rest + part).split(/\r\n|\n|\r(?!$)/);
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line) {
        if (data.length) yield { event: event || "message", data: data.join("\n") };
        event = "";
        data = [];
        continue;
      }
      const [, field, value = ""] = line.match(/^([^:]*)(?:: ?(.*))?$/s)!;
      if (field === "event") event = value;
      if (field === "data") data.push(value);
    }
  }
}
