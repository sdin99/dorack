import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth/AuthProvider";
import type { ApiNode, NodeUpdatePayload } from "@/lib/data-source/api";
import { effectiveNamespaceTier, manualNamespaceTier, namespaceLabel } from "@/lib/topology-collapse";
import "./NamespaceTier.css";

const choices = ["auto", "workload", "platform"] as const;
type Choice = typeof choices[number];

export function NamespaceTier({ node, updateNode }: {
  node: ApiNode;
  updateNode: (id: string, patch: NodeUpdatePayload) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const { canEdit } = useAuth();
  const [draft, setDraft] = useState<{ value: Choice; initial: Choice } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = manualNamespaceTier(node) ?? "auto";
  const changed = draft && draft.initial !== current;
  const label = namespaceLabel(node);
  const observed = node.meta?.observed as { k8s?: { tierReadable?: boolean } } | undefined;
  const missing = observed?.k8s?.tierReadable === false;
  const save = async () => {
    if (!draft || changed || busy || current === draft.value) return;
    setBusy(true);
    setFailed(false);
    try {
      await updateNode(node.id, { meta: { manual: { tier: draft.value === "auto" ? null : draft.value } } });
      setDraft(null);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return <section className="ns-tier" aria-label={t("nsTier.title")}>
    <div className="ns-tier-line">
      <strong>{t("nsTier.title")}</strong>
      {canEdit && !draft && <button className="sw-link" onClick={() => {
        setFailed(false);
        setDraft({ value: current, initial: current });
      }}>{t("nsTier.edit")}</button>}
    </div>
    <div className="ns-tier-values">
      <span>{t("nsTier." + effectiveNamespaceTier(node))}</span>
      <span>{t(current === "auto" ? "nsTier.auto" : "nsTier.manual")}</span>
    </div>
    {(draft || missing || (label && !["workload", "platform"].includes(label))) && <div className="ns-tier-values">
      <span>{t("nsTier.label")}</span>
      <span>{missing
        ? t("nsTier.unknown") + (label ? " · " + t("nsTier.previous") + " " + label : "")
        : label || t("nsTier.absent")}</span>
    </div>}
    {draft && <>
      <div role="radiogroup" aria-label={t("nsTier.title")}>
        {choices.map(value => <label key={value}>
          <input type="radio" name="namespace-tier" value={value} checked={draft.value === value}
            disabled={busy} onChange={() => setDraft({ ...draft, value })} />
          <span>{t("nsTier." + value)}<small>{t("nsTier." + value + "Help")}</small></span>
        </label>)}
      </div>
      <p>{t("nsTier.help")}</p>
      {(failed || changed) && <p role="alert">{t(changed ? "nsTier.conflict" : "nsTier.error")}</p>}
      <div className="ns-tier-actions">
        <button className="nf-btn" disabled={busy} onClick={() => setDraft(null)}>{t("nsTier.cancel")}</button>
        <button className="nf-btn nf-btn--primary" disabled={busy || !!changed || current === draft.value}
          onClick={save}>{t("nsTier.save")}</button>
      </div>
    </>}
  </section>;
}
