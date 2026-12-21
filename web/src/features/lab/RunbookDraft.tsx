import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ApiRunbook, RunbookUpdatePayload } from "@/lib/data-source/api";
import { useSorack } from "@/lib/data-source/SorackData";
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

export function useRunbookDraft(row: ApiRunbook, uploading: boolean) {
  const { updateRunbook } = useSorack();
  const { t } = useTranslation();
  const ui = (key: string) => t("runbook.ui." + key);
  const [saved, setSaved] = useState(() => fields(row));
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasSaved, setHasSaved] = useState(false);
  const pending = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const incoming = fields(row);
  const dirty = !equal(draft, saved);
  const changed = !saving && !equal(incoming, saved);
  const conflict = changed && dirty && !equal(incoming, draft);
  const valid = !!draft.title.trim();
  const busy = saving || uploading;
  const state = saving ? "saving" : failed ? "failed" : dirty ? "dirty" : hasSaved ? "saved" : "idle";
  const blocker = useBlocker(dirty || busy);

  // An SSE refresh may be a self-echo, including while a newer draft is
  // being typed. Wait for the pending request before comparing snapshots.
  function reload() {
    setDraft(incoming);
    setSaved(incoming);
    setFailed(false);
  }
  useEffect(() => {
    if (changed && !conflict) reload();
  }, [changed, conflict, row]);

  function change(patch: Partial<Draft>) {
    window.clearTimeout(timer.current);
    setDraft(prev => ({ ...prev, ...patch }));
    setFailed(false);
  }

  async function save(overwrite = false) {
    window.clearTimeout(timer.current);
    if (pending.current || !valid || (conflict && !overwrite)) return false;
    if (!dirty) return true;
    pending.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const result = await updateRunbook(row.id, changes(overwrite ? incoming : saved, draft));
      const confirmed = fields(result);
      setSaved(confirmed);
      // Never put an earlier response on top of a subsequent keystroke.
      setDraft(current => current === draft ? confirmed : current);
      setHasSaved(true);
      return true;
    } catch {
      setFailed(true);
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
  const error = <div className="rw-error" role="alert">{ui("failed")} · {ui("failedHint")}</div>;
  return {
    state, draft, incoming, change, conflict, reload, save, valid, saving,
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
