// Wire format for Dorack's single stateless, argument-free tool. Both eras
// share the same authentication, permission checks, read quota and audit.
import type { IncomingMessage } from "node:http";

export const legacy = ["2025-11-25", "2025-06-18", "2025-03-26"];
const current = "2026-07-28";
export const supportedVersions = [current, ...legacy];

type Fields = Record<string, unknown>;
type Id = string | number;
const isObject = (value: unknown): value is Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function reject(code: number, message: string, id?: Id, data?: object) {
  return { kind: "reject", body: { jsonrpc: "2.0", id, error: { code, message, data } } } as const;
}

// Comparing the canonical encoding also rejects malformed Base64 without
// decoding arbitrary data or reflecting header contents in an error.
function matchesName(header: string | undefined, value: unknown) {
  if (typeof value !== "string" || !header || /[^\t\x20-\x7e]/.test(header)) return false;
  if (header.startsWith("=?base64?") && header.endsWith("?=")) {
    return header === "=?base64?" + Buffer.from(value, "utf8").toString("base64") + "?=";
  }
  return header === value;
}

export function decodeMcp(text: string, headers: IncomingMessage["headersDistinct"]) {
  let msg: unknown;
  try { msg = JSON.parse(text); } catch { return reject(-32700, "Parse error"); }
  if (!isObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" ||
      "result" in msg || "error" in msg) return reject(-32600, "Invalid request");

  const { id, method } = msg;
  const version = headers["mcp-protocol-version"]?.[0];
  const headerMethod = headers["mcp-method"]?.[0];
  const headerName = headers["mcp-name"]?.[0];
  if (id !== undefined && typeof id !== "string" && !(typeof id === "number" && Number.isSafeInteger(id))) {
    return reject(-32600, "Invalid request");
  }
  const invalid = () => reject(-32602, "Invalid params", id);
  const mismatch = () => reject(-32020, "Header mismatch", id);
  if (["mcp-protocol-version", "mcp-method", "mcp-name"].some(h => (headers[h]?.length ?? 0) > 1)) {
    return mismatch();
  }
  const params = msg.params === undefined ? {} : msg.params;
  if (!isObject(params)) return invalid();
  const meta = params._meta === undefined ? {} : params._meta;
  if (!isObject(meta)) return invalid();
  const declared = meta["io.modelcontextprotocol/protocolVersion"];
  const clientCapabilities = meta["io.modelcontextprotocol/clientCapabilities"];
  const modern = version === current;

  // A request carrying modern metadata cannot silently fall back to legacy
  // processing if a proxy drops or rewrites one of the routing headers.
  if (declared !== undefined && (declared !== version || typeof declared !== "string")) return mismatch();
  if (version !== undefined && !supportedVersions.includes(version)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(version)) return mismatch();
    return reject(-32022, "Unsupported protocol version", id, { supported: supportedVersions, requested: version });
  }
  if ((modern || headerMethod !== undefined) && headerMethod !== method) return mismatch();
  const named = method === "tools/call" || method === "prompts/get" || method === "resources/read";
  if (headerName !== undefined || (modern && named)) {
    if (!named || !matchesName(headerName, method === "resources/read" ? params.uri : params.name)) return mismatch();
  }
  if (modern && declared === undefined) return mismatch();
  if (modern ? !isObject(clientCapabilities) : clientCapabilities !== undefined) return invalid();
  if (id === undefined) {
    if (!modern && method.startsWith("notifications/")) return { kind: "notification" } as const;
    return reject(-32600, "Invalid request");
  }
  return { kind: "request", id, method, params, modern } as const;
}
