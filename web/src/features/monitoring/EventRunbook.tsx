import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Modal } from "@/features/lab/RunbookControls";
import { renderMarkdown } from "@/features/lab/RunbookMarkdown";
import type { EventDetail } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { DismissOnBack } from "@/lib/DismissOnBack";
import "@/styles/runbooks.css";
import { useEventText } from "./event-text";
import { memoryOf, useWhen } from "./parts";
import { MINUTE } from "./range";
import { useSpell } from "./RangePicker";
import { recordOf } from "./record";

/** What Dorack knows about an event, as the start of a runbook. Nothing is saved before somebody does so. */
export function EventRunbook({ event, onClose, onSaved }: { event: EventDetail; onClose: () => void; onSaved: (id: string) => void }) {
  const { t, i18n } = useTranslation(), ui = (key: string) => t("runbook.ui." + key), { NODES, RUNBOOKS, gitStatus, createRunbook } = useDorack(), text = useEventText(), { clock } = useWhen(), spell = useSpell();
  // As it was when the window opened: values that come in meanwhile must not change what somebody is writing.
  const draft = useMemo(() => recordOf(t, event, text, { clock, memoryOf, span: event.to === null || event.to - event.from < MINUTE ? spell({ from: event.from, to: event.from + 1 }) : spell({ from: event.from, to: event.to }),
    day: new Date(event.from).toLocaleDateString(i18n.language, { month: "short", day: "numeric" }), zone: new Intl.DateTimeFormat(i18n.language, { timeZoneName: "short" }).formatToParts(event.from).find(part => part.type === "timeZoneName")?.value ?? "" }), []);
  const [title, setTitle] = useState(draft.title), [markdown, setMarkdown] = useState(draft.markdown), [look, setLook] = useState(false), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false), [discard, setDiscard] = useState(false);
  const dirty = title !== draft.title || markdown !== draft.markdown;
  const cancel = () => { if (busy) return; if (dirty) setDiscard(true); else onClose(); };
  async function save() {
    if (!title.trim() || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      onSaved((await createRunbook({ title: title.trim(), category: "postmortem", status: "in_progress", summary: "", markdown, nodeRefs: draft.nodeRefs, meta: { event: event.id } })).id);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }
  // Outside the page, with the styles of the runbooks and none of the monitoring.
  return createPortal(<div className="rw">
    <DismissOnBack dismiss={discard ? () => setDiscard(false) : cancel} unsaved={dirty || busy} />
    <Modal wide title={t("monitoring.record.open")} onCancel={cancel}>
      <div className="hist-record" data-look={look || undefined}>
        <label>{ui("title")}<input data-first required maxLength={200} disabled={busy} value={title} data-testid="record-title" onChange={e => setTitle(e.target.value)} /></label>
        <div className="mon-seg" role="group" aria-label={ui("preview")}>{[false, true].map(one => <button type="button" key={String(one)} aria-pressed={look === one} onClick={() => setLook(one)}>{one ? ui("preview") : t("monitoring.record.text")}</button>)}</div>
        <textarea value={markdown} disabled={busy} aria-label={t("monitoring.record.text")} data-testid="record-text" spellCheck={false} onChange={e => setMarkdown(e.target.value)} />
        <section aria-label={ui("preview")} data-testid="record-preview" tabIndex={0}>{renderMarkdown(markdown, () => {}, () => {}, NODES, RUNBOOKS)}</section>
      </div>
      {failed && <p className="rw-error" role="alert">{t("monitoring.record.failed")}</p>}
      <footer>{gitStatus?.configured && gitStatus.enabled && <p className="hist-git">{t("monitoring.record.git")}</p>}
        <button type="button" className="rw-btn" disabled={busy} onClick={cancel}>{ui("cancel")}</button>
        <button type="button" className="rw-btn rw-primary" data-testid="record-save" disabled={!title.trim() || busy} onClick={() => void save()}>{t(busy ? "monitoring.record.saving" : "monitoring.record.save")}</button></footer>
    </Modal>
    {discard && <Modal title={t("settings.window.draft")} onCancel={() => setDiscard(false)}>
      <footer><button type="button" className="rw-btn" onClick={() => setDiscard(false)}>{ui("stay")}</button>
        <button type="button" className="rw-btn rw-danger" data-testid="record-discard" onClick={onClose}>{ui("discard")}</button></footer>
    </Modal>}
  </div>, document.body);
}
