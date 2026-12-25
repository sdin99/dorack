import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { useDorack } from "@/lib/data-source/DorackData";
import { inventoryTone, toneColor } from "@/lib/node-status";
import { siblingSort } from "@/lib/sort";
import { affectedBy } from "../../../../api/src/health/causes";

const SHOWN = 6;

// What stops along with this node. Worth a look before a restart, so it does
// not wait for something to fail.
export function Impact({ node, onJump }: { node: { id: string }; onJump: (id: string) => void }) {
  const { t } = useTranslation();
  const { NODES, EDGES } = useDorack();
  const [all, setAll] = useState(false);
  const rows = useMemo(() => affectedBy(NODES, EDGES, node.id, siblingSort), [NODES, EDGES, node.id]);
  if (!rows.length) return null;
  return <section className="nd-section nd-impact">
    <div className="nd-section-h"><span>{t("impact.title")} <span className="nd-section-c">{rows.length}</span></span></div>
    <p>{t("impact.hint")}</p>
    <div className="nd-children">{(all ? rows : rows.slice(0, SHOWN)).map(({ id, via, how, places }) => {
      const other = NODES[id], tone = inventoryTone(other);
      const why = places ? t("impact.places", places)
        : via === node.id ? t("impact." + how) : t("impact." + how + "Of", { name: NODES[via].name });
      return <button key={id} className="nd-child" onClick={() => onJump(id)}>
        <span className="nd-child-icon"><NodeIcon node={other} /></span>
        <span className="nd-child-name" title={other.name}>{other.name}</span>
        <span className="nd-impact-why" title={why}>{why}</span>
        <span className="sheet-peek-dot" title={t("status." + tone)} style={{ background: toneColor(tone) }} />
      </button>;
    })}</div>
    {rows.length > SHOWN && <button className="sw-link" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? t("sw.fold") : t("impact.more", { count: rows.length - SHOWN })}</button>}
  </section>;
}
