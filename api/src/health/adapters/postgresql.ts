import postgres from "postgres";
import type { ProbeAdapter } from "../types.js";

interface Target {
  nodeId: string;
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  tls?: boolean;
}

// Treat the entire list as unavailable on malformed or ambiguous configuration.
// Never include the input or a JSON parser error in diagnostics.
function readTargets(): Target[] {
  try {
    const list = JSON.parse(process.env.SORACK_PG_TARGETS || "[]");
    const seen = new Set<string>();
    if (!Array.isArray(list)) return [];
    for (const p of list) {
      if (!p || ![p.nodeId, p.host, p.database, p.username, p.password].every(
        v => typeof v === "string" && v.trim() && !v.includes("\0")
      ) || /[@/,\s]/.test(p.host) || p.database.includes("://") || seen.has(p.nodeId) ||
        !Number.isInteger(p.port) || p.port < 1 || p.port > 65535 ||
        (p.tls !== undefined && typeof p.tls !== "boolean")) return [];
      seen.add(p.nodeId);
    }
    return list;
  } catch { return []; }
}

export function publicPostgresTargets(nodes: { id: string }[]) {
  const ids = new Set(nodes.map(n => n.id));
  return readTargets().filter(p => ids.has(p.nodeId))
    .map(({ nodeId, host, port, database }) => ({ nodeId, host, port, database }));
}

export const postgresqlAdapter: ProbeAdapter = {
  type: "postgresql",
  async probe(config, { node, signal, timeoutMs }) {
    // Never route a saved credential to an address provided by a client.
    const p = readTargets().find(t => t.nodeId === node.id);
    if (!p || config.host !== p.host || config.port !== p.port || config.database !== p.database) {
      return { status: "unknown", message: "PostgreSQL target unavailable" };
    }
    const started = Date.now();
    const limit = Math.max(1, Math.min(timeoutMs, 15000));
    if (signal.aborted) return { status: "err", message: "PostgreSQL check timed out" };
    try {
      const sql = postgres({
        host: p.host, port: p.port, database: p.database, username: p.username, password: p.password,
        ssl: p.tls === false ? false : { rejectUnauthorized: true },
        max: 1, prepare: false, fetch_types: false, connect_timeout: Math.ceil(limit / 1000),
        onnotice: () => {},
        connection: {
          application_name: "dorack", search_path: "pg_catalog",
          default_transaction_read_only: true, statement_timeout: limit,
        },
      });
      const stop = () => { void sql.end({ timeout: 0 }).catch(() => {}); };
      signal.addEventListener("abort", stop, { once: true });
      try {
        const [row] = await sql`
          SELECT current_setting('server_version') AS version,
                 pg_size_pretty(pg_database_size(current_database())) AS size,
                 pg_is_in_recovery() AS recovery,
                 numbackends AS connections
          FROM pg_stat_database WHERE datname = current_database()
        `;
        if (!row || signal.aborted) throw new Error();
        return {
          status: "ok", latencyMs: Date.now() - started,
          observed: {
            pgVersion: String(row.version).split(/\s+/)[0], pgCheckedAt: new Date().toISOString(),
            dbSize: row.size, connections: row.connections, pgRecovery: row.recovery,
          },
        };
      } finally {
        signal.removeEventListener("abort", stop);
        await sql.end({ timeout: 0 });
      }
    } catch {
      return { status: "err", message: signal.aborted ? "PostgreSQL check timed out" : "PostgreSQL check failed" };
    }
  },
};
