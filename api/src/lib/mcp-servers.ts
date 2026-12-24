// What Dorack keeps about an MCP server. Shared by the check, the validator
// and the web editors.
//
// Such a server has no product name to register it by, and one node can run
// several. So each is stored like a program somebody typed in, with these
// facts beside its name. See lib/custom-software.ts.
import { plainUrl } from "./program-apis.js";

export const mcpTransports = ["http", "sse", "stdio"] as const;
export interface McpServer {
  transport: typeof mcpTransports[number];
  made?: string; // "Python · FastMCP"
  repo?: string;
  // Only where the server cannot be asked: behind a login, or without an address.
  tools?: number;
  client?: string; // the AI program that starts it, with stdio
}

// What a check reads. A server that wants a login tells nothing else.
export interface McpReading { transport?: "http" | "sse"; spec?: string; version?: string; tools?: number; auth?: boolean }

const plain = (value: unknown, max: number) => value === undefined ||
  typeof value === "string" && value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);

export function validMcp(value: unknown): value is McpServer {
  const m = value as McpServer;
  return !!m && typeof m === "object" && mcpTransports.includes(m.transport) &&
    plain(m.made, 80) && plain(m.client, 80) && plain(m.repo, 300) && !/:\/\/[^/]*@/.test(m.repo ?? "") &&
    (m.tools === undefined || Number.isInteger(m.tools) && m.tools >= 0 && m.tools <= 9999) &&
    Object.keys(m).every(key => ["transport", "made", "repo", "tools", "client"].includes(key));
}

// Kept as typed. To many servers /mcp and /mcp/ are not the same.
export function mcpUrl(value: unknown): string | undefined {
  const url = plainUrl(value);
  return url && url.origin + url.pathname;
}
