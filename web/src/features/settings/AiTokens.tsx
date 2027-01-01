import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { TFunction } from "i18next";
import type { ApiNode } from "@/lib/data-source/api";
import { Gap } from "@/components/Gap";
import { copyText } from "@/lib/copy-text";
import { api, nameOfApp, settingsFor, type Link, type Made, type TokenApp } from "./ai-links";
import { NodePicker } from "./AiScope";
import { Choice, Step } from "./ConnectParts";
import { useMcp } from "./McpScope";

const primary = "settings-btn settings-btn--primary", DAYS = [7, 30, 90], NAMED = 3;

const lines = {
  chat: <path d="M4 5h16v11H9l-5 4zM8 9h8M8 12h5" />,
  terminal: <path d="M3 5h18v14H3zM7 10l3 2-3 2M12 15h5" />,
  code: <path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" />,
  editor: <path d="M4 5h16v14H4zM9 5v14M13 10h4M13 14h3" />,
  flow: <path d="M3 9h5v6H3zM16 4h5v6h-5zM16 14h5v6h-5zM8 12h4M12 12V7h4M12 12v5h4" />,
  plug: <path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4" />,
};
const drawings: Record<TokenApp | "claude", keyof typeof lines> = { cursor: "editor", vscode: "editor", code: "code", codex: "terminal", gemini: "terminal", n8n: "flow", other: "plug", claude: "chat" };
/** What kind of app it is. None of these is a mark of somebody. */
export function AppIcon({ app }: { app: TokenApp | "claude" }) {
  return <span className="nc-logo" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{lines[drawings[app]]}</svg></span>;
}

export function PasswordField({ value, onChange, autoFocus }: { value: string; onChange: (text: string) => void; autoFocus?: boolean }) {
  const { t } = useMcp();
  return <label className="tf-field">{t("ai.password")}
    <input className="settings-input" type="password" autoComplete="current-password" autoFocus={autoFocus} data-testid="ai-password" value={value} onChange={e => onChange(e.target.value)} />
  </label>;
}
export const DaysChoice = ({ value, onPick }: { value: number; onPick: (days: number) => void }) => {
  const { t } = useMcp();
  return <div className="tf-field">{t("aiToken.expiry")}<Choice label={t("aiToken.expiry")} value={value} onPick={onPick} options={DAYS.map(count => [count, t("restricted.days", { count })])} /></div>;
};
export const failure = (t: TFunction, error: unknown) => { const code = error instanceof Error ? error.message : "";
  return t(code === "reauth" || code === "limit" ? "aiMonitoring." + code : code === "changed" ? "aiToken.changed" : "ai.error"); };

export function TokenForm({ app, nodes, onMade, onCancel, login }: { app: TokenApp; nodes: ApiNode[]; onMade: (made: Made) => void; onCancel: () => void; login?: () => void }) {
  const { t } = useMcp(), id = useId();
  const [name, setName] = useState(app === "other" ? "" : nameOfApp(t, app)), [days, setDays] = useState(30);
  const [selected, select] = useState(new Set<string>()), [picking, setPicking] = useState(true);
  const [usage, setUsage] = useState(true), [events, setEvents] = useState(true);
  const [password, setPassword] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const picked = nodes.filter(node => selected.has(node.uid)), names = picked.slice(0, NAMED).map(node => node.name).join(", ");
  const ready = !!name.trim() && !!picked.length && !!password && !busy;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setBusy(true); setError("");
    try {
      const made = await api<{ id: string; token: string; watched: number }>("/token", { name: name.trim(), app, days, uids: picked.map(node => node.uid), usage, events, password, zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      onMade({ ...made, app, name: name.trim(), again: false, countsOnly: (usage || events) && !made.watched });
    } catch (e) { setPassword(""); setBusy(false); setError(failure(t, e)); }
  }
  const info = [["usage", usage, setUsage], ["events", events, setEvents]] as const;
  return <form className="aix-form" onSubmit={e => void submit(e)} data-testid="ai-token-form" data-leave={busy ? "busy" : picked.length || password ? "draft" : undefined}>
    <label className="tf-field">{t("aiToken.name")}<input className="settings-input" data-testid="ai-name" value={name} maxLength={60} autoFocus={app === "other"} placeholder={t("aiToken.nameExample")} onChange={e => setName(e.target.value)} /></label>
    <DaysChoice value={days} onPick={setDays} />
    <div className="tf-field" role="group" aria-labelledby={id}><span id={id}>{t("aiToken.nodes")}</span>
      <div className="aix-pick"><div aria-live="polite"><b>{t("restricted.selected", { count: picked.length })}</b>
        {!!picked.length && <small>{picked.length > NAMED ? t("aiToken.andMore", { names, more: picked.length - NAMED }) : names}</small>}</div>
        {(!picking || !!picked.length) && <button type="button" className="settings-btn" data-testid="ai-pick" aria-expanded={picking} onClick={() => setPicking(!picking)}>{t(picking ? "aiToken.fold" : "aiToken.change")}</button>}</div>
      {picking && <div className="aix-picker"><NodePicker nodes={nodes} selected={selected} select={select} /></div>}
      <small className="settings-field-hint">{t("ai.snapshot")}</small>
    </div>
    <fieldset className="nc-gets"><legend className="settings-input-label">{t("aiToken.reads")}</legend>
      <div><label><input type="checkbox" checked disabled /><span><b>{t("aiToken.counts")}</b><small>{t("aiToken.countsHint")}</small></span></label>
        {info.map(([key, on, set]) => <label key={key}><input type="checkbox" data-testid={"ai-read-" + key} checked={on} onChange={e => set(e.target.checked)} /><span><b>{t("aiToken." + key)}</b><small>{t(`aiToken.${key}Hint`)}</small></span></label>)}</div>
      <p className="settings-field-hint aix-leaves">{t("aiMonitoring.leaves")}</p>
    </fieldset>
    <PasswordField value={password} onChange={setPassword} />
    {error && <p role="alert" className="settings-err">{error}</p>}
    <div className="aix-go">
      {login && <button type="button" className="nc-link" data-testid="ai-login" onClick={login}>{t("aiToken.byLogin")}</button>}
      <button type="button" className="settings-btn" disabled={busy} onClick={onCancel}>{t("action.cancel")}</button>
      <button type="submit" className={primary} disabled={!ready} data-testid="ai-token-make">{t(busy ? "aiToken.making" : "aiToken.make")}</button></div>
  </form>;
}

function CopyButton({ text, of, testId }: { text: string; of: () => HTMLElement | null; testId?: string }) {
  const { t } = useMcp(), [state, set] = useState<"" | "copied" | "copyError">("");
  return <>{state === "copyError" && <small role="alert" className="settings-err">{t("ai.copyError")}</small>}
    <button type="button" className="settings-btn" data-testid={testId} onClick={async e => {
      const done = await copyText(text, e.currentTarget).then(() => true, () => false);
      set(done ? "copied" : "copyError");
      const box = of(); if (!done && box) getSelection()?.selectAllChildren(box);
    }}>{t(state === "copied" ? "twoFactor.copied" : "twoFactor.copy")}</button></>;
}
export function CopyLine({ text, testId, words }: { text: string; testId?: string; words?: boolean }) {
  const code = useRef<HTMLElement>(null);
  return <div className="aix-copy"><code ref={code} data-testid={testId} data-words={words || undefined}>{text}</code><CopyButton text={text} of={() => code.current} /></div>;
}
function CopyBlock({ where, text }: { where: ReactNode; text: string }) {
  const box = useRef<HTMLPreElement>(null);
  return <div className="nc-code"><div><p>{where}</p><CopyButton text={text} of={() => box.current} testId="ai-copy-settings" /></div><pre ref={box} data-testid="ai-settings-text">{text}</pre></div>;
}

/** The token is here once. What the app needs is ready to be copied, and the page sees the app arrive. */
export function TokenMade({ made, row, endpoint, onDone }: { made: Made; row?: Link; endpoint: string | null; onDone: () => void }) {
  const { t } = useMcp(), { app, token } = made;
  const here = location.origin + "/mcp", [url, setUrl] = useState(here), name = nameOfApp(t, app), known = app !== "other";
  const settings = settingsFor(app, url, token), asks = app === "vscode", once = <p className="aix-warn">{t(settings && !asks ? "aiToken.onceFile" : "aiToken.once")}</p>;
  const question = t(row?.monitoringOn ? "aiMonitoring.question" : "ai.ask");
  let no = 0;
  return <><div data-testid="ai-token-made">
    {made.again && <p className="aix-lead">{t("aiToken.before")}</p>}
    {made.countsOnly && <p className="aix-warn aix-lead" role="status">{t("aiToken.countsOnly")}</p>}
    {endpoint && <div className="aix-address tf-field">{t("aiToken.at")}<Choice label={t("aiToken.at")} value={url} onPick={setUrl} options={[[here, t("aiToken.here")], [endpoint, t("aiToken.domain")]]} /></div>}
    <ol className="nc-steps aix-steps">
      {settings ? <Step no={++no} title={t(app === "code" ? "aiToken.run" : "aiToken.addTo", { app: name })}>
        <CopyBlock where={app === "code" ? "" : asks ? t("aiToken.palette", { command: settings.where }) : <code>{settings.where}</code>} text={settings.text} />
        {app !== "code" && <p>{t(asks ? "aiToken.mergeInputs" : "aiToken.merge")}</p>}{!asks && once}
      </Step> : <Step no={++no} title={t(app === "n8n" ? "aiToken.n8nAddress" : "aiToken.address")}><CopyLine text={url} testId="ai-address" /><p>{t(app === "n8n" ? "aiToken.n8nTransport" : "aiToken.transport")}</p></Step>}
      {(!settings || asks) && <Step no={++no} title={t(asks ? "aiToken.asked" : "aiToken.enter", { app: name })}><CopyLine text={token} testId="ai-token" />{!asks && <p>{t("aiToken.bearer")}</p>}{once}</Step>}
      <Step no={++no} done={!!row?.seen} title={t(known ? "aiToken.askIn" : "aiToken.askApp", { app: name })}>
        <CopyLine text={question} words />
        {row?.seen ? <p className="aix-ok" role="status" data-testid="ai-connected"><b>{t("aiToken.connected")}</b>{row.seenFrom && <> · {row.seenFrom}</>}<Gap />{t("aiToken.more")}</p>
          : <p className="nc-wait" role="status" data-testid="ai-wait"><i aria-hidden="true" />{t("aiToken.wait")}</p>}
      </Step>
    </ol></div>
    <div className="aix-go aix-go--end"><button type="button" className={primary} data-testid="ai-token-done" onClick={onDone}>{t("aiToken.done")}</button></div>
  </>;
}
