import { useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { WriteError } from "@/lib/data-source/api";
import { acceptInvite, readInvite } from "@/lib/data-source/users";
import { useAuth } from "@/lib/auth/AuthProvider";
import { LockIcon, LoginFrame } from "./LoginOverlay";
import "./two-factor.css";

const MIN = 8;
const errorOf = (e: unknown) => e instanceof WriteError && e.status === 404 ? "invite.expired" : e instanceof WriteError && e.status === 429 ? "auth.tooManyAttempts" : "auth.unreachable";

/** Somebody opens the link that an administrator gave them, and chooses a password with it. */
export function Invite({ token, onDone }: { token: string; onDone: () => void }) {
  const { t } = useTranslation(), { refresh } = useAuth(), again = useRef<HTMLInputElement>(null);
  const found = useQuery({ queryKey: ["invite", token], queryFn: () => readInvite(token), staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false,
    retry: (count, e) => !(e instanceof WriteError) && count < 2 });
  const [password, setPassword] = useState(""), [confirm, setConfirm] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [signIn, setSignIn] = useState(false);
  const over = error === "invite.expired" || found.isError, short = !!confirm && password.length < MIN, differs = confirm.length >= password.length && confirm !== password;
  const leave = async () => { await refresh(); onDone(); };
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (over || signIn) return leave();
    if (busy || !found.data) return;
    if (password !== confirm) { again.current?.focus(); return; }
    setBusy(true); setError("");
    try {
      if ((await acceptInvite(token, password)).signIn) setSignIn(true);
      else await leave();
    } catch (e) { setError(errorOf(e)); }
    finally { setBusy(false); }
  }
  const field = (name: string, value: string, change: (text: string) => void, testId: string) => <label className="login-field">
    <span className="login-field-icon">{LockIcon}</span>
    <input ref={testId === "invite-again" ? again : undefined} className="login-field-input" type="password" autoComplete="new-password" data-testid={testId} readOnly={busy}
      autoFocus={testId === "invite-password"} value={value} aria-label={name} placeholder={name} onChange={e => { setError(""); change(e.target.value); }} />
  </label>;
  const reason = found.isError ? errorOf(found.error) : error;
  return <LoginFrame busy={busy} onSubmit={e => void submit(e)}>
    {over ? <div className="tf-ask" role="alert" data-testid="invite-over"><h2>{t("invite.over")}</h2><p>{t(reason)}</p></div>
      : signIn ? <div className="tf-ask" role="status"><h2>{t("invite.done")}</h2><p>{t("invite.signIn")}</p></div>
      : found.data ? <>
        <div className="tf-ask"><h2>{t("invite.title", { name: found.data.username })}</h2><p>{t("invite.hint")}</p></div>
        <input type="hidden" name="username" autoComplete="username" value={found.data.username} />
        <div className="login-fields">
          {field(t("settings.newPassword"), password, setPassword, "invite-password")}
          {field(t("settings.confirmPassword"), confirm, setConfirm, "invite-again")}
        </div>
        {(error || short || differs) && <div className="login-err" role="alert">{t(error || (short ? "settings.passwordTooShort" : "settings.passwordMismatch"))}</div>}
      </> : <div className="tf-ask" role="status"><p>{t("invite.reading")}</p></div>}
    <button className="login-submit" type="submit" data-testid="invite-submit" disabled={busy || !over && !signIn && (!found.data || password.length < MIN || confirm !== password)}>
      {busy ? "…" : t(over ? "invite.open" : signIn ? "auth.signIn" : "invite.start")}</button>
  </LoginFrame>;
}
