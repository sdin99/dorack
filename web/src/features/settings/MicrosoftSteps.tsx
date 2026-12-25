import { useId, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { guideUrl } from "@/components/GuideLink";
import { copyText } from "@/lib/copy-text";
import type { MailAccount, MicrosoftApp } from "@/lib/data-source/api";
import { Step } from "./ConnectParts";

export type AppDraft = MicrosoftApp & { clientSecret: string };
export const noApp: AppDraft = { tenant: "", client: "", clientSecret: "", expires: "" };
export const appOf = (account?: MailAccount | null) => account && "tenant" in account ? account : null;

/** What the fields say. A saved secret stays with the app it was typed for. */
export function readApp(draft: AppDraft, account?: MailAccount | null) {
  const saved = appOf(account), tenant = draft.tenant.trim().toLowerCase(), client = draft.client.trim().toLowerCase(), clientSecret = draft.clientSecret.trim();
  const keeps = !!saved && saved.tenant === tenant && saved.client === client;
  return { app: { tenant, client, clientSecret: clientSecret || undefined, expires: draft.expires }, keeps, complete: !!tenant && !!client && !!draft.expires && (!!clientSecret || keeps) };
}
/** Whether somebody has to allow the app to send: it is new here, or it gets another mailbox. */
export function rightNeeded(address: string, draft: AppDraft, account?: MailAccount | null): "app" | "address" | null {
  return !readApp(draft, account).keeps ? "app" : account?.address.toLowerCase() !== address.toLowerCase() ? "address" : null;
}

export function MicrosoftFields({ draft, account, onDraft }: { draft: AppDraft; account?: MailAccount | null; onDraft: (change: Partial<AppDraft>) => void }) {
  const { t } = useTranslation(), id = useId(), { keeps } = readApp(draft, account);
  const text = (key: "tenant" | "client") => <label className="settings-input-row">
    <span className="settings-input-label">{t("notify.m365." + key)}</span>
    <input className="settings-input" autoCapitalize="none" autoComplete="off" spellCheck={false} data-testid={"m365-" + key} aria-describedby={id}
      value={draft[key]} placeholder="00000000-0000-0000-0000-000000000000" onChange={e => onDraft({ [key]: e.target.value })} />
  </label>;
  return <>
    {text("tenant")}
    {text("client")}
    <label className="settings-input-row">
      <span className="settings-input-label">{t("notify.m365.secret")}</span>
      <input className="settings-input" type="password" autoComplete="off" spellCheck={false} data-testid="m365-secret" aria-describedby={id} value={draft.clientSecret}
        placeholder={keeps ? t("notify.m365.secretKept") : ""} onChange={e => onDraft({ clientSecret: e.target.value,
          // A new secret has a new last day.
          ...(!draft.clientSecret && draft.expires === appOf(account)?.expires ? { expires: "" } : {}) })} />
    </label>
    <label className="settings-input-row">
      <span className="settings-input-label">{t("notify.m365.expires")}</span>
      <input className="settings-input" type="date" min="2020-01-01" max="2099-12-31" data-testid="m365-expires" aria-describedby={id + "-end"}
        value={draft.expires} onChange={e => onDraft({ expires: e.target.value })} />
    </label>
    <p className="settings-field-hint nc-scope" id={id}>{t("notify.m365.hint")} {t("notify.addressHint")}</p>
    <p className="settings-field-hint nc-scope" id={id + "-end"}>{t("notify.m365.expiresHint")}</p>
  </>;
}

export function MicrosoftLinks() {
  const { t, i18n } = useTranslation();
  return <>
    <a className="nc-link" href="https://entra.microsoft.com/" target="_blank" rel="noopener noreferrer">{t("notify.m365.open")} ↗</a>
    <a className="nc-link" href={guideUrl(i18n.resolvedLanguage, "notifications/#microsoft-365")} target="_blank" rel="noopener noreferrer">{t("notify.m365.guide")} ↗</a>
  </>;
}

const isGuid = (text: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(text);
/** Commands for Exchange Online PowerShell. They let the app send from this mailbox and from no other. */
export function commandsFor({ address, client, object, only }: { address: string; client: string; object: string; only: "app" | "address" }) {
  const quote = (text: string) => `'${text.replace(/'/g, "''")}'`, name = quote("Dorack " + client.slice(0, 8));
  // Double quotes hold the filter, and there $ and ` have a meaning.
  const filter = `"EmailAddresses -eq ${quote(address).replace(/[`$]/g, "`$&")}"`;
  const test = `Test-ServicePrincipalAuthorization -Identity ${quote(client)} -Resource ${quote(address)}`;
  return only === "address" ? ["Connect-ExchangeOnline", `Set-ManagementScope -Identity ${name} -RecipientRestrictionFilter ${filter}`, test] : [
    "Connect-ExchangeOnline",
    `New-ServicePrincipal -AppId ${quote(client)} -ObjectId ${quote(object)} -DisplayName 'Dorack'`,
    `New-ManagementScope -Name ${name} -RecipientRestrictionFilter ${filter}`,
    `New-ManagementRoleAssignment -Name ${name} -App ${quote(object)} -Role 'Application Mail.Send' -CustomResourceScope ${name}`,
    test,
  ];
}

export function MicrosoftRight({ no, done, address, client, only }: { no?: number; done: boolean; address: string; client: string; only: "app" | "address" }): ReactNode {
  const { t } = useTranslation(), id = useId();
  // Only the commands need it. It is neither sent nor saved.
  const [typed, setTyped] = useState(""), [copied, setCopied] = useState<"copied" | "copyFailed" | null>(null);
  const object = typed.trim().toLowerCase(), ready = isGuid(client) && (only === "address" || (isGuid(object) && object !== client));
  const commands = commandsFor({ address, only, client: isGuid(client) ? client : `<${t("notify.m365.client")}>`, object: isGuid(object) ? object : `<${t("notify.m365.object")}>` });
  return <Step no={no} done={done} title={t("notify.m365.right")}>
    <p><Trans t={t} i18nKey="notify.m365.rightHint" values={{ address }} components={{ b: <b /> }} /></p>
    {only === "app" && <label className="settings-input-row nc-wide">
      <span className="settings-input-label">{t("notify.m365.object")}</span>
      <input className="settings-input" autoCapitalize="none" autoComplete="off" spellCheck={false} data-testid="m365-object" aria-describedby={id}
        value={typed} placeholder="00000000-0000-0000-0000-000000000000" onChange={e => { setCopied(null); setTyped(e.target.value); }} />
      <span className="settings-field-hint" id={id}>{t("notify.m365.objectHint")}</span>
    </label>}
    <div className="nc-code">
      <div>
        <span className="settings-input-label" id={id + "-code"}>{t("notify.m365.commands")}</span>
        <button type="button" className="settings-btn" disabled={!ready} data-testid="m365-copy" onClick={e =>
          void copyText(commands.join("\n") + "\n", e.currentTarget).then(() => setCopied("copied"), () => setCopied("copyFailed"))}>{t("notify.m365.copy")}</button>
      </div>
      <pre tabIndex={0} aria-labelledby={id + "-code"} data-testid="m365-commands">{commands.map(line => <code key={line}>{
        // A line breaks before a parameter, not inside its name.
        line.split(/ (?=-[A-Z])/).map((part, i) => { const [name, ...rest] = part.split(" "); return <span key={i}>{i > 0 && " "}<b>{name}</b>{rest.length > 0 && " " + rest.join(" ")}</span>; })
      }{"\n"}</code>)}</pre>
    </div>
    {copied && <p role="status" className={copied === "copied" ? "settings-ok" : "settings-err"}>{t("notify.m365." + copied)}</p>}
    <p className="settings-field-hint"><Trans t={t} i18nKey="notify.m365.module" components={{ code: <code /> }} /></p>
    <p className="settings-field-hint">{t("notify.m365.check")}</p>
    <p className="settings-field-hint nc-note">{t("notify.m365.tooMuch")}</p>
  </Step>;
}
