import { sql } from "drizzle-orm";

export const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
/** What the link l of an AI connection is called by: the name somebody gave it, or where it is sent back to. */
export const linkFrom = sql`coalesce(l.name, l.redirect_uri)`;
/** The app of an AI connection, or the name of the connection if it has one. */
export const clientLabel = (from: string) => from === CLAUDE ? "Claude" : from.startsWith("http://") ? "Local MCP" : from;
