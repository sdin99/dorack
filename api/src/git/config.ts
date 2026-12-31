// Git config resolution. Env vars (`DORACK_GIT_*`) take precedence over
// the DB row written from the Settings UI — so an operator can pin
// values via k8s secret / Helm values without the UI being able to
// overwrite them, while a public self-hoster can do everything from the
// UI without touching env.
//
// Source-aware (`getConfigSource`) lets the UI render env-pinned fields
// as read-only with a small "(env)" badge so the user understands why
// the input is locked.

import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { gitConfig } from "../db/schema.js";
import type { GitConfig } from "./client.js";
import { decryptToken } from "./crypto.js";

const ENV = {
  ENABLED: process.env.DORACK_GIT_ENABLED, // string "true" | "false" | undefined
  REMOTE: process.env.DORACK_GIT_REMOTE || undefined,
  BRANCH: process.env.DORACK_GIT_BRANCH || undefined,
  USERNAME: process.env.DORACK_GIT_USERNAME || undefined,
  TOKEN: process.env.DORACK_GIT_TOKEN || undefined,
  AUTHOR_NAME: process.env.DORACK_GIT_AUTHOR_NAME || undefined,
  AUTHOR_EMAIL: process.env.DORACK_GIT_AUTHOR_EMAIL || undefined,
} as const;

interface DbRow {
  enabled: boolean;
  remote: string | null;
  branch: string | null;
  username: string | null;
  token: string | null;
  authorName: string | null;
  authorEmail: string | null;
}

async function readDbRow(): Promise<DbRow | null> {
  const rows = await db.select().from(gitConfig).where(eq(gitConfig.id, 1)).limit(1);
  return rows[0] ?? null;
}

/** "https://name:token@host/x" is an address and a login. The login is a secret like the token, and is kept and answered like it. */
export function splitRemote(address: string): { remote: string; name?: string; password?: string } {
  const [all, scheme, login] = /^(https?:\/\/)([^/?#]*)@/i.exec(address) ?? [];
  if (!all) return { remote: address };
  const plain = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } }, at = login.indexOf(":");
  return { remote: scheme + address.slice(all.length), name: plain(at < 0 ? login : login.slice(0, at)) || undefined, password: at < 0 ? undefined : plain(login.slice(at + 1)) || undefined };
}

// Returns the effective config the GitClient should use. Returns null
// when storage mode is "local file" (enabled=false) or when no remote
// URL is set anywhere. The caller treats both cases as "git infra
// idle".
// ‼ The ONE place env and the stored row are combined.
//
// There were two, and they disagreed: this one put env first, and
// GET /api/git/config put the row first. On an instance with both set, the
// Settings screen showed one remote while git pushed to another — silently,
// and `remote` is the worst field for that: the commit succeeds and lands in
// a repository nobody was watching. A row written first with env arriving
// later, which the "env-pinned fields are read-only" guard does not cover,
// is a normal order of events and was the state of the dev instance.
//
// Both callers go through here now. Which order is right matters less than
// there being one of them.
export function resolveFields(row: DbRow | null): {
  remote: string;
  branch: string;
  username?: string;
  token?: string;
  authorName?: string;
  authorEmail?: string;
} {
  // DB-stored token is encrypted (or legacy plaintext for rows written
  // before the encryption landed). Env-supplied tokens are always raw.
  const token = ENV.TOKEN ?? decryptToken(row?.token ?? null);
  const { remote, name, password } = splitRemote(ENV.REMOTE ?? row?.remote ?? "");
  return {
    remote,
    branch: ENV.BRANCH ?? row?.branch ?? "main",
    // A name alone is a token, the way GitHub takes it, unless there is one.
    username: (password || token ? name : undefined) ?? ENV.USERNAME ?? row?.username ?? undefined,
    token: password ?? token ?? name,
    authorName: ENV.AUTHOR_NAME ?? row?.authorName ?? undefined,
    authorEmail: ENV.AUTHOR_EMAIL ?? row?.authorEmail ?? undefined,
  };
}

// What the UI should display: the same resolution, without the enabled gate,
// because the form has to show stored values while storage mode is "local".
export async function getDisplayConfig() {
  return resolveFields(await readDbRow());
}

export async function loadGitConfig(): Promise<GitConfig | null> {
  if (!(await isGitEnabled())) return null;
  const fields = resolveFields(await readDbRow());
  if (!fields.remote) return null;
  return fields;
}

// Whether the user (or operator) has flipped storage to "git sync".
// Env overrides the DB toggle so devops can pin a deployment on.
export async function isGitEnabled(): Promise<boolean> {
  if (ENV.ENABLED === "true") return true;
  if (ENV.ENABLED === "false") return false;
  const row = await readDbRow();
  return Boolean(row?.enabled);
}

export type FieldSource = "env" | "db" | null;
export interface ConfigSource {
  enabled: FieldSource;
  remote: FieldSource;
  branch: FieldSource;
  username: FieldSource;
  token: FieldSource;
  authorName: FieldSource;
  authorEmail: FieldSource;
}

// Per-field provenance so the UI can label env-pinned fields read-only.
export async function getConfigSource(): Promise<ConfigSource> {
  const row = await readDbRow();
  function pick(envVal: string | undefined, dbVal: string | null | undefined): FieldSource {
    if (envVal) return "env";
    if (dbVal) return "db";
    return null;
  }
  return {
    enabled:
      ENV.ENABLED === "true" || ENV.ENABLED === "false" ? "env" :
      row?.enabled !== undefined ? "db" : null,
    remote: pick(ENV.REMOTE, row?.remote),
    branch: pick(ENV.BRANCH, row?.branch),
    username: pick(ENV.USERNAME, row?.username),
    token: pick(ENV.TOKEN, row?.token),
    authorName: pick(ENV.AUTHOR_NAME, row?.authorName),
    authorEmail: pick(ENV.AUTHOR_EMAIL, row?.authorEmail),
  };
}

export type SaveablePatch = Partial<{
  enabled: boolean;
  remote: string | null;
  branch: string | null;
  username: string | null;
  token: string | null;
  authorName: string | null;
  authorEmail: string | null;
}>;

// Upserts the UI-supplied values into the single-row table. Fields not in
// the patch are left untouched; fields explicitly set to null clear the
// stored value (the UI uses this to "remove" a token without env
// fallback). Env-pinned fields are silently no-op'd in routes/git.ts.
export async function saveGitConfig(patch: SaveablePatch): Promise<void> {
  const values = { id: 1, ...patch, updatedAt: new Date() };
  await db
    .insert(gitConfig)
    .values(values)
    .onConflictDoUpdate({
      target: gitConfig.id,
      set: { ...patch, updatedAt: new Date() },
    });
}
