import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { copyText } from "@/lib/copy-text";
import { api, nameOfLink, standingOf, wayOfLink, type Link, type Made } from "./ai-links";
import { DaysChoice, failure, PasswordField } from "./AiTokens";
import { useMcp } from "./McpScope";

const primary = "settings-btn settings-btn--primary";
export type Rights = "monitoring" | "books" | "nodes";

export function AiDialog({ busy, onClose, children, testId }: { busy: boolean; onClose: () => void; children: (title: string) => ReactNode; testId: string }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const box = ref.current!; box.showModal(); return () => box.close(); }, []);
  return <dialog ref={ref} className="tf-dialog us-dialog aix-dialog" aria-labelledby={id} data-testid={testId}
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }} onClose={() => onClose()}>{children(id)}</dialog>;
}

/** One question with one answer that does something. */
export function AiAsk({ title, text, answer, bad, password: asks, run, onClose, testId }: { title: string; text: string; answer: string; bad?: boolean; password?: boolean; run: (password: string) => Promise<unknown>; onClose: () => void; testId: string }) {
  const { t } = useMcp(), [password, setPassword] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || asks && !password) return;
    setBusy(true); setError("");
    try { await run(password); onClose(); } catch (e) { setPassword(""); setBusy(false); setError(asks ? failure(t, e) : t("ai.unconfirmed")); }
  }
  return <AiDialog busy={busy} onClose={onClose} testId={testId}>{id => <form onSubmit={e => void submit(e)}>
    <div><h2 id={id}>{title}</h2><p>{text}</p></div>
    {asks && <PasswordField value={password} onChange={setPassword} autoFocus />}
    {error && <p role="alert" className="settings-err">{error}</p>}
    <div className="tf-actions"><button type="button" className="settings-btn" disabled={busy} onClick={onClose}>{t("action.cancel")}</button>
      <button type="submit" className={bad ? "settings-btn us-bad" : primary} disabled={busy || asks && !password} data-testid="ai-confirm">{answer}</button></div>
  </form>}</AiDialog>;
}

export function AiManage({ row, since, onRights, onMade, reload, onClose }: { row: Link; since: (at: string) => string; onRights: (of: Rights) => void; onMade: (made: Made) => void; reload: () => Promise<unknown>; onClose: () => void }) {
  const { t, time } = useMcp(), title = nameOfLink(t, row.app), standing = standingOf(row), on = standing === "active", mine = row.mine && row.books, token = !!row.name;
  const [step, setStep] = useState<"renew" | "resume" | "revoke" | null>(null), [days, setDays] = useState(30), [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [copied, setCopied] = useState("");
  const go = (next: typeof step) => { setPassword(""); setError(""); setStep(next); };
  async function run(what: "renew" | "resume" | "revoke" | "pause") {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (what === "renew") {
        const made = await api<{ id: string; token: string }>("/token-renew", { id: row.id, days, password });
        await reload();
        return onMade({ ...made, app: row.client ?? "other", name: title, again: true, countsOnly: false });
      }
      await api(what === "resume" ? "/token-resume" : "/" + what, { id: row.id, ...(what === "resume" && { password }) });
      await reload();
      if (what === "revoke") return onClose();
      go(null);
    } catch (e) { setPassword(""); setError(what === "revoke" || what === "pause" ? t("ai.unconfirmed") : failure(t, e)); }
    setBusy(false);
  }
  const rights: [Rights, string, string, number][] = [
    ["monitoring", t("aiToken.manage.monitoring"), t("aiToken.manage.can." + (row.usage && row.events ? "both" : row.usage ? "usage" : row.events ? "events" : "none")), 0],
    ["books", t("aiToken.manage.books"), t("aiToken.manage.can." + (row.bookMode ? "books_" + row.bookMode : "none")), row.proposals],
    ["nodes", t("aiToken.manage.nodes"), t("aiToken.manage.can." + (row.nodeMode ? "nodes_" + row.nodeMode : "none")), row.nodeProposals],
  ];
  const line = (key: string, text: ReactNode, button: ReactNode, detail?: ReactNode) => <div key={key}><span>{text}{detail && <small>{detail}</small>}</span>{button}</div>;
  const at = row.last ?? row.seen, last = at ? t("aiToken.last", { when: since(at) }) : t("aiToken.never");
  return <AiDialog busy={busy} onClose={step ? () => go(null) : onClose} testId="ai-manage">{id => <>
    <div className="tf-head"><h2 id={id}>{title}</h2><span>{wayOfLink(t, row)}</span></div>
    {!step ? <>
      <p>{!row.mine && (row.maker ?? t("users.gone")) + " · "}{!on && t("aiToken.standing." + standing) + " · "}{last}{row.seenFrom && " · " + row.seenFrom}</p>
      {error && <p role="alert" className="settings-err">{error}</p>}
      <div className="us-rows aix-rows">
        {mine && rights.map(([of, name, can, waiting]) => line(of, name, <button type="button" className="settings-btn" disabled={busy} data-testid={"ai-link-" + of} onClick={() => onRights(of)}>{t(on ? "aiToken.change" : "aiToken.view")}</button>,
          <>{can}{!!waiting && <b> · {t("aiToken.waiting", { count: waiting })}</b>}</>))}
        {on && mine && line("question", t("ai.first"), <button type="button" className="settings-btn" onClick={async e => { try { await copyText(t(row.monitoringOn ? "aiMonitoring.question" : "ai.ask"), e.currentTarget); setCopied("twoFactor.copied"); } catch { setCopied("ai.copyError"); } }}>{t(copied === "twoFactor.copied" ? copied : "twoFactor.copy")}</button>, t(copied === "ai.copyError" ? copied : "aiToken.manage.question"))}
        {token && row.mine && standing !== "revoked" && standing !== "suspended" && line("token", t("aiToken.token"), <button type="button" className="settings-btn" disabled={busy} data-testid="ai-renew" onClick={() => go("renew")}>{t("aiToken.manage.renew")}</button>,
          t("aiToken.manage.renewHint", { date: time(Date.parse(row.expires), false, true) }))}
        {token && row.mine && standing === "paused" ? line("resume", t("aiToken.manage.resume"), <button type="button" className="settings-btn" disabled={busy} data-testid="ai-resume" onClick={() => go("resume")}>{t("aiToken.manage.allow")}</button>, t("aiToken.manage.resumeHint"))
          : (on || standing === "pending") && line("pause", t("aiToken.manage.pause"), <button type="button" className="settings-btn" disabled={busy} data-testid="ai-pause" onClick={() => void run("pause")}>{t("aiToken.manage.pause")}</button>, t(token ? "aiToken.manage.pauseHint" : "aiToken.manage.pauseLogin"))}
        {standing !== "revoked" && line("revoke", t("aiToken.manage.revoke"), <button type="button" className="settings-btn us-bad" disabled={busy} data-testid="ai-revoke" onClick={() => go("revoke")}>{t("aiToken.manage.revoke")}</button>, t("aiToken.manage.revokeHint"))}
      </div>
      {!token && !row.books && <p className="aix-note">{t("books.reconnect")}</p>}
      {!token && standing === "paused" && <p className="aix-note">{t("ai.paused")}</p>}
      <div className="tf-actions"><button type="button" className="settings-btn" disabled={busy} onClick={onClose}>{t("aiToken.close")}</button></div>
    </> : <form className="aix-step" onSubmit={e => { e.preventDefault(); if (step === "revoke" || password) void run(step); }}>
      <p>{t(`aiToken.manage.${step}Ask`)}</p>
      {step === "renew" && <DaysChoice value={days} onPick={setDays} />}
      {step !== "revoke" && <PasswordField value={password} onChange={setPassword} autoFocus />}
      {error && <p role="alert" className="settings-err">{error}</p>}
      <div className="tf-actions"><button type="button" className="settings-btn" disabled={busy} onClick={() => go(null)}>{t("action.cancel")}</button>
        <button type="submit" className={step === "revoke" ? "settings-btn us-bad" : primary} disabled={busy || step !== "revoke" && !password} data-testid="ai-confirm">{t(step === "renew" ? "aiToken.manage.renew" : step === "resume" ? "aiToken.manage.allow" : "aiToken.manage.revoke")}</button></div>
    </form>}
  </>}</AiDialog>;
}
