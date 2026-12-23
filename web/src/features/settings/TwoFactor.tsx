import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { encode } from "uqr";
import { CodeInput } from "@/features/auth/CodeInput";
import { errorKey, fetchTwoFactor, twoFactor, TwoFactorError } from "@/features/auth/two-factor";
import "@/features/auth/two-factor.css";
import { useAuth } from "@/lib/auth/AuthProvider";
import { copyText } from "@/lib/copy-text";

type Task = "on" | "off" | "codes";
type Done = (task?: Task) => void;

export function TwoFactor() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { data, isError } = useQuery({ queryKey: ["two-factor"], queryFn: fetchTwoFactor });
  const [task, setTask] = useState<Task | null>(null);
  const [done, setDone] = useState<Task | null>(null);
  const open = (next: Task) => { setDone(null); setTask(next); };
  const close: Done = finished => {
    setTask(null);
    setDone(finished ?? null);
    void qc.invalidateQueries({ queryKey: ["two-factor"] });
  };
  const on = !!data?.enabledAt;
  return <section className="tf-box" aria-labelledby="tf-title" data-testid="two-factor">
    <div className="tf-line">
      <div>
        <h3 id="tf-title">{t("twoFactor.title")}</h3>
        {data && <span className="tf-state" data-on={on}>{on
          ? t("twoFactor.on", { date: new Date(data.enabledAt!).toLocaleDateString(i18n.language, { dateStyle: "medium" }) })
          : t("twoFactor.off")}</span>}
      </div>
      {data && <button className="settings-btn" data-testid="two-factor-switch" disabled={!on && !data.available}
        aria-label={t(on ? "twoFactor.turnOffFull" : "twoFactor.turnOnFull")}
        onClick={() => open(on ? "off" : "on")}>{t(on ? "twoFactor.turnOff" : "twoFactor.turnOn")}</button>}
    </div>
    {isError && !data && <p role="alert" className="settings-err">{t("twoFactor.loadFailed")}</p>}
    {on ? <div className="tf-line tf-more">
      <div>{t("twoFactor.recovery")}
        <span className={"tf-state" + (data.codesLeft < 3 ? " tf-warn" : "")} data-testid="two-factor-left">
          {t("twoFactor.left", { left: data.codesLeft, total: data.codesTotal })}</span></div>
      <button className="settings-btn" data-testid="two-factor-codes" onClick={() => open("codes")}>{t("twoFactor.renew")}</button>
    </div> : data && <p className="tf-more">{t(data.available ? "twoFactor.hint" : "twoFactor.needSecret")}</p>}
    {done && <p role="status" className="settings-ok">{t("twoFactor.done." + done)}</p>}
    {task && <Steps task={task} onClose={close} />}
  </section>;
}

function Steps({ task, onClose }: { task: Task; onClose: Done }) {
  const { t } = useTranslation();
  const { username } = useAuth();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [app, setApp] = useState<{ key: string; setup: string } | null>(null);
  const [made, setMade] = useState<{ codes: string[]; ready: string } | null>(null);
  const [kept, setKept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TwoFactorError | null>(null);
  const step = made ? "save" : app ? "scan" : "ask";

  useEffect(() => {
    const box = dialog.current!;
    box.showModal();
    return () => box.close();
  }, []);
  useEffect(() => { field.current?.focus(); }, [step]);

  async function go(digits = code) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (made) {
        await twoFactor(task === "on" ? "enable" : "codes-saved", { ready: made.ready });
        return onClose(task);
      }
      if (app) setMade(await twoFactor("verify", { setup: app.setup, code: digits }));
      else if (task === "on") setApp(await twoFactor("setup", { password }));
      else {
        const proof = { password, [recovery ? "recovery" : "code"]: digits };
        if (task === "codes") setMade(await twoFactor("codes", proof));
        else {
          await twoFactor("disable", proof);
          return onClose(task);
        }
      }
      setPassword("");
      setCode("");
    } catch (e) {
      const failure = e instanceof TwoFactorError ? e : new TwoFactorError("unreachable");
      // Another tab got there first. The box behind this window shows the result.
      if (failure.code === "already_on" || failure.code === "already_off") return onClose();
      setError(failure);
      if (failure.code !== "unreachable" && failure.code !== "password") setCode("");
      if (failure.code === "expired") { setApp(null); setMade(null); setKept(false); }
    } finally { setBusy(false); }
  }

  const title = made ? "twoFactor.save" : app ? "twoFactor.connect" :
    { on: "twoFactor.turnOnFull", off: "twoFactor.turnOffFull", codes: "twoFactor.renewTitle" }[task];
  const ready = made ? kept : app ? code.length === 6 :
    !!password && (task === "on" || (recovery ? !!code.trim() : code.length === 6));
  const codeField = (label: string, full?: (digits: string) => void) => <label className="tf-field">{label}
    <CodeInput key={String(recovery)} ref={app ? field : undefined} autoFocus recovery={recovery} value={code} onChange={text => { setError(null); setCode(text); }}
      onFull={full} className="settings-input" data-testid="two-factor-code" readOnly={busy} />
  </label>;

  return <dialog ref={dialog} className="tf-dialog" aria-labelledby={id} data-testid="two-factor-steps"
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}
    // A browser closes it anyway when Escape is pressed twice.
    onClose={() => onClose()}>
    <form onSubmit={e => { e.preventDefault(); if (ready) void go(); }} data-leave={busy ? "busy" : undefined}>
      <div className="tf-head"><h2 id={id}>{t(title)}</h2>{task === "on" && step !== "ask" && <span>{app && made ? 2 : 1} / 2</span>}</div>
      {step === "ask" && <>
        <p>{t({ on: "twoFactor.passwordHint", off: "twoFactor.turnOffHint", codes: "twoFactor.renewHint" }[task])}</p>
        <input type="hidden" name="username" autoComplete="username" value={username ?? ""} />
        <label className="tf-field">{t("settings.currentPassword")}
          <input ref={field} className="settings-input" type="password" autoComplete="current-password" readOnly={busy}
            data-testid="two-factor-password" value={password} onChange={e => { setError(null); setPassword(e.target.value); }} />
        </label>
        {task !== "on" && <>
          {codeField(t(recovery ? "twoFactor.recoveryCode" : "twoFactor.code"))}
          <button type="button" className="tf-link" onClick={() => { setRecovery(!recovery); setCode(""); setError(null); }}>
            {t(recovery ? "twoFactor.useCode" : "twoFactor.useRecovery")}</button>
        </>}
      </>}
      {step === "scan" && app && <>
        <div className="tf-scan">
          <Qr text={appLink(username ?? "admin", app.key)} label={t("twoFactor.qr")} />
          <div><p>{t("twoFactor.scan")}</p><p className="tf-quiet">{t("twoFactor.scanKey")}</p>
            <code data-testid="two-factor-key">{app.key.replace(/.{4}(?=.)/g, "$& ")}</code></div>
        </div>
        {codeField(t("twoFactor.appCode"), digits => void go(digits))}
      </>}
      {step === "save" && made && <Codes codes={made.codes} username={username ?? "admin"} kept={kept} setKept={setKept} />}
      {error && <p role="alert" className="settings-err">{t(errorKey(error.code), { count: error.minutes })}</p>}
      <div className="tf-actions">
        <button type="button" className="settings-btn" disabled={busy} onClick={() => onClose()}>{t("action.cancel")}</button>
        <button className="settings-btn settings-btn--primary" data-testid="two-factor-next" disabled={busy || !ready}>
          {t(made ? (task === "on" ? "twoFactor.confirmOn" : "twoFactor.replace") : task === "off" ? "twoFactor.confirmOff" : "twoFactor.next")}
        </button>
      </div>
    </form>
  </dialog>;
}

/** Names the host too, because one person may run more than one Dorack. */
function appLink(username: string, key: string) {
  return "otpauth://totp/" + encodeURIComponent("Dorack") + ":" + encodeURIComponent(username + "@" + location.hostname) +
    "?secret=" + key + "&issuer=Dorack";
}

function Qr({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { size, data } = encode(text, { ecc: "M", border: 4 });
    return { size, path: data.flatMap((row, y) => row.map((dark, x) => dark ? `M${x} ${y}h1v1h-1z` : "")).join("") };
  }, [text]);
  return <svg className="tf-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
    <rect width={size} height={size} fill="#fff" /><path d={path} fill="#000" />
  </svg>;
}

function Codes({ codes, username, kept, setKept }: {
  codes: string[]; username: string; kept: boolean; setKept: (kept: boolean) => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<"copied" | "copyFailed" | "">("");
  function download() {
    const text = ["Dorack " + t("twoFactor.recovery"), username + "@" + location.host, new Date().toISOString().slice(0, 10), "", ...codes, ""];
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text.join("\n")], { type: "text/plain" }));
    link.download = "dorack-recovery-codes.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return <>
    <p>{t("twoFactor.saveHint")}</p>
    <ul className="tf-codes" data-testid="two-factor-list">{codes.map(code => <li key={code}>{code}</li>)}</ul>
    <div className="tf-tools">
      <button type="button" className="settings-btn" onClick={e => {
        copyText(codes.join("\n"), e.currentTarget).then(() => setCopied("copied"), () => setCopied("copyFailed"));
      }}>{t("twoFactor.copy")}</button>
      <button type="button" className="settings-btn" onClick={download}>{t("twoFactor.download")}</button>
      <span role="status" className={copied === "copyFailed" ? "settings-err" : "settings-ok"}>{copied && t("twoFactor." + copied)}</span>
    </div>
    <label className="tf-kept"><input type="checkbox" checked={kept} data-testid="two-factor-kept"
      onChange={e => setKept(e.target.checked)} />{t("twoFactor.kept")}</label>
  </>;
}
