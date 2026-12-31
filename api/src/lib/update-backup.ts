// On Kubernetes a backup can be made before a new version starts (deploy/backup).
// Dorack does not run yet at that moment, so the version before it writes down
// here what has to be saved.

import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import distribution from "../distribution.json" with { type: "json" };
import type { UpdateBackup } from "../agents/release.js";
import { env } from "./env.js";

let state: UpdateBackup = "off";
export const updateBackup = () => state;

/** Once this version runs. */
export async function noteForBackup(folder = process.env.DORACK_BACKUP_STATE, version: string = distribution.version) {
  if (!folder) return;
  state = "unable";
  try {
    const next = join(folder, ".running");
    await writeFile(next, [version, env.POSTGRES_HOST, env.POSTGRES_PORT, env.POSTGRES_DB, ""].join("\n"));
    await rename(next, join(folder, "running"));
    const client = Number(await readFile(join(folder, "pg_dump"), "utf8"));
    const [row] = await db.execute<{ server: number }>(sql`SELECT current_setting('server_version_num')::int / 10000 AS server`);
    if (client >= row!.server) state = "on";
    else console.warn(`[backup] pg_dump ${client} cannot back up PostgreSQL ${row!.server}. Set a newer postgres image in the overlay, or the next update stops there.`);
  } catch (e) {
    console.warn("[backup] the next update cannot back up:", (e as Error).message);
  }
}
