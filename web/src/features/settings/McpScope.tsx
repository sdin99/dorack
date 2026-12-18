import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { nodes, statuses, type Example, type Target, type overlap } from "./mcp-sample";

export function useMcp() {
  const { t, i18n } = useTranslation();
  const label = (key: string, values = {}) => t("mcp." + key, values);
  const time = (ms: number, seconds = false, compact = false) => new Date(ms).toLocaleString(i18n.language, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    second: seconds ? "2-digit" : undefined, hourCycle: "h23", timeZoneName: compact ? undefined : "short",
  });
  return { label, time, t };
}

export function Scope({ row, detail }: { row: Example; detail?: boolean }) {
  const { t, time, label } = useMcp();
  return <div className="mc-stack">
    <div>{!detail && <strong>{row.name}</strong>}<p>{row.device} · {label("site")}</p></div>
    <dl className="sk-facts">
      <dt>{t("restricted.targets")}</dt><dd>{row.ids.join(" · ")}</dd>
      <dt>{t("restricted.expires")}</dt><dd>{time(row.expires)}</dd>
      <dt>{label("rate")}</dt><dd>{label("limit")}</dd>
    </dl>
  </div>;
}

export function Counts({ ids }: { ids: Target[] }) {
  const { label, t } = useMcp();
  return <section className="sk-block">
    <div className="sk-top"><h3>{label("output")}</h3><small>{t("restricted.count", { count: ids.length })}</small></div>
    <dl className="mc-counts" data-testid="mcp-output">
      {statuses.map(state => <div key={state}><dt>{t("status." + state)}</dt>
        <dd className={"mc-" + state}>{ids.filter(id => nodes[id] === state).length}</dd></div>)}
    </dl>
    <p>{t("restricted.limited")}</p>
  </section>;
}

type Risk = ReturnType<typeof overlap>;

export function Consent({ single, risk, resume, approve, disabled, children }: {
  single: boolean; risk: Risk; resume?: boolean; approve: () => void; disabled: boolean; children: ReactNode;
}) {
  const { label, t } = useMcp();
  const [one, setOne] = useState(false);
  const [shared, setShared] = useState(false);
  const [checked, setChecked] = useState(false);
  const overlaps = risk.connections + risk.restricted > 0;
  const ready = (!single || one) && (!overlaps || shared) && checked;
  return <div className="mc-stack">
    {(single || overlaps) && <div className="sk-warning">
      {single && <label className="sk-consent"><input type="checkbox" data-testid="mcp-single"
        checked={one} onChange={e => setOne(e.target.checked)} />{t("restricted.single")}</label>}
      {overlaps && <>
        <p><strong>{label("overlap", risk)}</strong></p>
        <label className="sk-consent"><input type="checkbox" data-testid="mcp-overlap"
          checked={shared} onChange={e => setShared(e.target.checked)} />{label("infer")}</label>
      </>}
    </div>}
    <label className="sk-consent"><input type="checkbox" data-testid="mcp-consent"
      checked={checked} onChange={e => setChecked(e.target.checked)} />{label("consent")}</label>
    <div className="sk-actions">
      {children}
      <button className="settings-btn settings-btn--primary" data-testid="mcp-approve"
        disabled={disabled || !ready} onClick={approve}>{label(resume ? "resumeOne" : "allow")}</button>
    </div>
  </div>;
}
