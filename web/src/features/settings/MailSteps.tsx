import { useId, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { ChannelTarget, ChannelView, MailAccount } from "@/lib/data-source/api";
import { isMicrosoft, isOtherService, mailServiceOf, usualPort, type MailServer, type Security } from "@/lib/mail-services";
import { Choice, Step, type Place } from "./ConnectParts";

export type MailDraft = {
  /** Whether the account is being entered. A saved one stays as it is until somebody changes it. */
  entering: boolean; address: string; password: string;
  /** The server is entered by hand: chosen with the link, or because the service is unknown once the address was left. */
  own: boolean; left: boolean; host: string; security: Security; port: string; user: string;
  /** Null as long as the mail goes to the address it comes from. */
  to: string | null; zone: string;
};
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const noServer = { host: "", security: "starttls" as Security, port: String(usualPort.starttls) };
const sameServer = (a: MailServer, b: MailServer) => a.host === b.host && a.port === b.port && a.security === b.security;

export function mailDraft(channel?: ChannelView, account?: MailAccount | null): MailDraft {
  const known = account && mailServiceOf(account.address), own = !!account && !(known && sameServer(known, account) && [null, account.address].includes(account.user));
  return { entering: !account, address: account?.address ?? "", password: "", own, left: false,
    // A server that came with a mail service says nothing about the next address.
    ...(own ? { host: account.host, security: account.security, port: String(account.port) } : noServer),
    user: account?.user === account?.address ? "" : account?.user ?? "", to: channel?.mail?.to.join(", ") ?? null, zone: channel?.mail?.zone ?? here() };
}

const looksRight = (address: string) => /^[^\s@,;]+@[^\s@,;]+$/.test(address.trim());
/** What has to be asked for an address. */
function read(draft: MailDraft, account?: MailAccount | null) {
  const address = draft.address.trim(), service = mailServiceOf(address), byHand = draft.own || (looksRight(address) && isOtherService(address, draft.left));
  const server: MailServer | undefined = byHand ? { host: draft.host.trim(), port: Number(draft.port), security: draft.security }
    : service && { host: service.host, port: service.port, security: service.security };
  const user = byHand && draft.user.trim() || undefined;
  // Google shows an app password in groups of four. The spaces are not part of it.
  const password = !byHand && service?.hint === "google" ? draft.password.replace(/\s/g, "") : draft.password;
  const keeps = !!account?.user && !!server && sameServer(server, account) && (user ?? address) === account.user;
  return { address, service, byHand, server, user, password, keeps };
}
const readersOf = (text: string) => [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
const readersShown = (draft: MailDraft) => draft.to ?? (draft.entering && looksRight(draft.address) ? draft.address.trim() : "");

export function mailPlace(draft: MailDraft, first: MailDraft, channel?: ChannelView, account?: MailAccount | null): Place {
  const { address, byHand, server, user, password, keeps } = read(draft, account), to = readersOf(readersShown(draft)), saved = channel?.mail;
  const target: ChannelTarget = {
    account: draft.entering && server ? { address, ...server, user, password: password || (keeps ? undefined : null) } : undefined,
    to: saved && saved.to.join() === to.join() ? undefined : to, zone: saved?.zone === draft.zone ? undefined : draft.zone,
  };
  const typed = ({ address, password, host, port, security, user, to, zone }: MailDraft) => JSON.stringify([address, password, host, port, security, user, to, zone]);
  const complete = looksRight(address) && !!server && (byHand ? !!server.host && server.port > 0 : !!password || keeps);
  return { target, ready: to.length > 0 && (!draft.entering || complete), dirty: typed(draft) !== typed(first) };
}

export function MailSteps({ channel, account, draft, first, onDraft, field, tested, test, result }: {
  channel?: ChannelView; account?: MailAccount | null; draft: MailDraft; first: MailDraft; onDraft: (draft: MailDraft) => void; field: RefObject<HTMLInputElement | null>;
  tested: boolean; test: ReactNode; result: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId(), { entering } = draft, { address, service, byHand, server, password, keeps } = read(draft, account);
  const set = (change: Partial<MailDraft>) => onDraft({ ...draft, ...change });
  const refused = entering && !byHand && isMicrosoft(address), asks = byHand || !!service;
  const secretField = <label className="settings-input-row">
    <span className="settings-input-label">{t(byHand ? "notify.mail.password" : "notify.mail.appPassword")}</span>
    <input className="settings-input" type="password" autoComplete="off" spellCheck={false} data-testid="mail-password" aria-describedby={id} value={draft.password}
      placeholder={keeps ? t("notify.mail.passwordKept") : ""} onChange={e => set({ password: e.target.value })} />
  </label>;
  return <>
    <Step no={channel ? undefined : 1} done={!entering || (looksRight(address) && !!server && (byHand ? !!server.host : !!password || keeps))} title={t("notify.mail.from")}>
      {!entering && account ? <>
        <div className="nc-chat">
          <div><b>{account.address}</b><small>{account.host}</small></div>
          <button type="button" className="settings-btn" onClick={() => set({ entering: true })}>{t("notify.mail.change")}</button>
        </div>
        <p className="settings-field-hint">{t("notify.mail.shared")}</p>
      </> : <>
        <div className="nc-fields">
          <label className="settings-input-row">
            <span className="settings-input-label">{t("notify.mail.address")}</span>
            <input ref={field} className="settings-input" type="email" inputMode="email" autoCapitalize="none" autoComplete="off" spellCheck={false} data-testid="mail-address"
              value={draft.address} placeholder="name@gmail.com" onChange={e => set({ address: e.target.value })} onBlur={() => looksRight(address) && !byHand && !service && set({ left: true })} />
          </label>
          {byHand && <>
            <label className="settings-input-row">
              <span className="settings-input-label">{t("notify.mail.host")}</span>
              <input className="settings-input" inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false} data-testid="mail-host"
                value={draft.host} placeholder="smtp.example.com" onChange={e => set({ host: e.target.value })} />
            </label>
            <div className="settings-input-row">
              <span className="settings-input-label">{t("notify.mail.security")}</span>
              <Choice<Security> label={t("notify.mail.security")} value={draft.security} options={[["starttls", "STARTTLS"], ["tls", "TLS"], ["none", t("notify.mail.none")]]}
                onPick={security => set({ security, ...(draft.port === String(usualPort[draft.security]) ? { port: String(usualPort[security]) } : {}) })} />
            </div>
            <label className="settings-input-row">
              <span className="settings-input-label">{t("notify.mail.port")}</span>
              <input className="settings-input" inputMode="numeric" autoComplete="off" maxLength={5} data-testid="mail-port"
                value={draft.port} onChange={e => set({ port: e.target.value.replace(/\D/g, "") })} />
            </label>
            <label className="settings-input-row">
              <span className="settings-input-label">{t("notify.mail.user")}</span>
              <input className="settings-input" autoCapitalize="none" autoComplete="off" spellCheck={false} data-testid="mail-user"
                value={draft.user} placeholder={address} onChange={e => set({ user: e.target.value })} />
            </label>
          </>}
          {asks && secretField}
        </div>
        {refused && <p role="status" className="settings-err">{t("notify.mail.microsoft")}</p>}
        {byHand && draft.security === "none" && <p role="status" className="settings-field-hint nc-note">{t("notify.mail.open")}</p>}
        {!refused && <p className="settings-field-hint" id={id}>{t(byHand ? "notify.mail.hint.own" : service ? "notify.mail.hint." + service.hint : "notify.mail.hint.first")}
          {asks && " " + t("notify.addressHint")}</p>}
        {!refused && <p className="settings-field-hint">{t(account ? "notify.mail.shared" : "notify.mail.once")}</p>}
        {(!byHand || service || account) && <div className="nc-links">
          {!byHand && service && <a className="nc-link" href={service.help} target="_blank" rel="noopener noreferrer">{t("notify.mail.help")} ↗</a>}
          {(!byHand || service) && <button type="button" className="nc-link" aria-expanded={byHand}
            onClick={() => set({ own: !byHand, left: false, ...(!byHand && service ? { host: service.host, security: service.security, port: String(service.port) } : noServer) })}>
            {t(byHand ? "notify.mail.automatic" : "notify.mail.byHand")}</button>}
          {account && <button type="button" className="nc-link" onClick={() => onDraft({ ...first, to: draft.to, zone: draft.zone })}>{t("notify.mail.keep")}</button>}
        </div>}
      </>}
    </Step>
    <Step no={channel ? undefined : 2} done={tested} title={t("notify.mail.to")}>
      <div className="nc-line">
        <input ref={entering ? undefined : field} className="settings-input" inputMode="email" autoCapitalize="none" autoComplete="off" spellCheck={false} data-testid="mail-to"
          aria-label={t("notify.mail.to")} aria-describedby={id + "-to"} value={readersShown(draft)} placeholder="name@example.com" onChange={e => set({ to: e.target.value })} />
        {test}
      </div>
      {result}
      <p className="settings-field-hint" id={id + "-to"}>{t("notify.mail.toHint")}</p>
    </Step>
  </>;
}

/** A mail shows the same time to every reader, so somebody has to say which. */
export function MailZone({ draft, onDraft }: { draft: MailDraft; onDraft: (draft: MailDraft) => void }) {
  const { t } = useTranslation(), zone = here();
  return <div className="nc-scope">
    <span className="settings-field-hint">{t("notify.mail.zone", { zone: draft.zone })}</span>
    {zone !== draft.zone && <button type="button" className="nc-link" onClick={() => onDraft({ ...draft, zone })}>{t("notify.mail.zoneHere", { zone })}</button>}
  </div>;
}
