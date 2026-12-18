import { useContext, useLayoutEffect, useRef, useState } from "react";
import { Dropdown } from "@/components/Dropdown";
import { GuardSettings } from "./SettingsGuard";
import { Consent, Counts, Scope, useMcp } from "./McpScope";
import { day, fingerprint, overlap, reviewTime, targets, type Example, type Target } from "./mcp-sample";

export function McpRegistration({ rows, now, cancel, register, changed }: {
  rows: Example[]; now: number; cancel: () => void; register: (row: Example) => void; changed: boolean;
}) {
  const { t, label, time } = useMcp();
  const guard = useContext(GuardSettings);
  const [start] = useState(Date.now);
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [matched, setMatched] = useState(false);
  const [ids, setIds] = useState<Target[]>([]);
  const [query, setQuery] = useState("");
  const [period, setPeriod] = useState("7");
  const [custom, setCustom] = useState("");
  const [removed, setRemoved] = useState<Target>();
  const remaining = Math.max(0, Math.ceil((start + reviewTime - Math.max(start, now)) / 1000));
  const expired = remaining === 0;
  const expires = period === "custom" ? Date.parse(custom) : start + Number(period) * day;
  const valid = expires > now && expires <= start + 30 * day;
  const request = { id: rows.length + 1, name: name.trim(), device: label("ops"),
    fingerprint: fingerprint(rows.length + 1), ids, expires };
  const risk = overlap(ids, rows, now);
  const choices = targets.filter(id => id !== removed && id.includes(query.trim().toLowerCase()));
  const dirty = name || matched || ids.length || period !== "7" || custom;
  const steps = ["verify", "scope", "review"];
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest(".settings-content")?.scrollTo(0, 0);
  }, [step]);
  const back = <>
    <button className="settings-btn" onClick={() => dirty ? guard(cancel) : cancel}>{t("restricted.cancel")}</button>
    {step > 0 && <button className="settings-btn" onClick={() => setStep(step - 1)}>{t("restricted.back")}</button>}
  </>;

  function approve() {
    const current = Date.now();
    if (current >= start + reviewTime || current >= expires || !valid || !ids.length || !matched) return;
    if (changed && !removed) {
      // Demonstrate an archived target without mutating the shared sample catalogue.
      setRemoved(ids[0]);
      setIds(ids.slice(1));
      setQuery("");
      setStep(1);
      return;
    }
    register(request);
  }

  return <>
    <div className="sk-top" data-leave={dirty ? "draft" : undefined}>
      <h2 tabIndex={-1} key={step} ref={heading}>{label("new")}</h2>
      <span>{step + 1} / 3　{label(steps[step])}</span>
    </div>
    {expired && <p className="settings-err" role="alert">{label("timeout")}</p>}
    {step === 0 && <div className="sk-start">
      <section className="sk-block">
        <h3>{label("request")}</h3>
        <div><strong>{request.device}</strong><p>{label("site")}</p></div>
        <div><p>{label("fingerprint")}</p><code className="mc-print" data-testid="mcp-print">{request.fingerprint}</code></div>
        <p>{label("left")} {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}</p>
      </section>
      <section className="mc-stack">
        <h3>{label("compare")}</h3><p>{label("compareHint")}</p>
        <label className="sk-field">{label("name")}
          <input className="settings-input" data-testid="mcp-name" value={name} maxLength={64}
            placeholder={label("placeholder")} onChange={e => setName(e.target.value)} />
        </label>
        <label className="sk-consent"><input type="checkbox" checked={matched} data-testid="mcp-match"
          onChange={e => setMatched(e.target.checked)} />{label("matched")}</label>
      </section>
    </div>}
    {step === 1 && <>
      {removed && <p role="alert" className="settings-err">{label("changed", { name: removed })}</p>}
      <div className="sk-start">
        <section className="sk-pick">
          <div className="sk-top"><h3>{t("restricted.targets")}</h3><strong>{t("restricted.selected", { count: ids.length })}</strong></div>
          <input className="settings-input" type="search" aria-label={label("search")} placeholder={label("search")}
            value={query} onChange={e => setQuery(e.target.value)} />
          <div className="sk-choices">
            {!choices.length && <p>{t("restricted.noMatch")}</p>}
            {choices.map(id => <label className="sk-option" key={id}>
              <input type="checkbox" checked={ids.includes(id)} data-testid={"mcp-node-" + id}
                onChange={e => setIds(e.target.checked ? [...ids, id] : ids.filter(n => n !== id))} />
              <span>{id}</span></label>)}
          </div>
          <p>{t("restricted.snapshot")}</p>
        </section>
        <section className="sk-block">
          <div className="sk-field">{t("restricted.period")}
            <Dropdown testId="mcp-period" ariaLabel={t("restricted.period")} value={period} onChange={setPeriod}
              options={[...[1, 7, 30].map(n => ({ value: String(n), label: t("restricted.days", { count: n }) })),
                { value: "custom", label: t("restricted.custom") }]} />
            {period === "custom" && <input type="datetime-local" className="settings-input" aria-label={t("restricted.expires")}
              data-testid="mcp-custom" value={custom} onChange={e => setCustom(e.target.value)} />}
            {valid && <strong>{time(expires)}</strong>}
            <p className={valid ? "" : "settings-err"}>{label("expiryHint")}</p>
          </div>
          <div className="sk-note"><strong>{request.name}</strong><p>{label("overlap", risk)}</p></div>
        </section>
      </div>
    </>}
    {step === 2 && <div className="sk-start">
      <div className="mc-stack"><Counts ids={ids} /><p>{label("outside")}</p></div>
      <section className="mc-stack">
        <Scope row={request} />
        <Consent single={ids.length === 1} risk={risk} approve={approve} disabled={!valid || expired}>{back}</Consent>
        {!valid && <p role="alert" className="settings-err">{label("expiryHint")}</p>}
      </section>
    </div>}
    {step < 2 && <div className="sk-actions">
      {back}
      <button className="settings-btn settings-btn--primary" data-testid="mcp-next"
        disabled={expired || (step === 0 ? !matched || !request.name : !ids.length || !valid)}
        onClick={() => setStep(step + 1)}>{label(step === 0 ? "scope" : "review")}</button>
    </div>}
  </>;
}
