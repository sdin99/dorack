import { useId, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { ChannelTarget, ChannelView, Gets, MailAccount, Notifications } from "@/lib/data-source/api";
import { isMicrosoft, isOtherService, mailServiceOf, usualPort, type MailServer, type Security } from "@/lib/mail-services";
import { Choice, Step, type Place } from "./ConnectParts";
import { MicrosoftFields, MicrosoftLinks, MicrosoftRight, appOf, noApp, readApp, rightNeeded, type AppDraft } from "./MicrosoftSteps";

export type MailDraft = AppDraft & {
  /** Whether the account is being entered. A saved one stays as it is until somebody changes it. */
  entering: boolean; address: string; password: string;
  /** The server is entered by hand: chosen with the link, or because the service is unknown once the address was left. */
  own: boolean; left: boolean; host: string; security: Security; port: string; user: string;
  /** The mail goes through Microsoft 365. An address of a company does not show that. */
  microsoft: boolean;
  /** Null as long as the mail goes to the address it comes from. */
  to: string | null; zone: string;
};
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const noServer = { host: "", security: "starttls" as Security, port: String(usualPort.starttls) };
const sameServer = (a: MailServer, b: MailServer) => a.host === b.host && a.port === b.port && a.security === b.security;
const serverOf = (account?: MailAccount | null) => account && "host" in account ? account : null;

export function mailDraft(channel?: ChannelView, account?: MailAccount | null, renew = false): MailDraft {
  const app = appOf(account), box = serverOf(account), known = box && mailServiceOf(box.address), own = !!box && !(known && sameServer(known, box) && [null, box.address].includes(box.user));
  return { ...noApp, ...(app && { tenant: app.tenant, client: app.client, expires: app.expires }), microsoft: !!app, entering: !account || renew,
    address: account?.address ?? "", password: "", own, left: !!app,
    // A server that came with a mail service says nothing about the next address.
    ...(own ? { host: box.host, security: box.security, port: String(box.port) } : noServer),
    user: box?.user === box?.address ? "" : box?.user ?? "", to: channel?.mail?.to.join(", ") ?? null, zone: channel?.mail?.zone ?? here() };
}

const looksRight = (address: string) => /^[^\s@,;]+@[^\s@,;]+$/.test(address.trim());
/** What has to be asked for an address. */
function read(draft: MailDraft, account?: MailAccount | null) {
  const address = draft.address.trim(), service = mailServiceOf(address), other = looksRight(address) && isOtherService(address, draft.left);
  if (other && draft.microsoft) return { address, other, byHand: false, microsoft: true, ...readApp(draft, account) };
  const byHand = draft.own || other, box = serverOf(account);
  const server: MailServer | undefined = byHand ? { host: draft.host.trim(), port: Number(draft.port), security: draft.security }
    : service && { host: service.host, port: service.port, security: service.security };
  const user = byHand && draft.user.trim() || undefined;
  // Google shows an app password in groups of four. The spaces are not part of it.
  const password = !byHand && service?.hint === "google" ? draft.password.replace(/\s/g, "") : draft.password;
  const keeps = !!box?.user && !!server && sameServer(server, box) && (user ?? address) === box.user;
  return { address, service, other, byHand, microsoft: false, app: undefined, server, user, password, keeps,
    complete: looksRight(address) && !!server && (byHand ? !!server.host && server.port > 0 : !!password || keeps) };
}
const readersOf = (text: string) => [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
const readersShown = (draft: MailDraft) => draft.to ?? (draft.entering && looksRight(draft.address) ? draft.address.trim() : "");

export function mailPlace(draft: MailDraft, first: MailDraft, channel?: ChannelView, account?: MailAccount | null): Place {
  const { address, app, server, user, password, keeps, complete } = read(draft, account), to = readersOf(readersShown(draft)), saved = channel?.mail;
  const target: ChannelTarget = {
    account: !draft.entering ? undefined : app ? { address, ...app } : server && { address, ...server, user, password: password || (keeps ? undefined : null) },
    to: saved && saved.to.join() === to.join() ? undefined : to, zone: saved?.zone === draft.zone ? undefined : draft.zone,
  };
  const typed = ({ entering, own, left, ...rest }: MailDraft) => JSON.stringify(rest);
  return { target, ready: to.length > 0 && (!draft.entering || complete), dirty: typed(draft) !== typed(first) };
}

/** What an administrator still has to do before the mail can go out. */
export function mailRight(draft: MailDraft, account?: MailAccount | null) {
  const { address, microsoft } = read(draft, account);
  return draft.entering && microsoft ? rightNeeded(address, draft, account) : null;
}

export function MailSteps({ channel, account, draft, first, onDraft, field, tested, test, result }: {
  channel?: ChannelView; account?: MailAccount | null; draft: MailDraft; first: MailDraft; onDraft: (draft: MailDraft) => void; field: RefObject<HTMLInputElement | null>;
  tested: boolean; test: ReactNode; result: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const id = useId(), { entering } = draft, { address, app, service, other, byHand, microsoft, keeps, complete } = read(draft, account);
  const saved = appOf(account), right = mailRight(draft, account);
  const set = (change: Partial<MailDraft>) => onDraft({ ...draft, ...change });
  const refused = entering && !byHand && isMicrosoft(address), asks = byHand || !!service;
  const secretField = <label className="settings-input-row">
    <span className="settings-input-label">{t(byHand ? "notify.mail.password" : "notify.mail.appPassword")}</span>
    <input className="settings-input" type="password" autoComplete="off" spellCheck={false} data-testid="mail-password" aria-describedby={id} value={draft.password}
      placeholder={keeps ? t("notify.mail.passwordKept") : ""} onChange={e => set({ password: e.target.value })} />
  </label>;
  return <>
    <Step no={channel ? undefined : 1} done={!entering || complete} title={t("notify.mail.from")}>
      {!entering && account ? <>
        <div className="nc-chat">
          <div><b>{account.address}</b><small>{!saved ? serverOf(account)?.host
            : "Microsoft 365 · " + t("notify.m365.until", { date: new Date(saved.expires + "T00:00").toLocaleDateString(i18n.language, { dateStyle: "medium" }) })}</small></div>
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
          {other && <div className="settings-input-row">
            <span className="settings-input-label">{t("notify.m365.way")}</span>
            <Choice label={t("notify.m365.way")} value={microsoft} options={[[false, t("notify.mail.host")], [true, "Microsoft 365"]]} onPick={microsoft => set({ microsoft, left: true })} />
          </div>}
          {microsoft && <MicrosoftFields draft={draft} account={account} onDraft={set} />}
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
        {other && byHand && <p className="settings-field-hint">{t("notify.m365.choose")}</p>}
        {!refused && !microsoft && <p className="settings-field-hint" id={id}>{t(byHand ? "notify.mail.hint.own" : service ? "notify.mail.hint." + service.hint : "notify.mail.hint.first")}
          {asks && " " + t("notify.addressHint")}</p>}
        {!refused && <p className="settings-field-hint">{t(account ? "notify.mail.shared" : "notify.mail.once")}</p>}
        {(!byHand || service || account) && <div className="nc-links">
          {microsoft && <MicrosoftLinks />}
          {!byHand && service && <a className="nc-link" href={service.help} target="_blank" rel="noopener noreferrer">{t("notify.mail.help")} ↗</a>}
          {!microsoft && (!byHand || service) && <button type="button" className="nc-link" aria-expanded={byHand}
            onClick={() => set({ own: !byHand, left: false, ...(!byHand && service ? { host: service.host, security: service.security, port: String(service.port) } : noServer) })}>
            {t(byHand ? "notify.mail.automatic" : "notify.mail.byHand")}</button>}
          {account && <button type="button" className="nc-link" onClick={() => onDraft({ ...first, entering: false, to: draft.to, zone: draft.zone })}>{t("notify.mail.keep")}</button>}
        </div>}
      </>}
    </Step>
    {right && <MicrosoftRight no={channel ? undefined : 2} done={tested} address={address} client={app!.client} only={right} />}
    <Step no={channel ? undefined : right ? 3 : 2} done={tested} title={t("notify.mail.to")}>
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
const GETS: Gets[] = ["alerts", "week", "month"];
/** A mail has the room for more than what just went wrong. */
export function MailGets({ value, reports, onPick }: { value: Gets[]; reports: Notifications["reports"]; onPick: (value: Gets[]) => void }) {
  const { t, i18n } = useTranslation(), time = new Date(2026, 0, 5, reports.hour).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return <fieldset className="nc-gets nc-scope">
    <legend className="settings-input-label">{t("notify.gets.title")}</legend>
    <div>{GETS.map(one => <label key={one}><input type="checkbox" data-testid={"gets-" + one} checked={value.includes(one)} onChange={() => onPick(GETS.filter(other => value.includes(other) !== (other === one)))} />
      <span><b>{t("notify.gets." + one)}</b><small>{t(`notify.gets.${one}Hint`, { time })}</small></span></label>)}</div>
    {!reports.on && value.some(one => one !== "alerts") && <p className="settings-field-hint nc-note" role="status">{t("notify.gets.off")}</p>}
  </fieldset>;
}

export function MailZone({ draft, onDraft }: { draft: MailDraft; onDraft: (draft: MailDraft) => void }) {
  const { t } = useTranslation(), zone = here();
  return <div className="nc-scope">
    <span className="settings-field-hint">{t("notify.mail.zone", { zone: draft.zone })}</span>
    {zone !== draft.zone && <button type="button" className="nc-link" onClick={() => onDraft({ ...draft, zone })}>{t("notify.mail.zoneHere", { zone })}</button>}
  </div>;
}
