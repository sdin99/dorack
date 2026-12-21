import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth/AuthProvider";
import {
  changePassword,
  fetchGitConfig,
  updateGitConfig,
  type GitConfigView,
  type GitFieldSource,
  listApiKeys,
  createApiKey,
  revokeApiKey,
  type ApiKey,
} from "@/lib/data-source/api";
import { useSorack } from "@/lib/data-source/SorackData";
import { CommitPushModal } from "@/features/git/CommitPushModal";
import { useGitActions } from "@/features/git/use-git-actions";
import { BranchPicker } from "@/features/git/BranchPicker";
import { LanguageSelect } from "@/components/LanguageSelect";
import { LicenseLinks } from "@/components/LicenseLinks";
import { Dropdown } from "@/components/Dropdown";
import { dismissChild, GuardSettings, useSettingsGuard } from "./SettingsGuard";
import { SummaryKeys } from "./SummaryKeys";
import { AiConnections } from "./AiConnections";

export type SettingsCategory = "appearance" | "account" | "runbook" | "api-keys" | "automation" | "mcp";

const KNOWN_CATEGORIES: SettingsCategory[] = ["appearance", "account", "runbook", "api-keys", "automation", "mcp"];

interface Props {
  theme: "dark" | "light";
  setTheme: (t: "dark" | "light") => void;
  // Each category is addressable, but all share one history entry.
  category: SettingsCategory;
  initialList: boolean;
  onCategoryChange: (c: SettingsCategory) => void;
  onClose: () => void;
}

const icons = {
  appearance: "M3 6h6m5 0h7M3 18h10m5 0h3M9 3h5v6H9zM13 15h5v6h-5z",
  account: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21q0-6 8-6t8 6",
  runbook: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h4",
  "api-keys": "M14 4a6 6 0 1 1-1 10l-3 3H7v3H3v-4l6-6a6 6 0 0 1 5-6M16 8h.5",
  automation: "M3 4h18v16H3zM6 8l4 4-4 4m7 0h5",
  mcp: "M8 3v5m8-5v5M5 8h14v2a7 7 0 0 1-14 0zM12 17v4",
  search: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6",
  back: "M4 12h16M11 5l-7 7 7 7", close: "M5 5l14 14M19 5 5 19",
  expand: "M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5",
  restore: "M3 8h13v13H3zM8 8V3h13v13h-5",
};
function Icon({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={icons[name]} />
  </svg>;
}

export function SettingsView({ theme, setTheme, category, initialList, onCategoryChange, onClose }: Props) {
  const { t } = useTranslation();
  const root = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const menuTitle = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const outside = useRef(false);
  const [list, setList] = useState(initialList);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const { guard, confirmation } = useSettingsGuard(root);
  const cat = KNOWN_CATEGORIES.includes(category) ? category : "appearance";
  const items: [SettingsCategory, string, string, string][] = [
    ["appearance", "personal", t("settings.window.appearance"), t("settings.theme") + " " + t("lang.label")],
    ["account", "personal", t("settings.account"), t("settings.changePassword") + " " + t("auth.signOut")],
    ["runbook", "operations", t("settings.window.storage"), "Git " + t("runbook.storageMode")],
    ["api-keys", "access", t("restricted.tab"), "API TLS HTTPS " + t("restricted.external")],
    ["mcp", "access", t("mcp.title"), "MCP AI " + t("mcp.device")],
    ["automation", "access", t("restricted.legacy"), "API " + t("settings.apiKeys.scope")],
  ];
  const current = items.find(([key]) => key === cat)!;
  const matches = items.filter(([, group, title, words]) =>
    [title, words, t("settings.window." + group)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));

  useLayoutEffect(() => {
    const modal = root.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  useLayoutEffect(() => {
    if (list && window.matchMedia("(max-width: 759px)").matches) menuTitle.current?.focus();
    else {
      content.current?.scrollTo(0, 0);
      content.current?.focus({ preventScroll: true });
    }
  }, [cat, list]);

  function choose(key: SettingsCategory) {
    if (key !== cat) onCategoryChange(key);
    setQuery("");
    setList(false);
  }

  return <GuardSettings.Provider value={guard}>
    <dialog className="settings-view" ref={root} aria-label={t("settings.title")}
      data-expanded={expanded} data-list={list} data-testid="settings-window"
      onKeyDownCapture={e => {
        // Browsers can group multiple native close requests under one Escape.
        // Resolve just the innermost settings dialog before native dismissal.
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        const child = (e.target as Element).closest<HTMLDialogElement>("dialog[open]");
        if (child && child !== e.currentTarget) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) dismissChild(child);
        }
      }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          e.preventDefault();
          if (e.repeat) return;
          if (e.target === search.current && query) setQuery("");
          else onClose();
        }
      }}
      onCancel={e => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
      onPointerDown={e => { outside.current = e.target === e.currentTarget; }}
      onClick={e => {
        if (outside.current && e.target === e.currentTarget) onClose();
        outside.current = false;
      }}>
      <div className="settings-shell">
        <nav className="settings-nav" aria-label={t("settings.title")}>
          <div className="settings-nav-title">
            <strong ref={menuTitle} tabIndex={-1}>{t("settings.title")}</strong>
            <button className="settings-mobile" onClick={onClose}>{t("settings.window.return")}</button>
          </div>
          <label className="settings-search">
            <Icon name="search" />
            <input ref={search} aria-label={t("settings.window.search")} placeholder={t("settings.window.search")}
              value={query} onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (!e.nativeEvent.isComposing && e.key === "Enter" && matches[0]) choose(matches[0][0]);
              }} />
          </label>
          {!matches.length && <p role="status">{t("restricted.noMatch")}</p>}
          {matches.map(([key, group, title], i) => <Fragment key={key}>
            {group !== matches[i - 1]?.[1] && <div className="settings-group">{t("settings.window." + group)}</div>}
            <button className={"settings-nav-item" + (cat === key ? " settings-nav-item--on" : "")}
              data-testid={key === "automation" ? "legacy-tab" : "settings-" + key}
              aria-current={cat === key ? "page" : undefined} onClick={() => choose(key)}>
              <Icon name={key} />{title}
            </button>
          </Fragment>)}
          <button className="settings-return" onClick={onClose}><Icon name="back" />{t("settings.window.return")}</button>
            <LicenseLinks />
        </nav>
        <div className="settings-main">
          <div className="settings-tools">
            <span className="settings-path">{t("settings.window." + current[1])}　›　{current[2]}</span>
            <button className="settings-mobile" onClick={() => setList(true)}>
              <Icon name="back" />{t("settings.title")}
            </button>
            <button className="settings-mobile" onClick={onClose}>{t("settings.window.return")}</button>
            <button className="settings-size" data-testid="settings-size" aria-pressed={expanded}
              title={t(expanded ? "settings.window.restore" : "settings.window.maximize")}
              aria-label={t(expanded ? "settings.window.restore" : "settings.window.maximize")}
              onClick={() => setExpanded(!expanded)}><Icon name={expanded ? "restore" : "expand"} /></button>
            <button className="settings-close" onClick={onClose} aria-label={t("action.close")}>
              <kbd>Esc</kbd><Icon name="close" />
            </button>
          </div>
          <div className="settings-content" ref={content} tabIndex={-1}>
            {cat === "appearance" && <AppearancePanel theme={theme} setTheme={setTheme} />}
            {cat === "account" && <AccountPanel />}
            {cat === "runbook" && <RunbookPanel />}
            {cat === "api-keys" && <SummaryKeys onLegacy={() => choose("automation")} />}
            {cat === "mcp" && <AiConnections />}
            {cat === "automation" && <ApiKeysPanel />}
          </div>
        </div>
      </div>
      {confirmation}
    </dialog>
  </GuardSettings.Provider>;
}

// ── Appearance ───────────────────────────────────────────────────────
function AppearancePanel({ theme, setTheme }: { theme: "dark" | "light"; setTheme: (t: "dark" | "light") => void }) {
  const { t } = useTranslation();

  return (
    <section className="settings-panel settings-appearance">
      <h2 className="settings-panel-title">{t("settings.window.appearance")}</h2>
      <div>
        <div className="settings-field">
          <div className="settings-field-text">
            <div className="settings-field-label">{t("settings.theme")}</div>
            <div className="settings-field-hint">{t("settings.themeHint")}</div>
          </div>
          <div className="settings-seg">
            <button aria-pressed={theme === "light"} className={`settings-seg-btn ${theme === "light" ? "settings-seg-btn--on" : ""}`} onClick={() => setTheme("light")}>
              {t("settings.themeLight")}
            </button>
            <button aria-pressed={theme === "dark"} className={`settings-seg-btn ${theme === "dark" ? "settings-seg-btn--on" : ""}`} onClick={() => setTheme("dark")}>
              {t("settings.themeDark")}
            </button>
          </div>
        </div>

        <div className="settings-field">
          <div className="settings-field-text">
            <div className="settings-field-label">{t("lang.label")}</div>
            <div className="settings-field-hint">{t("settings.langHint")}</div>
          </div>
          <LanguageSelect className="settings-select" />
        </div>
      </div>
      <aside className="settings-preview">
        <strong>{t("settings.window.preview")}</strong>
        <div className="settings-sample">
          <div><Icon name="search" />{t("stats.nodes")}</div>
          <div><Icon name="appearance" />core-api <span>{t("status.ok")}</span></div>
        </div>
      </aside>
    </section>
  );
}

// ── Account ──────────────────────────────────────────────────────────
function AccountPanel() {
  const guard = useContext(GuardSettings);
  const { t } = useTranslation();
  const { username, logout } = useAuth();
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "ok">("idle");
  const [err, setErr] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    if (next !== confirm) { setErr(t("settings.passwordMismatch")); return; }
    setState("busy");
    try {
      await changePassword(cur, next);
      setState("ok");
      setCur(""); setNext(""); setConfirm("");
      setTimeout(() => setState("idle"), 2500);
    } catch (ex: any) {
      setState("idle");
      setErr(ex?.status === 400 ? t("settings.passwordTooShort") : t("settings.currentWrong"));
    }
  };

  return (
    <section className="settings-panel">
      <h2 className="settings-panel-title">{t("settings.account")}</h2>

      <div className="settings-field">
        <div className="settings-field-text">
          <div className="settings-field-label">{t("auth.username")}</div>
        </div>
        <div className="settings-field-value">{username}</div>
      </div>

      <form className="settings-subcard" onSubmit={submit}
        data-leave={state === "busy" ? "busy" : cur || next || confirm ? "draft" : undefined}>
        <div className="settings-subcard-title">{t("settings.changePassword")}</div>
        <label className="settings-input-row">
          <span className="settings-input-label">{t("settings.currentPassword")}</span>
          <input className="settings-input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} />
        </label>
        <label className="settings-input-row">
          <span className="settings-input-label">{t("settings.newPassword")}</span>
          <input className="settings-input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <label className="settings-input-row">
          <span className="settings-input-label">{t("settings.confirmPassword")}</span>
          <input className="settings-input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        {err && <div className="settings-err">{err}</div>}
        {state === "ok" && <div className="settings-ok">{t("settings.passwordChanged")}</div>}
        <div className="settings-subcard-actions">
          <button className="settings-btn settings-btn--primary" type="submit" disabled={state === "busy" || !cur || !next || !confirm}>
            {state === "busy" ? "…" : t("settings.changePassword")}
          </button>
        </div>
      </form>

      <button className="settings-signout" onClick={() => guard(() => logout())}>{t("auth.signOut")}</button>
    </section>
  );
}

// ── Runbook ─────────────────────────────────────────────────────────
// Wrapper panel for all runbook-related settings. v1 only has one
// section (Storage = local-file vs git-sync), but keeping it as its own
// category leaves room for retention / template-source / attachment
// settings without piling onto Appearance or Account.
function RunbookPanel() {
  const guard = useContext(GuardSettings);
  const { t } = useTranslation();
  const qc = useQueryClient();
  const cfgQ = useQuery({ queryKey: ["git-config"], queryFn: fetchGitConfig });
  const enabled = cfgQ.data?.enabled ?? false;
  const envPinnedMode = cfgQ.data?.source.enabled === "env";

  const setMode = async (next: boolean) => {
    if (envPinnedMode || next === enabled) return;
    // Optimistic: flip the cached enabled immediately so the segmented
    // toggle (and the conditional GitPanel mount below) react in one
    // frame instead of waiting for the PATCH + refetch round-trip
    // (~1.5s on dev). On failure we roll back to the prior snapshot.
    //
    // cancelQueries first — without it, a still-in-flight initial fetch
    // (or anyone else's fetch on this key) lands AFTER our setQueryData
    // and stomps the optimistic value, producing a visible "git → local
    // → git" flicker before the invalidate's refetch catches up.
    await qc.cancelQueries({ queryKey: ["git-config"] });
    const prev = qc.getQueryData<typeof cfgQ.data>(["git-config"]);
    if (prev) qc.setQueryData(["git-config"], { ...prev, enabled: next });
    try {
      await updateGitConfig({ enabled: next });
    } catch (e) {
      if (prev) qc.setQueryData(["git-config"], prev);
      return;
    }
    qc.invalidateQueries({ queryKey: ["git-config"] });
    qc.invalidateQueries({ queryKey: ["git-status"] });
  };

  return (
    <section className="settings-panel">
      <h2 className="settings-panel-title">{t("settings.window.storage")}</h2>

      <div className="settings-field">
        <div className="settings-field-text">
          <div className="settings-field-label">
            {t("runbook.storageMode")}
            {envPinnedMode && <span className="settings-env-pin"> (env)</span>}
          </div>
          <div className="settings-field-hint">
            {enabled ? t("runbook.storageGitHint") : t("runbook.storageLocalHint")}
          </div>
        </div>
        <div className="settings-seg">
          <button
            className={`settings-seg-btn ${!enabled ? "settings-seg-btn--on" : ""}`}
            onClick={() => guard(() => setMode(false))}
            disabled={envPinnedMode}
          >{t("runbook.storageLocal")}</button>
          <button
            className={`settings-seg-btn ${enabled ? "settings-seg-btn--on" : ""}`}
            onClick={() => setMode(true)}
            disabled={envPinnedMode}
          >{t("runbook.storageGit")}</button>
        </div>
      </div>

      {enabled && <GitPanel />}
    </section>
  );
}

// ── Git (Storage = Git sync) ────────────────────────────────────────
// Status (clean / dirty N / ahead / behind / last fetch) + config form.
// Env-pinned fields render read-only with a "(env)" hint so an operator
// understands why they can't change the value from the UI. Nested
// inside RunbookPanel — git is one storage mechanism, not its own
// top-level category.
function GitPanel() {
  const { t } = useTranslation();
  const { gitStatus } = useSorack();
  const qc = useQueryClient();
  const cfgQ = useQuery({ queryKey: ["git-config"], queryFn: fetchGitConfig });
  const [draft, setDraft] = useState<GitConfigView | null>(null);
  const [tokenDraft, setTokenDraft] = useState<string>("");
  const [savingState, setSavingState] = useState<"idle" | "busy" | "ok" | "err">("idle");
  const [saveErr, setSaveErr] = useState<string>("");
  const { pulling, pullMsg, pull, adopt } = useGitActions();
  const [commitOpen, setCommitOpen] = useState(false);

  // Mirror server state into the form once on first load (and again when
  // the user discards). After that the form owns its draft.
  useEffect(() => {
    if (cfgQ.data && !draft) setDraft(cfgQ.data);
  }, [cfgQ.data, draft]);

  if (!cfgQ.data || !draft) {
    return <div className="settings-field-hint">…</div>;
  }

  const src = draft.source;
  const isEnv = (k: keyof typeof src): boolean => src[k] === "env";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveErr("");
    setSavingState("busy");
    try {
      const patch: any = {};
      // Only send fields the user actually owns (UI side); env-pinned
      // fields are skipped both here and server-side.
      if (!isEnv("remote")) patch.remote = draft.remote || null;
      if (!isEnv("branch")) patch.branch = draft.branch || null;
      if (!isEnv("username")) patch.username = draft.username || null;
      if (!isEnv("authorName")) patch.authorName = draft.authorName || null;
      if (!isEnv("authorEmail")) patch.authorEmail = draft.authorEmail || null;
      // Token only if user typed a new value; empty string clears it.
      if (!isEnv("token") && tokenDraft) patch.token = tokenDraft;
      await updateGitConfig(patch);
      setTokenDraft("");
      await qc.invalidateQueries({ queryKey: ["git-config"] });
      await qc.invalidateQueries({ queryKey: ["git-status"] });
      setSavingState("ok");
      setTimeout(() => setSavingState("idle"), 2000);
    } catch (ex: any) {
      setSaveErr(String(ex?.message ?? ex));
      setSavingState("err");
    }
  };

  const statusLabel = (() => {
    if (!gitStatus) return "…";
    if (!gitStatus.configured) return t("git.notConfigured");
    if (!gitStatus.repo) return t("git.notRepo");
    const parts: string[] = [];
    if (gitStatus.dirty > 0) parts.push(t("git.dirtyN", { count: gitStatus.dirty }));
    if (gitStatus.ahead > 0) parts.push(t("git.aheadN", { count: gitStatus.ahead }));
    if (gitStatus.behind > 0) parts.push(t("git.behindN", { count: gitStatus.behind }));
    if (parts.length === 0) return t("git.clean");
    return parts.join(" · ");
  })();

  return (
    <>
      <div className="settings-subcard">
        <div className="settings-subcard-title">{t("git.status")}</div>
        <div className="settings-field">
          <div className="settings-field-text">
            <div className="settings-field-label">{t("git.state")}</div>
            <div className="settings-field-hint">
              {gitStatus?.branch ? `branch: ${gitStatus.branch}` : ""}
              {gitStatus?.lastFetchAt ? ` · last fetch: ${new Date(gitStatus.lastFetchAt).toLocaleString()}` : ""}
            </div>
          </div>
          <div className="settings-field-value">{statusLabel}</div>
        </div>
        {gitStatus?.error && <div className="settings-err">{gitStatus.error}</div>}
        <div className="settings-subcard-actions">
          {/* Only when there is something to adopt: a remote is set, the
              directory is not a repository yet. Hidden rather than disabled —
              a greyed-out button that can never apply to you is a permanent
              question, and this state is one an installation leaves for good
              the first time it is used. */}
          {gitStatus?.configured && !gitStatus?.repo && (
            <button
              className="settings-btn settings-btn--primary"
              onClick={adopt}
              disabled={pulling}
              title={t("git.adoptHint", {
                defaultValue: "Put the runbooks already on disk into the configured remote",
              })}
            >{pulling ? "…" : t("git.adopt", { defaultValue: "Adopt into remote" })}</button>
          )}
          <button
            className="settings-btn"
            onClick={pull}
            disabled={pulling || !gitStatus?.configured || !gitStatus?.repo || (gitStatus?.dirty ?? 0) > 0}
            title={(gitStatus?.dirty ?? 0) > 0 ? t("git.pullBlockedDirty") : undefined}
          >{pulling ? "…" : t("git.pull")}</button>
          <button
            className="settings-btn settings-btn--primary"
            onClick={() => setCommitOpen(true)}
            disabled={!gitStatus?.configured || !gitStatus?.repo || (gitStatus?.dirty ?? 0) === 0}
          >{t("git.commitAndPush")}</button>
        </div>
        {pullMsg && <div className="settings-field-hint">{pullMsg}</div>}
      </div>

      <form className="settings-subcard" onSubmit={submit}
        data-leave={savingState === "busy" ? "busy" :
          tokenDraft || (["remote", "branch", "username", "authorName", "authorEmail"] as const)
            .some(k => (draft[k] ?? "") !== (cfgQ.data?.[k] ?? "")) ? "draft" : undefined}>
        <div className="settings-subcard-title">{t("git.config")}</div>

        <GitField
          label={t("git.remote")} hint={t("git.remoteHint")}
          value={draft.remote} src={src.remote}
          onChange={(v) => setDraft({ ...draft, remote: v })}
          placeholder="https://github.com/user/repo.git"
        />
        <GitField
          label={t("git.branch")} value={draft.branch} src={src.branch}
          onChange={(v) => setDraft({ ...draft, branch: v })}
          placeholder="main"
        />
        <GitField
          label={t("git.username")} hint={t("git.usernameHint")}
          value={draft.username} src={src.username}
          onChange={(v) => setDraft({ ...draft, username: v })}
          placeholder="x-access-token"
        />
        <GitTokenField
          label={t("git.token")} hint={t("git.tokenHint")}
          src={src.token} hasValue={draft.tokenSet}
          value={tokenDraft} onChange={setTokenDraft}
        />
        <GitField
          label={t("git.authorName")} value={draft.authorName} src={src.authorName}
          onChange={(v) => setDraft({ ...draft, authorName: v })}
          placeholder="sorack"
        />
        <GitField
          label={t("git.authorEmail")} value={draft.authorEmail} src={src.authorEmail}
          onChange={(v) => setDraft({ ...draft, authorEmail: v })}
          placeholder="sorack@localhost"
        />

        {saveErr && <div className="settings-err">{saveErr}</div>}
        {savingState === "ok" && <div className="settings-ok">{t("git.saved")}</div>}
        <div className="settings-subcard-actions">
          <button
            type="submit"
            className="settings-btn settings-btn--primary"
            disabled={savingState === "busy"}
          >{savingState === "busy" ? "…" : t("git.save")}</button>
        </div>
      </form>

      <BranchPicker />

      {commitOpen && <CommitPushModal onClose={() => setCommitOpen(false)} />}
    </>
  );
}

// Reusable form row. Env-pinned fields render as a disabled input with
// the value greyed out and an "(env)" tag in the hint line.
function GitField({
  label, hint, value, src, onChange, placeholder,
}: {
  label: string; hint?: string;
  value: string; src: GitFieldSource;
  onChange: (v: string) => void; placeholder?: string;
}) {
  const envPinned = src === "env";
  return (
    <label className="settings-input-row">
      <span className="settings-input-label">
        {label}
        {envPinned && <span className="settings-env-pin"> (env)</span>}
      </span>
      <input
        className="settings-input"
        value={envPinned ? "•••• (env)" : value}
        onChange={(e) => onChange(e.target.value)}
        disabled={envPinned}
        placeholder={placeholder}
      />
      {hint && <span className="settings-field-hint">{hint}</span>}
    </label>
  );
}

// Git personal access token. Deliberately still "token": this is GitHub's
// own word for it, and calling it an API key here would send someone
// looking for one in GitHub's settings, where no such thing exists. Our
// own credentials are API keys; this one is a token because GitHub says so.
//
// Writes are one-way (we never read the token back to the UI). Shows
// "(set)" if a value already exists server-side and the user has not typed
// a new one yet.
function GitTokenField({
  label, hint, src, hasValue, value, onChange,
}: {
  label: string; hint?: string;
  src: GitFieldSource; hasValue: boolean;
  value: string; onChange: (v: string) => void;
}) {
  const envPinned = src === "env";
  return (
    <label className="settings-input-row">
      <span className="settings-input-label">
        {label}
        {envPinned && <span className="settings-env-pin"> (env)</span>}
        {!envPinned && hasValue && !value && <span className="settings-env-pin"> (set)</span>}
      </span>
      <input
        type="password"
        autoComplete="new-password"
        className="settings-input"
        value={envPinned ? "•••• (env)" : value}
        onChange={(e) => onChange(e.target.value)}
        disabled={envPinned}
        placeholder={envPinned ? "" : hasValue ? "•••• (set — replace by typing)" : "ghp_…"}
      />
      {hint && <span className="settings-field-hint">{hint}</span>}
    </label>
  );
}

// CommitPushModal moved to @/features/git/CommitPushModal — also used by
// the runbook-screen inline git actions.

// ── API keys ─────────────────────────────────────────────────────────
// For callers that are not a person with a browser: sync scripts,
// reconcilers, other tools. Issued here because a key must not be able to
// mint another one — otherwise revoking the key you know about does not
// actually revoke access.
//
// The copy here follows web/src/i18n/README.md. It used to be one paragraph
// answering three questions (how to send it, what the scopes mean, whether
// it expires), which meant someone looking for one of the three had to read
// all three. Each answer now sits where its question is asked.
function ApiKeysPanel() {
  const { t } = useTranslation();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "write">("read");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Held in state, never re-fetchable: the server stores only a hash.
  const [issued, setIssued] = useState<{ name: string; key: string } | null>(null);

  const reload = () => { listApiKeys().then(setKeys).catch(() => setKeys([])); };
  useEffect(reload, []);

  const create = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await createApiKey(name.trim(), scope);
      setIssued({ name: r.name, key: r.key });
      setName("");
      reload();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const revoke = async (id: string) => {
    try { await revokeApiKey(id); reload(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <div className="settings-panel" data-leave={busy ? "busy" : issued ? "secret" : name ? "draft" : undefined}>
      <h2 className="settings-panel-title">{t("restricted.legacy")}</h2>
      <div className="settings-caution">{t("restricted.caution")}</div>
      <p className="settings-field-hint">
        {t("settings.apiKeys.intro", {
          defaultValue: "Credentials for callers that are not a person: sync scripts, reconcilers.",
        })}
      </p>

      {issued && (
        <div className="settings-subcard settings-key-issued">
          <div className="settings-subcard-title">
            {t("settings.apiKeys.issued", { defaultValue: "Copy this now — it is not shown again" })}
          </div>
          <code className="settings-key-value" data-testid="apikey-value">{issued.key}</code>
          <div className="settings-key-header">
            <span className="settings-key-header-label">
              {t("settings.apiKeys.headerLabel", { defaultValue: "header" })}
            </span>
            {/* Not translated: this is the literal text that goes on the
                wire, so localising the placeholder would only invite someone
                to type it. */}
            <code>Authorization: Bearer &lt;key&gt;</code>
          </div>
          <button className="settings-btn" onClick={() => setIssued(null)}>
            {t("action.close", { defaultValue: "Close" })}
          </button>
        </div>
      )}

      <div className="settings-subcard">
        <div className="settings-subcard-title">{t("settings.apiKeys.new", { defaultValue: "New key" })}</div>
        <label className="settings-input-row">
          <span className="settings-input-label">{t("settings.apiKeys.name", { defaultValue: "name" })}</span>
          <input className="settings-input" data-testid="apikey-name"
            value={name} onChange={(e) => setName(e.target.value)}
            placeholder={t("settings.apiKeys.namePlaceholder", { defaultValue: "e.g. topology-sync" })} />
        </label>
        <div className="settings-input-row">
          <span className="settings-input-label">{t("settings.apiKeys.scope", { defaultValue: "scope" })}</span>
          <Dropdown testId="apikey-scope" ariaLabel={t("settings.apiKeys.scope")}
            options={[{ value: "read", label: "read" }, { value: "write", label: "write" }]}
            value={scope} onChange={(v) => { if (v === "read" || v === "write") setScope(v); }} />
          <span className="settings-field-hint">
            {t("settings.apiKeys.scopeHint", { defaultValue: "read = GET only · write = any change" })}
          </span>
        </div>
        <button className="settings-btn settings-btn--primary" data-testid="apikey-create"
          disabled={busy || !!issued || !name.trim()} onClick={create}>
          {t("settings.apiKeys.create", { defaultValue: "Create" })}
        </button>
        {err && <div className="settings-err">{err}</div>}
      </div>

      {keys.length > 0 && (
        <div className="settings-subcard">
          <div className="settings-subcard-title">{t("settings.apiKeys.existing", { defaultValue: "Issued" })}</div>
          <span className="settings-field-hint">
            {t("settings.apiKeys.existingHint", { defaultValue: "No expiry · revoking cuts access at once" })}
          </span>
          {keys.map((k) => (
            <div key={k.id} className="settings-key-row">
              <span className="settings-key-name">{k.name}</span>
              <span className="settings-key-scope">{k.scope}</span>
              <span className="settings-key-used">
                {k.lastUsedAt
                  ? t("settings.apiKeys.lastUsed", { date: new Date(k.lastUsedAt).toLocaleString(), defaultValue: "last used {{date}}" })
                  : t("settings.apiKeys.neverUsed", { defaultValue: "never used" })}
              </span>
              <button className="settings-btn" onClick={() => revoke(k.id)}>
                {t("settings.apiKeys.revoke", { defaultValue: "Revoke" })}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
