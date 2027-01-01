// Reusable Commit & Push modal. Used by Settings → Runbook → Git (where
// it sits beside the config form) and by the per-runbook inline action
// bar in the runbook screen header. Backdrop click + Esc + ✕ all close;
// on success it invalidates ["git-status"] so the badge picks up the
// freshly-clean state.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useDorack } from "@/lib/data-source/DorackData";
import { gitCommitPush } from "@/lib/data-source/api";
import { gitErrorText } from "./git-error";
import { OverlapDialog } from "./OverlapDialog";
import { useGitActions } from "./use-git-actions";

export function CommitPushModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { gitStatus } = useDorack();
  const [message, setMessage] = useState<string>(
    `update ${gitStatus?.dirty ?? 0} runbook${(gitStatus?.dirty ?? 0) === 1 ? "" : "s"}`,
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>("");
  const [refused, setRefused] = useState(false);
  const { busy: pulling, message: pulled, pull, overlap, keep, dismissOverlap } = useGitActions();
  // A push that failed has still made the commit; the button then sends it.
  // If the remote moved on meanwhile, both sides have to be merged first.
  const unsent = refused && gitStatus?.dirty === 0 && gitStatus.ahead > 0;
  const next = !unsent ? "commitAndPush" : gitStatus.behind > 0 ? "pull" : "push";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The question on top closes first, and by itself.
      if (e.key === "Escape" && !overlap) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true } as any);
  }, [onClose, overlap]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!message.trim()) return;
    setErr("");
    if (next === "pull") return void pull();
    setBusy(true);
    try {
      const r = await gitCommitPush(message.trim());
      qc.invalidateQueries({ queryKey: ["git-status"] });
      if (r.ok) onClose();
      else { setErr(gitErrorText(t, r)); setRefused(true); }
    } catch (ex: any) {
      setErr(String(ex?.message ?? ex));
    } finally {
      setBusy(false);
    }
  };

  return (<>
    <div className="git-modal-overlay" onClick={onClose}>
      <form className="git-modal-panel" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="git-modal-head">
          <span className="git-modal-title">{t("git.commitAndPush")}</span>
          <button
            type="button"
            className="git-modal-close"
            onClick={onClose}
            aria-label={t("action.close")}
          >✕</button>
        </div>
        <div className="git-modal-body">
          <label className="settings-input-row">
            <span className="settings-input-label">{t("git.commitMessage")}</span>
            <input
              className="settings-input"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              autoFocus
            />
          </label>
          <div className="settings-field-hint">
            {!unsent ? t("git.filesChanged", { count: gitStatus?.dirty ?? 0 }) : err && next === "push" ? t("git.commitKept") : null}
          </div>
          {err ? <div className="settings-err" role="alert">{err}</div> : pulled &&
            <div className={pulled.failed ? "settings-err" : "settings-ok"} role={pulled.failed ? "alert" : "status"}>{pulled.text}</div>}
        </div>
        <div className="git-modal-actions">
          <button type="button" className="settings-btn" onClick={onClose}>
            {t("action.cancel")}
          </button>
          <button
            type="submit"
            className="settings-btn settings-btn--primary"
            disabled={busy || pulling || !message.trim()}
          >{busy || pulling ? "…" : t("git." + next)}</button>
        </div>
      </form>
    </div>
    {/* Outside the overlay, whose own click handler closes this window. */}
    {overlap && <OverlapDialog key={overlap.at} files={overlap.files} busy={pulling} onKeep={keep} onClose={dismissOverlap} />}
  </>);
}
