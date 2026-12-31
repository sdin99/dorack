export const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
/** The app of an AI connection, by where it is sent back to. */
export const clientLabel = (redirect: string) => redirect === CLAUDE ? "Claude" : "Local MCP";
