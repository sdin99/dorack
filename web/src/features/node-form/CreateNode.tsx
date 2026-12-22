import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { useSorack } from "@/lib/data-source/SorackData";
import { slugify, uniqueSlug } from "@/lib/slug";
import { Modal } from "../lab/RunbookControls";
import { INFRA_META } from "../lab/node-detail-schema";
import "./CreateNode.css";

export interface NewNode {
  parentId: string | null;
  type: string;
  manual?: Record<string, unknown>;
}

// The draft has no inventory identity. Only the final append goes into undo history.
export function CreateNode({ initial, onCancel, onCreated }: {
  initial: NewNode; onCancel: () => void; onCreated: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { NODES, archivedNodes, createNode, inventoryRead } = useSorack();
  const [name, setName] = useState("");
  const [manualId, setManualId] = useState<string | null>(null);
  const [type, setType] = useState(initial.type);
  const [parent, setParent] = useState(() => initial.parentId ? NODES[initial.parentId] : null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [discard, setDiscard] = useState(false);
  const saving = useRef(false);
  const nodes = Object.values(NODES);
  const taken = new Set([...nodes, ...archivedNodes].map(n => n.id));
  const autoId = name.trim() ? uniqueSlug(slugify(name) || "node", taken) : "";
  const id = manualId === null ? autoId : manualId.trim();
  const collision = taken.has(id);
  const invalid = !/^[a-z0-9][a-z0-9-]*$/.test(id);
  const missingParent = parent && (!NODES[parent.id] || NODES[parent.id].uid !== parent.uid);
  const dirty = !!name || manualId !== null || type !== initial.type || (parent?.id ?? null) !== initial.parentId;
  const ready = !!name.trim() && !invalid && !collision && !missingParent && !inventoryRead.failed && !inventoryRead.pending;
  function cancel() {
    if (saving.current) return;
    if (dirty) setDiscard(true);
    else onCancel();
  }
  async function save() {
    if (!ready || saving.current) return;
    saving.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await createNode({ id, name: name.trim(), type, parentId: parent?.id ?? null, status: "unknown",
        meta: initial.manual && type === initial.type && parent?.id === initial.parentId
          ? { manual: initial.manual } : {} });
      onCreated(id);
    } catch {
      // An acknowledgement can be lost after the append. Don't silently
      // advance to another auto ID on retry if the first ID now exists.
      setManualId(id);
      saving.current = false;
      setBusy(false);
      setFailed(true);
    }
  }
  return <>
    <DismissOnBack dismiss={discard ? () => setDiscard(false) : cancel} unsaved={dirty || busy} />
    <Modal title={t("createNode.title")} onCancel={cancel}>
      <form id="create-node" className="create-node" onSubmit={e => { e.preventDefault(); void save(); }}>
        <label>{t("nd.setupName")}
          <input autoFocus required disabled={busy} data-testid="create-name" value={name}
            placeholder={t("nd.setupNamePh")} onChange={e => setName(e.target.value)} />
        </label>
        <div className="create-node-row">
          <span>{t("nd.setupType")}</span>
          <Dropdown value={type} onChange={setType} ariaLabel={t("nd.setupType")} testId="create-type"
            disabled={busy} options={Object.entries(INFRA_META).map(([key, info]) => ({
              value: key, label: t("infraChange.names." + key, { defaultValue: info.name }),
            }))} />
        </div>
        <div className="create-node-row">
          <span>{t("createNode.parent")}</span>
          <Dropdown value={parent?.id ?? ""} onChange={key => setParent(NODES[key] ?? null)}
            disabled={busy} ariaLabel={t("createNode.parent")} testId="create-parent"
            options={[{ value: "", label: t("createNode.root") },
              ...nodes.sort((a, b) => a.name.localeCompare(b.name)).map(n => ({
                value: n.id, label: n.name, description: n.id,
              }))]} />
          {missingParent && <small role="alert">{t("createNode.missing")}</small>}
        </div>
        <div className="create-node-row">
          <div className="create-id-label"><label htmlFor="create-id">ID</label>
            {manualId === null ? <span>{t("nd.autoField")}</span>
              : <button type="button" disabled={busy} onClick={() => setManualId(null)}>{t("createNode.auto")}</button>}
          </div>
          <input id="create-id" autoCapitalize="none" spellCheck={false} disabled={busy} value={manualId ?? autoId}
            onChange={e => setManualId(e.target.value)} aria-invalid={collision || (invalid && !!name.trim())} />
          {collision ? <small role="alert">{t("nd.setupIdTaken")}</small> :
            invalid && !!name.trim() && <small role="alert">{t("nd.setupIdInvalid")}</small>}
        </div>
        <p>{t("createNode.next")}</p>
        {inventoryRead.failed ? <div role="alert">{t("readState.inventoryFailed")}
          <button type="button" className="rw-btn" onClick={inventoryRead.retry}>{t("readState.retry")}</button>
        </div> : failed && <p role="alert">{t("createNode.failed")}</p>}
      </form>
      <footer>
        <button className="rw-btn" disabled={busy} onClick={cancel}>{t("action.cancel")}</button>
        <button className="rw-btn rw-primary" form="create-node" type="submit" data-testid="create-submit"
          disabled={!ready || busy}>{t(busy ? "createNode.saving" : "nd.setupFinish")}</button>
      </footer>
    </Modal>
    {discard && <Modal title={t("settings.window.draft")} onCancel={() => setDiscard(false)}>
      <footer>
        <button className="rw-btn" onClick={() => setDiscard(false)}>{t("runbook.ui.stay")}</button>
        <button className="rw-btn rw-danger" data-testid="create-discard" onClick={onCancel}>{t("settings.window.discard")}</button>
      </footer>
    </Modal>}
  </>;
}
