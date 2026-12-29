import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { WriteError, type ApiRunbook, type RunbookUpdatePayload } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { CopyButton, Modal } from "./RunbookControls";

// Keep one snapshot for the fields an editor can change. Unrelated front
// matter (including tags, schema and author) belongs to the server.
function fields(row: ApiRunbook) {
  return {
    title: row.title, summary: row.summary, category: row.category, status: row.status,
    nodeRefs: row.nodeRefs, runbookRefs: row.meta?.runbookRefs ?? [], markdown: row.markdown,
  };
}
type Draft = ReturnType<typeof fields>;
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function changes(base: Draft, next: Draft): RunbookUpdatePayload {
  const { runbookRefs, ...rest } = next;
  const patch: RunbookUpdatePayload = Object.fromEntries(
    Object.entries(rest).filter(([key, value]) => !equal(base[key as keyof Draft], value))
  );
  if (patch.title) patch.title = patch.title.trim();
  if (!equal(base.runbookRefs, runbookRefs)) patch.meta = { runbookRefs };
  return patch;
}

// Someone else saved while this draft was open. Fields only they changed come
// in as they are, so just the ones changed on both sides are left to choose.
function combine(base: Draft, mine: Draft, theirs: Draft) {
  const keys = Object.keys(base) as (keyof Draft)[];
  const kept = keys.filter(key => !equal(mine[key], base[key]));
  return {
    draft: { ...theirs, ...Object.fromEntries(kept.map(key => [key, mine[key]])) } as Draft,
    clash: kept.some(key => !equal(theirs[key], base[key]) && !equal(theirs[key], mine[key])),
  };
}

export function useRunbookDraft(row: ApiRunbook, uploading: boolean) {
  const { updateRunbook } = useDorack();
  const { t } = useTranslation();
  const ui = (key: string) => t("runbook.ui." + key);
  const [saved, setSaved] = useState(() => fields(row));
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<"failedHint" | "sourceUnavailable" | null>(null);
  const [hasSaved, setHasSaved] = useState(false);
  const pending = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const incoming = fields(row);
  const dirty = !equal(draft, saved);
  const changed = !saving && !equal(incoming, saved);
  const combined = combine(saved, draft, incoming);
  const conflict = changed && combined.clash;
  const valid = !!draft.title.trim();
  const busy = saving || uploading;
  const state = saving ? "saving" : failed ? "failed" : dirty ? "dirty" : hasSaved ? "saved" : "idle";
  const blocker = useBlocker(dirty || busy);

  // An SSE refresh may be a self-echo, including while a newer draft is
  // being typed. Wait for the pending request before comparing snapshots.
  function reload(next = incoming) {
    setDraft(next);
    setSaved(incoming);
    setFailed(null);
  }
  useEffect(() => {
    if (changed && !conflict) reload(combined.draft);
  }, [changed, conflict, row]);

  function change(patch: Partial<Draft>) {
    window.clearTimeout(timer.current);
    setDraft(prev => ({ ...prev, ...patch }));
    setFailed(null);
  }

  async function save(overwrite = false) {
    window.clearTimeout(timer.current);
    if (pending.current || !valid || (conflict && !overwrite)) return false;
    if (!dirty) return true;
    const base = overwrite ? incoming : saved, next = overwrite ? combined.draft : draft;
    if (overwrite) reload(next);
    pending.current = true;
    setSaving(true);
    setFailed(null);
    try {
      // Without a conflict the row still reads as the saved snapshot, so its
      // revision is the one this draft is based on.
      const result = await updateRunbook(row, changes(base, next));
      const confirmed = fields(result);
      setSaved(confirmed);
      // Never put an earlier response on top of a subsequent keystroke.
      setDraft(current => current === next ? confirmed : current);
      setHasSaved(true);
      return true;
    } catch (error) {
      // Refused, not failed: the newer version is here by now. Either it
      // shows as a conflict, or the autosave tries again on top of it.
      if (!(error instanceof WriteError && error.status === 412)) {
        setFailed(error instanceof WriteError && error.code === "source_unavailable" ? "sourceUnavailable" : "failedHint");
      }
      return false;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const latestSave = useRef(save);
  latestSave.current = save;
  useEffect(() => {
    if (!dirty || !valid || saving || failed || conflict || blocker.state === "blocked") return;
    timer.current = window.setTimeout(() => void latestSave.current(), 1500);
    return () => window.clearTimeout(timer.current);
  }, [draft, dirty, valid, saving, failed, conflict, blocker.state]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (!document.querySelector("dialog[open]")) void latestSave.current();
      }
    };
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    document.addEventListener("keydown", key);
    if (dirty || busy) window.addEventListener("beforeunload", unload);
    return () => {
      document.removeEventListener("keydown", key);
      window.removeEventListener("beforeunload", unload);
    };
  }, [dirty, busy]);

  // Let the committed render decide when to proceed. Cancelling a blocked
  // transition while a save is in flight must not navigate on its response.
  useEffect(() => {
    if (!leaving || saving) return;
    setLeaving(false);
    if (blocker.state === "blocked" && !failed && !dirty && !busy) blocker.proceed();
  }, [leaving, saving, blocker, failed, dirty, busy]);

  const copyDraft = <CopyButton label={ui("draft")} value={() => draft.markdown} />;
  const error = <div className="rw-error" role="alert">{ui("failed")} · {ui(failed ?? "failedHint")}</div>;
  return {
    state, draft, mine: combined.draft, incoming, change, conflict, reload, save, valid, saving,
    notice: failed && <div className="rw-notice">{error}{copyDraft}
      <button className="rw-btn" data-testid="runbook-retry" onClick={() => void save()} disabled={conflict}>{ui("retry")}</button></div>,
    guard: blocker.state === "blocked" && <Modal title={ui("leave")} onCancel={() => { setLeaving(false); blocker.reset(); }}>
      <p>{ui(busy ? "busy" : conflict ? "external" : !valid ? "required" : "leaveHint")}</p>
      {failed && error}
      <footer>
        {copyDraft}
        <button className="rw-btn rw-danger" disabled={busy} data-testid="runbook-discard"
          onClick={() => { window.clearTimeout(timer.current); blocker.proceed(); }}>{ui("discard")}</button>
        <button className="rw-btn" data-testid="runbook-stay" onClick={() => { setLeaving(false); blocker.reset(); }}>{ui("stay")}</button>
        <button className="rw-btn rw-primary" disabled={busy || conflict || !valid} data-testid="runbook-save-leave"
          onClick={() => { setLeaving(true); void save(); }}>{ui("saveLeave")}</button>
      </footer>
    </Modal>,
  };
}
