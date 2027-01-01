import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth/AuthProvider";
import {
  changePassword,
  fetchGitConfig,
  updateGitConfig,
  type GitConfigPatch,
  type GitConfigView,
  type GitFieldSource,
} from "@/lib/data-source/api";
import { ROLES } from "@/lib/data-source/users";
import { useDorack } from "@/lib/data-source/DorackData";
import { CommitPushModal } from "@/features/git/CommitPushModal";
import { gitErrorText } from "@/features/git/git-error";
import { OverlapDialog } from "@/features/git/OverlapDialog";
import { useGitActions } from "@/features/git/use-git-actions";
import { BranchPicker } from "@/features/git/BranchPicker";
import { LanguageSelect } from "@/components/LanguageSelect";
import { issueForm } from "@/components/Feedback";
import { isBeta, langOf } from "@/i18n/languages";
import { Feedback } from "@/components/Feedback";
import { GuideLink } from "@/components/GuideLink";
import { LicenseLinks } from "@/components/LicenseLinks";
import { dismissChild, GuardSettings, useSettingsGuard } from "./SettingsGuard";
import { SummaryKeys } from "./SummaryKeys";
import { Agents } from "./Agents";
import { MonitoringSettings } from "./MonitoringSettings";
import { Notifications } from "./Notifications";
import { AiConnections } from "./AiConnections";
import { TwoFactor } from "./TwoFactor";
import { Devices } from "./Devices";
import { Users } from "./Users";

export type SettingsCategory = "appearance" | "account" | "runbook" | "agents" | "monitoring" | "notifications" | "users" | "api-keys" | "mcp";

const KNOWN_CATEGORIES: SettingsCategory[] = ["appearance", "account", "runbook", "agents", "monitoring", "notifications", "users", "api-keys", "mcp"];
// The rest is about the whole installation.
const PERSONAL: SettingsCategory[] = ["appearance", "account"];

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
  agents: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.5M8 17h.5",
  monitoring: "M3 12h4l3-8 4 16 3-8h4",
  notifications: "M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 8h-17c0-1 2.5-2 2.5-8M10 21h4",
  users: "M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 21q0-6 7-6t7 6M16 4.500a4 4 0 0 1 0 7M18.500 15.500q3.500 1.200 3.500 5.500",
  "api-keys": "M14 4a6 6 0 1 1-1 10l-3 3H7v3H3v-4l6-6a6 6 0 0 1 5-6M16 8h.5",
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
  const { isAdmin } = useAuth();
  const root = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const menuTitle = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const outside = useRef(false);
  const [list, setList] = useState(initialList);
  const [expanded, setExpanded] = useState(false);
  const [backSlot, setBackSlot] = useState<HTMLDivElement | null>(null);
  const [query, setQuery] = useState("");
  const { guard, confirmation } = useSettingsGuard(root);
  const cat = !isAdmin && !PERSONAL.includes(category) ? "appearance" : KNOWN_CATEGORIES.includes(category) ? category :
    String(category) === "automation" ? "api-keys" : "appearance";
  const all: [SettingsCategory, string, string, string][] = [
    ["appearance", "personal", t("settings.window.appearance"), t("settings.theme") + " " + t("lang.label")],
    ["account", "personal", t("settings.account"), [t("settings.changePassword"), t("auth.signOut"), t("twoFactor.title"), t("devices.title"), "2FA OTP"].join(" ")],
    ["runbook", "operations", t("settings.window.storage"), "Git " + t("runbook.storageMode")],
    ["agents", "operations", t("agent.title"), "agent " + t("sw.monitor") + " " + t("agent.update.title")],
    ["monitoring", "operations", t("monitoring.title"), [t("monitoring.settings.keepTitle"), t("usage.title")].join(" ")],
    ["notifications", "operations", t("notify.title"), ["Discord Webhook Telegram Microsoft Teams Microsoft 365 ntfy n8n", t("notify.address"), t("notify.telegram.token"), t("alerts.title")].join(" ")],
    ["users", "access", t("users.title"), [t("users.rights"), t("users.activity"), t("users.invite"), ...ROLES.map(role => t("users.role." + role))].join(" ")],
    ["api-keys", "access", t("restricted.tab"), "API TLS HTTPS " + t("restricted.external")],
    ["mcp", "access", t("mcp.title"), "MCP AI " + t("mcp.device")],
  ];
  const items = isAdmin ? all : all.filter(([key]) => PERSONAL.includes(key));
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
              data-testid={"settings-" + key}
              aria-current={cat === key ? "page" : undefined} onClick={() => choose(key)}>
              <Icon name={key} />{title}
            </button>
          </Fragment>)}
          <button className="settings-return" onClick={onClose}><Icon name="back" />{t("settings.window.return")}</button>
          <LicenseLinks guide={<GuideLink />} feedback={<Feedback />} />
        </nav>
        <div className="settings-main">
          <div className="settings-tools">
            <span className="settings-path">{t("settings.window." + current[1])}　›　{current[2]}</span>
            <div className="settings-subpage" ref={setBackSlot} />
            <button className="settings-mobile" onClick={() => setList(true)}>
              <Icon name="back" />{t("settings.title")}
            </button>
            <button className="settings-mobile" onClick={onClose}>{t("settings.window.close")}</button>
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
            {cat === "agents" && <Agents />}
            {cat === "monitoring" && <MonitoringSettings />}
            {cat === "notifications" && <Notifications backSlot={backSlot} />}
            {cat === "users" && <Users onAccount={() => choose("account")} />}
            {cat === "api-keys" && <SummaryKeys />}
            {cat === "mcp" && <AiConnections backSlot={backSlot} />}
          </div>
        </div>
      </div>
      {confirmation}
    </dialog>
  </GuardSettings.Provider>;
}

// ── Appearance ───────────────────────────────────────────────────────
function AppearancePanel({ theme, setTheme }: { theme: "dark" | "light"; setTheme: (t: "dark" | "light") => void }) {
  const { t, i18n } = useTranslation(), lang = langOf(i18n.resolvedLanguage);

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
            {isBeta(lang) && <div className="settings-field-hint">{t("lang.beta")} <a className="nc-link" href={issueForm("bug", lang)} target="_blank" rel="noopener noreferrer">{t("lang.report")} ↗</a></div>}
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
  const { username, role, logout } = useAuth();
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");
  const [shown, setShown] = useState<string[]>([]);
  const dirty = !!(cur || next || confirm);
  const valid = cur && next.length >= 8 && next === confirm;
  const reset = () => {
    setCur(""); setNext(""); setConfirm(""); setShown([]); setSaved(false); setErr("");
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setErr("");
    setShown([]);
    try {
      await changePassword(cur, next);
      reset();
      setSaved(true);
    } catch (ex) {
      const status = (ex as { status?: number })?.status;
      setErr(t(status === 400 ? "settings.passwordTooShort" :
        status === 401 ? "settings.currentWrong" :
        status === 429 ? "auth.tooManyAttempts" : "settings.passwordFailed"));
    } finally { setBusy(false); }
  }

  function field(key: string, value: string, update: (v: string) => void, hint?: string, invalid = false) {
    const visible = shown.includes(key);
    const name = t("settings." + key);
    return <div className="account-field">
      <label htmlFor={key}>{name}</label>
      <div className="account-input">
        <input className="settings-input" id={key} name={key} required disabled={busy}
          type={visible ? "text" : "password"} autoComplete={key === "currentPassword" ? "current-password" : "new-password"}
          aria-invalid={invalid} aria-describedby={hint ? key + "-hint" : undefined}
          value={value} onChange={e => { setErr(""); setSaved(false); update(e.target.value); }} />
        <button type="button" disabled={busy}
          aria-label={t(visible ? "settings.hidePassword" : "settings.showPassword", { name })}
          onClick={() => setShown(list => visible ? list.filter(item => item !== key) : [...list, key])}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <path d="M2 12Q12 -4 22 12Q12 28 2 12Z" /><circle cx="12" cy="12" r="3" />
            {visible && <path d="M3 3l18 18" />}
          </svg>
        </button>
      </div>
      {hint && <div id={key + "-hint"} className={invalid ? "settings-err" :
        key === "confirmPassword" ? "settings-ok" : "settings-field-hint"} aria-live="polite">{hint}</div>}
    </div>;
  }

  return (
    <section className="settings-panel settings-account">
      <h2 className="settings-panel-title">{t("settings.account")}</h2>
      <div className="account-side">
      <aside className="account-identity">
        <div className="account-user">
          <span className="account-avatar"><Icon name="account" /></span>
          <div><div className="settings-field-hint" data-testid="account-role">{role && t("users.role." + role)}</div><strong>{username}</strong></div>
          <button className="settings-btn" disabled={busy} onClick={() => guard(() => logout())}>{t("auth.signOut")}</button>
        </div>
        <p className="account-note">{t("settings.loginImpact")}</p>
      </aside>
      <TwoFactor />
      </div>
      <form className="account-password" onSubmit={submit}
        data-leave={busy ? "busy" : dirty ? "draft" : undefined}>
        <h3>{t("settings.changePassword")}</h3>
        <input type="hidden" name="username" autoComplete="username" value={username ?? ""} />
        {field("currentPassword", cur, setCur)}
        {field("newPassword", next, setNext, t("settings.passwordTooShort"), !!next && next.length < 8)}
        {field("confirmPassword", confirm, setConfirm, confirm && (confirm !== next || next.length >= 8) ?
          t(confirm === next ? "settings.passwordMatch" : "settings.passwordMismatch") : undefined,
          !!confirm && confirm !== next)}
        {err && <div role="alert" className="settings-err">{err}</div>}
        {saved && <div role="status" className="settings-ok">{t("settings.passwordChanged")}</div>}
        <div className="settings-subcard-actions">
          <button className="settings-btn" type="button" disabled={busy || !dirty} onClick={reset}>{t("settings.clearPassword")}</button>
          <button className="settings-btn settings-btn--primary" type="submit" disabled={busy || !valid}>
            {busy ? "…" : t("settings.changePassword")}
          </button>
        </div>
      </form>
      <Devices />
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

  // Browsing either mode must never alter installation-wide configuration.
  const [preview, setPreview] = useState<boolean | null>(null);
  const [stopping, setStopping] = useState(false);
  const [failed, setFailed] = useState(false);
  const showGit = envPinnedMode ? enabled : preview ?? enabled;

  const choose = (next: boolean) => {
    if (envPinnedMode || stopping || next === showGit) return;
    guard(() => {
      setFailed(false);
      setPreview(next === enabled ? null : next);
    });
  };

  async function stopSync() {
    if (envPinnedMode || stopping || !enabled) return;
    setStopping(true);
    setFailed(false);
    try {
      await updateGitConfig({ enabled: false });
      await qc.invalidateQueries({ queryKey: ["git-config"] });
      await qc.invalidateQueries({ queryKey: ["git-status"] });
      setPreview(null);
    } catch {
      setFailed(true);
    } finally {
      setStopping(false);
    }
  }

  return (
    <section className="settings-panel">
      <div className="settings-panel-title settings-panel-head">
        <h2>{t("settings.window.storage")}</h2>
        <GuideLink page="git-sync/" />
      </div>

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
            className={`settings-seg-btn ${!showGit ? "settings-seg-btn--on" : ""}`}
            aria-pressed={!showGit}
            onClick={() => choose(false)}
            disabled={envPinnedMode || !cfgQ.data || stopping}
          >{t("runbook.storageLocal")}</button>
          <button
            className={`settings-seg-btn ${showGit ? "settings-seg-btn--on" : ""}`}
            aria-pressed={showGit}
            onClick={() => choose(true)}
            disabled={envPinnedMode || !cfgQ.data || stopping}
          >{t("runbook.storageGit")}</button>
        </div>
      </div>

      {cfgQ.isError && <div className="settings-err" role="alert">{t("runbook.storageError")}</div>}
      {showGit && <GitPanel onSaved={() => setPreview(null)} />}
      {!showGit && enabled && (
        <div className="settings-subcard" data-leave={stopping ? "busy" : undefined}>
          <p className="settings-field-hint">{t("runbook.stopHint")}</p>
          {failed && <div className="settings-err" role="alert">{t("runbook.storageError")}</div>}
          <div className="settings-subcard-actions">
            <button className="settings-btn" onClick={() => choose(true)} disabled={stopping}>{t("runbook.ui.cancel")}</button>
            <button className="settings-btn settings-btn--primary" disabled={stopping} onClick={stopSync}>
              {stopping ? "…" : t("runbook.stopSync")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

// ── Git (Storage = Git sync) ────────────────────────────────────────
// Status (clean / dirty N / ahead / behind / last fetch) + config form.
// Env-pinned fields render read-only with a "(env)" hint so an operator
// understands why they can't change the value from the UI. Nested
// inside RunbookPanel — git is one storage mechanism, not its own
// top-level category.
function GitPanel({ onSaved }: { onSaved: () => void }) {
  const { t, i18n } = useTranslation();
  const { gitStatus } = useDorack();
  const qc = useQueryClient();
  const cfgQ = useQuery({ queryKey: ["git-config"], queryFn: fetchGitConfig });
  const [draft, setDraft] = useState<GitConfigView | null>(null);
  const [tokenDraft, setTokenDraft] = useState<string>("");
  const [savingState, setSavingState] = useState<"idle" | "busy" | "ok" | "err">("idle");
  const [saveErr, setSaveErr] = useState<string>("");
  const [unreachable, setUnreachable] = useState(false);
  const { busy, message, pull, overlap, keep, dismissOverlap, push, clone, adopt } = useGitActions();
  const [commitOpen, setCommitOpen] = useState(false);

  // The form follows the server until a field is edited. Switching branches
  // below changes the saved branch; an untouched field must take that over,
  // or the next save would put the old branch back.
  const shown = useRef<GitConfigView | null>(null);
  useEffect(() => {
    const next = cfgQ.data, last = shown.current;
    if (!next || next === last) return;
    shown.current = next;
    setDraft(draft => {
      if (!draft || !last) return next;
      const kept = { ...next };
      for (const k of ["remote", "branch", "username", "authorName", "authorEmail"] as const)
        if (draft[k] !== last[k]) kept[k] = draft[k];
      return kept;
    });
  }, [cfgQ.data]);

  if (!cfgQ.data || !draft) {
    return <div className="settings-field-hint">…</div>;
  }

  const src = draft.source;
  const isEnv = (k: keyof typeof src): boolean => src[k] === "env";

  const enabling = !cfgQ.data.enabled;
  const canSave = savingState !== "busy" && (!enabling || (!isEnv("enabled") && !!draft.remote?.trim()));
  const submit = async () => {
    if (!canSave) return;
    setSaveErr("");
    setUnreachable(false);
    setSavingState("busy");
    try {
      const patch: GitConfigPatch = enabling ? { enabled: true } : {};
      // Only send fields the user actually owns (UI side); env-pinned
      // fields are skipped both here and server-side.
      if (!isEnv("remote")) patch.remote = draft.remote?.trim() || null;
      if (!isEnv("branch")) patch.branch = draft.branch || null;
      if (!isEnv("username")) patch.username = draft.username || null;
      if (!isEnv("authorName")) patch.authorName = draft.authorName || null;
      if (!isEnv("authorEmail")) patch.authorEmail = draft.authorEmail || null;
      // Token only if user typed a new value; empty string clears it.
      if (!isEnv("token") && tokenDraft) patch.token = tokenDraft;
      const { check } = await updateGitConfig(patch);
      setTokenDraft("");
      await qc.invalidateQueries({ queryKey: ["git-config"] });
      await qc.invalidateQueries({ queryKey: ["git-status"] });
      onSaved();
      if (check?.ok === false) {
        setUnreachable(true);
        setSavingState("idle");
        return;
      }
      setSavingState("ok");
      setTimeout(() => setSavingState("idle"), 4000);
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

  const dirty = gitStatus?.dirty ?? 0;
  const repo = Boolean(gitStatus?.configured && gitStatus.repo);
  // Everything is committed, but an earlier push did not get through.
  const pushOnly = repo && dirty === 0 && (gitStatus?.ahead ?? 0) > 0;
  const diverged = repo && (gitStatus?.ahead ?? 0) > 0 && (gitStatus?.behind ?? 0) > 0;

  return (
    <>
      {!enabling && <div className="settings-subcard">
        <div className="settings-subcard-title">{t("git.status")}</div>
        <div className="settings-field">
          <div className="settings-field-text">
            <div className="settings-field-label">{t("git.state")}</div>
            <div className="settings-field-hint">
              {gitStatus?.branch ? `${t("git.branch")}: ${gitStatus.branch}` : ""}
              {gitStatus?.lastFetchAt ? ` · ${t("git.fetched", { time: new Date(gitStatus.lastFetchAt).toLocaleString(i18n.language) })}` : ""}
            </div>
          </div>
          <div className="settings-field-value">{statusLabel}</div>
        </div>
        {gitStatus?.error && <div className="settings-err" role="alert">{gitErrorText(t, { reason: gitStatus.error, code: gitStatus.errorCode })}</div>}
        {diverged && !message?.failed && <div className="settings-field-hint">{t("git.error.diverged")}</div>}
        <div className="settings-subcard-actions">
          {/* The first connection: bring the remote's runbooks here, or put
              the ones already here into it. An installation leaves this state
              for good, so its button then makes way for the everyday two. */}
          {gitStatus?.configured && !gitStatus.repo ? (
            <button
              className="settings-btn settings-btn--primary"
              onClick={gitStatus.empty ? clone : adopt}
              disabled={busy}
              title={t(gitStatus.empty ? "git.cloneHint" : "git.adoptHint")}
            >{busy ? "…" : t(gitStatus.empty ? "git.clone" : "git.adopt")}</button>
          ) : <>
            <button
              className={`settings-btn ${diverged ? "settings-btn--primary" : ""}`}
              onClick={pull}
              disabled={busy || !repo || dirty > 0}
              title={dirty > 0 ? t("git.pullBlockedDirty") : undefined}
            >{busy ? "…" : t("git.pull")}</button>
            <button
              className={`settings-btn ${diverged ? "" : "settings-btn--primary"}`}
              onClick={pushOnly ? push : () => setCommitOpen(true)}
              disabled={busy || !repo || (dirty === 0 && (!pushOnly || diverged))}
              title={pushOnly && diverged ? t("git.pullFirst") : undefined}
            >{t(pushOnly ? "git.push" : "git.commitAndPush")}</button>
          </>}
        </div>
        {message && !(message.failed && gitStatus?.error) &&
          <div className={message.failed ? "settings-err" : "settings-ok"} role={message.failed ? "alert" : "status"}>{message.text}</div>}
        {overlap && <OverlapDialog key={overlap.at} files={overlap.files} busy={busy} onKeep={keep} onClose={dismissOverlap} />}
      </div>}

      <form className="settings-subcard" onSubmit={event => {
        event.preventDefault();
        if (!enabling) void submit();
      }}
        data-leave={savingState === "busy" ? "busy" :
          tokenDraft || (["remote", "branch", "username", "authorName", "authorEmail"] as const)
            .some(k => (draft[k] ?? "") !== (cfgQ.data?.[k] ?? "")) ? "draft" : undefined}>
        <div className="settings-subcard-title">{t("git.config")}</div>
        {enabling && <div className="settings-field-hint">{t("runbook.startHint")}</div>}

        <GitField
          label={t("git.remote")} hint={t("git.remoteHint")}
          value={draft.remote} src={src.remote}
          onChange={(v) => setDraft({ ...draft, remote: v })}
          placeholder="https://git.example.com/ops/guides.git"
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
          placeholder="dorack"
        />
        <GitField
          label={t("git.authorEmail")} value={draft.authorEmail} src={src.authorEmail}
          onChange={(v) => setDraft({ ...draft, authorEmail: v })}
          placeholder="dorack@localhost"
        />

        {saveErr && <div className="settings-err">{saveErr}</div>}
        {savingState === "ok" && <div className="settings-ok" role="status">{t("git.saved")}</div>}
        {unreachable && gitStatus?.error && <div className="settings-err" role="alert">{t("git.savedUnreachable")}</div>}
        <div className="settings-subcard-actions">
          <button
            type={enabling ? "button" : "submit"}
            className="settings-btn settings-btn--primary"
            onClick={enabling ? submit : undefined}
            disabled={!canSave}
          >{savingState === "busy" ? "…" : t(enabling ? "runbook.startSync" : "git.save")}</button>
        </div>
      </form>

      {!enabling && <BranchPicker />}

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
// "(saved)" if a value already exists server-side and the user has not typed
// a new one yet.
function GitTokenField({
  label, hint, src, hasValue, value, onChange,
}: {
  label: string; hint?: string;
  src: GitFieldSource; hasValue: boolean;
  value: string; onChange: (v: string) => void;
}) {
  const { t } = useTranslation();
  const envPinned = src === "env";
  return (
    <label className="settings-input-row">
      <span className="settings-input-label">
        {label}
        {envPinned && <span className="settings-env-pin"> (env)</span>}
        {!envPinned && hasValue && !value && <span className="settings-env-pin"> ({t("git.tokenSaved")})</span>}
      </span>
      <input
        type="password"
        autoComplete="new-password"
        className="settings-input"
        value={envPinned ? "•••• (env)" : value}
        onChange={(e) => onChange(e.target.value)}
        disabled={envPinned}
        placeholder={envPinned ? "" : hasValue ? t("git.tokenSet") : "ghp_…"}
      />
      {hint && <span className="settings-field-hint">{hint}</span>}
    </label>
  );
}

// CommitPushModal moved to @/features/git/CommitPushModal — also used by
// the runbook-screen inline git actions.
