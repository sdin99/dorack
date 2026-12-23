import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { useDorack } from "@/lib/data-source/DorackData";
import { fetchRunbookTemplates } from "@/lib/data-source/api";
import { CategoryIcon, Modal, RefsRow, type RefOption } from "./RunbookControls";
import { renderMarkdown } from "./RunbookMarkdown";

export function RunbookCreate({ node, options, onClose, onCreated }: {
  node?: string; options: RefOption[]; onClose: () => void; onCreated: (id: string) => void;
}) {
  const { t } = useTranslation();
  const ui = (key: string) => t("runbook.ui." + key);
  const { createRunbook } = useDorack();
  const templates = useQuery({ queryKey: ["runbook-templates"], queryFn: fetchRunbookTemplates, staleTime: 300000 });
  const [title, setTitle] = useState("");
  const [ids, setIds] = useState(node ? [node] : []);
  const [choice, setChoice] = useState("blank");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const selected = templates.data?.find(item => item.id === choice);
  const markdown = selected?.markdown ? t("runbook.templates." + choice, { defaultValue: selected.markdown }) : "";
  const [discard, setDiscard] = useState(false);
  const dirty = !!title || choice !== "blank" || (node ? ids.length !== 1 || ids[0] !== node : ids.length > 0);

  async function create() {
    if (!title.trim() || busy || !selected) return;
    setBusy(true);
    setError(false);
    try {
      const result = await createRunbook({ title: title.trim(), category: selected.category,
        summary: selected.summary, markdown, nodeRefs: ids });
      onCreated(result.id);
    } catch {
      setError(true);
      setBusy(false);
    }
  }
  const cancel = () => {
    if (busy) return;
    if (dirty) setDiscard(true);
    else onClose();
  };
  return <>
    <DismissOnBack dismiss={discard ? () => setDiscard(false) : cancel} unsaved={dirty || busy} />
    <Modal wide title={ui("new")} onCancel={cancel}>
      <div className="rw-create">
        <div>
          <label>{ui("title")}<input data-first required disabled={busy} value={title}
            data-testid="runbook-title" placeholder={ui("required")} onChange={e => setTitle(e.target.value)} /></label>
          <RefsRow label={ui("nodes")} ids={ids} options={options} onChange={setIds} />
          <div className="rw-templates" role="group" aria-label={ui("template")}>
            <strong>{ui("template")}</strong>
            {templates.data?.map(item => <button key={item.id} disabled={busy} data-testid={"template-" + item.id}
              aria-pressed={item.id === choice} onClick={() => setChoice(item.id)}>
              <CategoryIcon cat={item.category} />{t("runbook.ui." + item.id, { defaultValue: item.name })}
            </button>)}
            {templates.isLoading && ui("loading")}
            {templates.isError && <p role="alert">{ui("templateError")} <button className="rw-btn" onClick={() => void templates.refetch()}>{ui("retry")}</button></p>}
          </div>
        </div>
        <section><strong>{ui("preview")}</strong>
          <h2>{title || ui(choice)}</h2>
          {markdown ? renderMarkdown(markdown, () => {}, () => {}, {}, {}) : <p>{ui("blankHint")}</p>}
        </section>
      </div>
      {error && <p className="rw-error" role="alert">{ui("createError")}</p>}
      <footer><button className="rw-btn" disabled={busy} onClick={cancel}>{ui("cancel")}</button>
        <button className="rw-btn rw-primary" data-testid="runbook-create" disabled={!title.trim() || busy || !selected}
          onClick={create}>{ui(busy ? "creating" : "create")}</button></footer>
    </Modal>
    {discard && <Modal title={t("settings.window.draft")} onCancel={() => setDiscard(false)}>
      <footer>
        <button className="rw-btn" onClick={() => setDiscard(false)}>{ui("stay")}</button>
        <button className="rw-btn rw-danger" data-testid="runbook-discard" onClick={onClose}>{ui("discard")}</button>
      </footer>
    </Modal>}
  </>;
}
