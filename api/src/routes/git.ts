// Git operations exposed to the UI: status (for the topbar badge),
// config get/set (for the Settings panel), and the two write actions
// (pull = fetch + merge, commit-push = stage all + commit + push).
//
// All write actions return a structured `{ok, ...}` payload instead of
// throwing on known failures (non-ff, nothing to commit, auth errors) so
// the UI can render them as in-place messages rather than generic 500s.

import { Hono } from "hono";
import { gitFailure, type Keep } from "../git/client.js";
import { getGitClient } from "../git/runtime.js";
import { getConfigSource, getDisplayConfig, isGitEnabled, loadGitConfig, saveGitConfig, splitRemote, type SaveablePatch } from "../git/config.js";
import { encryptToken } from "../git/crypto.js";
import { note } from "../lib/activity.js";

export const gitRoutes = new Hono();

// Status — cheap enough to call every few seconds; the heavy operations
// (fetch / push) are explicit user actions, not status side-effects.
gitRoutes.get("/status", async (c) => {
  const client = await getGitClient();
  const status = await client.status();
  // `configured` already encodes "git mode is active + remote set"
  // (loadGitConfig returns null otherwise). We add `enabled` so the UI
  // can distinguish "local mode" from "git mode but missing config".
  const enabled = await isGitEnabled();
  return c.json({ ...status, enabled });
});

// Config — UI form values + per-field source ("env" | "db" | null) so
// env-pinned fields render read-only. Token itself is never returned;
// the UI shows a "(set)" placeholder when source !== null.
gitRoutes.get("/config", async (c) => {
  // Shows what git actually uses. Resolution lives in one place
  // (config.ts resolveFields) because it used to live in two and they
  // disagreed — see the note there. `source` says which field came from env
  // so the UI can label it, rather than this endpoint deciding differently.
  const cfg = await getDisplayConfig();
  const enabled = await isGitEnabled();
  const source = await getConfigSource();
  return c.json({
    enabled,
    remote: cfg.remote,
    branch: cfg.branch,
    username: cfg.username ?? "",
    authorName: cfg.authorName ?? "",
    authorEmail: cfg.authorEmail ?? "",
    tokenSet: Boolean(cfg.token),
    source,
  });
});

// Update DB-backed config values. Env-pinned fields are silently ignored
// (the UI already greys those out, but we double-check server-side).
gitRoutes.patch("/config", async (c) => {
  const body = (await c.req.json()) as SaveablePatch;
  const source = await getConfigSource();
  const safe: SaveablePatch = {};
  if (body.enabled !== undefined && source.enabled !== "env") safe.enabled = body.enabled;
  if (body.remote !== undefined && source.remote !== "env") safe.remote = body.remote;
  if (body.branch !== undefined && source.branch !== "env") safe.branch = body.branch;
  if (body.username !== undefined && source.username !== "env") safe.username = body.username;
  if (body.token !== undefined && source.token !== "env") {
    // Empty string clears the stored token; any non-empty value is
    // encrypted at rest with the master key (env.GIT_TOKEN_KEY).
    safe.token = body.token ? encryptToken(body.token) : null;
  }
  if (body.authorName !== undefined && source.authorName !== "env") safe.authorName = body.authorName;
  if (body.authorEmail !== undefined && source.authorEmail !== "env") safe.authorEmail = body.authorEmail;
  if (safe.remote !== undefined) {
    const now = await getDisplayConfig(), { remote, name, password } = splitRemote(safe.remote ?? "");
    // The form has the address without the login that may be stored in it.
    if (safe.remote === now.remote && safe.token === undefined) delete safe.remote;
    else if (safe.remote) {
      safe.remote = remote;
      const token = password ?? (safe.token || now.token ? undefined : name);
      if (token && source.token !== "env") safe.token = encryptToken(token);
      if (name && token !== name && source.username !== "env") safe.username = name;
    }
  }
  const client = await getGitClient();
  // Last chance to ask the old remote for anything. It may be gone already.
  if (safe.remote && safe.remote !== client.cfg?.remote) await client.completeHistory().catch(() => {});
  await saveGitConfig(safe);
  note(c, "settings.git");
  // Refresh the live client's config so a subsequent action uses the new
  // values without waiting for the next background tick.
  client.setConfig(await loadGitConfig());
  if (!client.cfg) return c.json({ ok: true });
  await client.syncRemoteUrl();
  // Saved either way. A wrong address or token is reported now, not at the
  // next background fetch.
  const check = await client.check();
  if (check.ok && (await client.isRepo())) await client.fetch().catch(() => {});
  return c.json({ ok: true, check: check.ok ? { ok: true } : check });
});

gitRoutes.post("/pull", async (c) => {
  const client = await getGitClient();
  if (!client.cfg) return c.json({ ok: false, reason: "not configured" }, 412);
  // The body is only there when it answers an earlier "overlap" result.
  const body = (await c.req.json().catch(() => null)) as Partial<Keep> | null;
  const files = Object.entries(body?.files ?? {}).filter(([, side]) => side === "here" || side === "remote");
  const keep = typeof body?.at === "string" ? { at: body.at, files: Object.fromEntries(files) } : undefined;
  try {
    const r = await client.pull(keep);
    if (r.ok) note(c, "book.pull");
    return c.json(r);
  } catch (e) {
    return c.json(gitFailure(e));
  }
});

// Clone the configured remote into an app that has no runbooks yet.
gitRoutes.post("/clone", async (c) => {
  const client = await getGitClient();
  if (!client.cfg) return c.json({ ok: false, reason: "not configured" }, 412);
  const r = await client.connect();
  if (r.ok) note(c, "settings.git");
  return c.json(r);
});

// Promote a directory that already has runbooks into a repo on the configured
// remote. Separate from /pull on purpose: pull moves a repo forward, this one
// creates it, and conflating them would mean a failed pull silently deciding
// to initialise something.
gitRoutes.post("/adopt", async (c) => {
  const client = await getGitClient();
  if (!client.cfg) return c.json({ ok: false, reason: "not configured" }, 412);
  // 200 with `{ok:false, reason, conflicts}` on a known failure, like every
  // other write action in this file — the convention at the top of it. A 409
  // reads better on its own, but the client here throws on any non-2xx and
  // discards the body, so the conflicting filenames would be lost exactly
  // when they are the whole point of the response.
  const r = await client.adopt();
  if (r.ok) note(c, "settings.git");
  return c.json(r);
});

gitRoutes.get("/branches", async (c) => {
  const client = await getGitClient();
  if (!client.cfg) return c.json({ ok: false, reason: "not configured" }, 412);
  try {
    return c.json(await client.listBranches());
  } catch (e) {
    return c.json({ ok: false, reason: String((e as Error)?.message ?? e) }, 500);
  }
});

gitRoutes.post("/branches", async (c) => {
  const client = await getGitClient();
  if (!client.cfg) return c.json({ ok: false, reason: "not configured" }, 412);
  const body = (await c.req.json()) as { name?: string };
  const name = (body.name ?? "").trim();
  if (!name) return c.json({ ok: false, reason: "name required" }, 400);
  const r = await client.createBranch(name);
  if (r.ok) note(c, "settings.git-branch", name);
  return c.json(r);
});

gitRoutes.post("/checkout", async (c) => {
  const client = await getGitClient();
  if (!client.cfg) return c.json({ ok: false, reason: "not configured" }, 412);
  const body = (await c.req.json()) as { name?: string };
  const name = (body.name ?? "").trim();
  if (!name) return c.json({ ok: false, reason: "name required" }, 400);
  const r = await client.checkoutBranch(name);
  // Successful switch → keep cfg.branch in sync so future pulls /
  // pushes target the new ref. Persist + refresh the live client.
  if (r.ok) {
    await saveGitConfig({ branch: name });
    note(c, "settings.git-branch", name);
    client.setConfig(await loadGitConfig());
  }
  return c.json(r);
});

gitRoutes.get("/diff/:id", async (c) => {
  const client = await getGitClient();
  if (!client.cfg) return c.json({ ok: false, reason: "not configured" }, 412);
  const id = c.req.param("id");
  // Runbook files live at <id>.md in the runbooks dir. Refuse path
  // separators in the id so a stray "../etc/passwd" can't escape.
  if (id.includes("/") || id.includes("\\") || id.startsWith(".")) {
    return c.json({ ok: false, reason: "invalid id" }, 400);
  }
  try {
    const r = await client.fileDiff(`${id}.md`);
    return c.json(r);
  } catch (e) {
    return c.json({ ok: false, reason: String((e as Error)?.message ?? e) }, 500);
  }
});

gitRoutes.post("/commit-push", async (c) => {
  const client = await getGitClient();
  if (!client.cfg) return c.json({ ok: false, reason: "not configured" }, 412);
  const body = (await c.req.json()) as { message?: string };
  const message = (body.message ?? "").trim();
  if (!message) return c.json({ ok: false, reason: "message required" }, 400);
  try {
    const r = await client.commitAndPush(message);
    if (r.ok) note(c, "book.push");
    return c.json(r);
  } catch (e) {
    return c.json(gitFailure(e));
  }
});

// Retry for commits an earlier push could not deliver.
gitRoutes.post("/push", async (c) => {
  const client = await getGitClient();
  if (!client.cfg) return c.json({ ok: false, reason: "not configured" }, 412);
  try {
    const r = await client.push();
    if (r.ok) note(c, "book.push");
    return c.json(r);
  } catch (e) {
    return c.json(gitFailure(e));
  }
});
