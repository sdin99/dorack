import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDorack } from "@/lib/data-source/DorackData";
import { useDetailGuard, type DetailGuard } from "./useDetailGuard";

export function NodeNote({ node, noteId, guard }: {
  node: { id: string; description?: string }; noteId: string; guard: DetailGuard;
}) {
  const { t } = useTranslation();
  const { getOverride, setOverride } = useDorack();
  const [saved, setSaved] = useState(() =>
    getOverride(noteId, "description") ?? getOverride(node.id, "description"));
  const value = saved ?? node.description ?? "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const read = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Only remove a legacy ID key after its UID-based copy was persisted.
    if (node.id === noteId || getOverride(node.id, "description") == null) return;
    if (saved != null && setOverride(noteId, "description", saved)) setOverride(node.id, "description", null);
  }, [node.id, noteId, saved]);

  function close() {
    setEditing(false);
    setFailed(false);
    setCopied(false);
  }
  const { back, confirmation } = useDetailGuard(guard, {
    title: t("nd.notes"), active: editing, dirty: draft !== value, close,
    restoreFocus: () => input.current?.focus(),
  });
  function save() {
    if (!setOverride(noteId, "description", draft)) {
      setFailed(true);
      input.current?.focus();
      return;
    }
    setSaved(draft);
    close();
    requestAnimationFrame(() => read.current?.focus());
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
    } catch {
      input.current?.focus();
      input.current?.select();
    }
  }
  return <section className="nd-section node-note">
    {confirmation}
    <div className="nd-section-h"><span>{t("nd.notes")}</span><small>{t("localNote.scope")}</small></div>
    {editing ? <div className="nd-desc">
      <textarea ref={input} rows={4} autoFocus value={draft} aria-label={t("nd.notes")}
        onChange={e => { setDraft(e.target.value); setCopied(false); }}
        onKeyDown={e => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); back(); }
        }} />
      {failed && <p role="alert">{t("localNote.failure")}</p>}
      <div className="note-actions">
        {failed && <button type="button" className="nf-btn" onClick={copy}>
          {t(copied ? "localNote.copied" : "localNote.copy")}</button>}
        <button type="button" className="nf-btn" onClick={back}>{t("action.cancel")}</button>
        <button type="button" className="nf-btn nf-btn--primary" onClick={save}>
          {t(failed ? "readState.retry" : "action.save")}</button>
      </div>
    </div> : <button type="button" ref={read} className={"nd-desc" + (!value ? " nd-desc--empty" : "")}
      onClick={() => { setDraft(value); setEditing(true); }}>
      {value || t("nd.descEmpty")}
    </button>}
  </section>;
}
