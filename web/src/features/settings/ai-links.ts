import type { TFunction } from "i18next";

export type Mode = "read" | "propose" | "direct";
export type Link = { id: string; uids: string[]; last: string | null; expires: string; pending: boolean; deadline: string; paused: boolean; suspended: boolean; revoked: boolean;
  /** Where it was sent back to, or its name if it has one. */
  app: string;
  /** Only a connection by token has a name, and the app that it was made for. */
  name: string | null; client: TokenApp | null; seen: string | null; seenFrom: string | null;
  books: boolean; booksOn: boolean; monitoringOn: boolean; nodesOn: boolean; usage: boolean | null; events: boolean | null; bookMode: Mode | null; nodeMode: Mode | null; proposals: number; nodeProposals: number;
  /** Whose it is. Only they decide what it may do, but every administrator can stop it. */
  mine: boolean; maker: string | null };
export type State = { endpoint: string | null; missing: string[]; tokens: boolean; generation: number; locked: boolean; rows: Link[] };
/** What the answer to a new token says. It is not kept anywhere. */
export type Made = { id: string; token: string; app: TokenApp; name: string; again: boolean; countsOnly: boolean };

export const TOKEN_APPS = ["cursor", "vscode", "code", "codex", "gemini", "n8n", "other"] as const;
export type TokenApp = typeof TOKEN_APPS[number];
const NAMES: Partial<Record<TokenApp, string>> = { cursor: "Cursor", vscode: "VS Code", code: "Claude Code", codex: "Codex CLI", gemini: "Gemini CLI", n8n: "n8n" };
export const nameOfApp = (t: TFunction, app: TokenApp | null) => (app && NAMES[app]) ?? t("aiToken.other");
/** The name that somebody gave it, or what is known of the app. */
export const nameOfLink = (t: TFunction, app: string) => app === "Local MCP" ? t("ai.local") : app;
/** The app and how it connects, without the app where the name already says it. */
export const wayOfLink = (t: TFunction, row: Link) => !row.name ? t("aiToken.login") : nameOfApp(t, row.client) === row.name ? t("aiToken.token") : `${nameOfApp(t, row.client)} · ${t("aiToken.token")}`;

const DAY = 86_400_000;
export type Standing = "active" | "paused" | "pending" | "expired" | "suspended" | "revoked";
export function standingOf(row: Link, now = Date.now()): Standing {
  return row.revoked ? "revoked" : row.suspended ? "suspended" : Date.parse(row.expires) <= now || (row.pending && Date.parse(row.deadline) <= now) ? "expired" : row.paused ? "paused" : row.pending ? "pending" : "active";
}
export const endsSoon = (row: Link, now = Date.now()) => Date.parse(row.expires) - now <= 3 * DAY;

export async function api<T>(path = "", body?: object): Promise<T> {
  const res = await fetch("/api/ai" + path, {
    method: body ? "POST" : "GET", cache: "no-store", credentials: "same-origin", redirect: "error",
    headers: { "X-Dorack-UI": "ai", ...(body && { "Content-Type": "application/json" }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({})) as { error?: string };
    throw new Error(res.status === 409 ? "changed" : error === "reauth" || error === "limit" ? error : "error");
  }
  return res.json();
}

/** What goes into the settings of an app. Where the app can ask for the token, it is not in there. */
export function settingsFor(app: TokenApp, url: string, token: string): { where: string; text: string } | null {
  const json = (value: object) => JSON.stringify(value, null, 2), headers = { Authorization: "Bearer " + token };
  switch (app) {
    case "cursor": return { where: "~/.cursor/mcp.json", text: json({ mcpServers: { dorack: { url, headers } } }) };
    case "gemini": return { where: "~/.gemini/settings.json", text: json({ mcpServers: { dorack: { httpUrl: url, headers } } }) };
    case "vscode": return { where: "MCP: Open User Configuration", text: json({ inputs: [{ type: "promptString", id: "dorack-token", description: "Dorack token", password: true }],
      servers: { dorack: { type: "http", url, headers: { Authorization: "Bearer ${input:dorack-token}" } } } }) };
    case "codex": return { where: "~/.codex/config.toml", text: `[mcp_servers.dorack]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }` };
    case "code": return { where: "", text: `claude mcp add --transport http --scope user dorack ${url} --header "Authorization: Bearer ${token}"` };
    default: return null;
  }
}
