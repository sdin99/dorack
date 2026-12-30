import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { GuideLink } from "@/components/GuideLink";
import { langOf, languageOptions } from "@/i18n/languages";
import { useDorack } from "@/lib/data-source/DorackData";
import {
  deleteChannel, saveChannel, testChannel,
  type ChannelInput, type ChannelView, type Gets, type MailAccount, type Notifications, type Messenger, type TelegramChat,
} from "@/lib/data-source/api";
import { channelError, messengerName } from "@/lib/channel-error";
import { ChannelGets, FIRST_GETS } from "./ChannelGets";
import { Choice, codeOf, DeleteDialog, Logo, Step, type Place } from "./ConnectParts";
import { mailDraft, mailPlace, mailRight, MailSteps, MailZone } from "./MailSteps";
import { ntfyDraft, ntfyPlace, NtfySteps } from "./NtfySteps";
import { TelegramSteps } from "./TelegramSteps";
import { webhookDraft, webhookPlace, WebhookSteps } from "./WebhookSteps";

// Errors about the place belong next to it. The others are about the rest of the form.
const ofForm = ["name", "tags", "gets", "secret", "many", "missing", "failed"].map(code => "notify.error." + code);
// Slack fills in its form for a new app from this. Whether a webhook may be added is still asked there.
const slackApp = (about: string) => "https://api.slack.com/apps?new_app=1&manifest_json="
  + encodeURIComponent(JSON.stringify({ display_information: { name: "Dorack", description: about } }));

export function ChannelForm({ kind, channel, account, reports, renew, onCancel, onDone }: {
  kind: Messenger; channel?: ChannelView; account?: MailAccount | null; reports: Notifications["reports"];
  /** Opens with the mail account ready to be changed. */
  renew?: boolean; onCancel: () => void; onDone: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const { NODES } = useDorack();
  const id = useId(), app = messengerName(t, kind);
  const [initialLang] = useState(channel?.lang ?? langOf(i18n.resolvedLanguage));
  const [initialName] = useState(channel?.name ?? (kind === "ntfy" || kind === "mail" ? t(`notify.${kind}.mine`) : ""));
  const [name, setName] = useState(initialName);
  // The webhook address, or the bot token. Telegram checks a token before anything else can be done with it.
  const [typed, setTyped] = useState("");
  const [bot, setBot] = useState<{ token: string; username: string } | null>(null);
  const [chat, setChat] = useState<TelegramChat | null>(null);
  const [firstNtfy] = useState(() => ntfyDraft(channel)), [ntfy, setNtfy] = useState(firstNtfy);
  const [firstHook] = useState(() => webhookDraft(channel)), [hook, setHook] = useState(firstHook);
  const [firstMail] = useState(() => mailDraft(channel, account, renew)), [mail, setMail] = useState(firstMail);
  const [some, setSome] = useState(!!channel?.tags);
  const [tags, setTags] = useState<string[]>(channel?.tags ?? []);
  const [firstGets] = useState<Gets[]>(channel?.gets ?? FIRST_GETS), [gets, setGets] = useState(firstGets);
  const [lang, setLang] = useState(initialLang);
  const [busy, setBusy] = useState<"test" | "save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<{ status?: number; refused?: string[] } | null>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);

  // A tag may be gone from every node and still be chosen here.
  const all = useMemo(() => [...new Set([...Object.values(NODES).flatMap(node => node.tags as string[]), ...(channel?.tags ?? [])])]
    .sort((a, b) => a.localeCompare(b)), [NODES, channel]);
  const secret = typed.trim() || undefined;
  const byAddress = () => ({ target: { address: secret }, ready: !!channel || !!secret, dirty: !!typed });
  const places: Record<Messenger, () => Place> = {
    discord: byAddress,
    slack: byAddress,
    teams: byAddress,
    // Without a saved chat, only its name would be missing here. Its key was changed.
    telegram: () => ({ target: { token: bot?.token, chat: chat ?? undefined }, dirty: !!typed || !!chat,
      ready: secret === bot?.token && ((!!channel && channel.chat !== null) || (!!bot && !!chat)) }),
    ntfy: () => ntfyPlace(ntfy, firstNtfy, channel),
    mail: () => mailPlace(mail, firstMail, channel, account),
    webhook: () => webhookPlace(hook, firstHook, channel),
  };
  const { target, ready: placed, dirty: replaced } = places[kind]();
  const ready = !!name.trim() && placed && (!some || tags.length > 0) && gets.length > 0;
  // Whoever has tested a new place has already set it up on the other side.
  const dirty = replaced || (!channel && !!tested) || name !== initialName || lang !== initialLang || gets.join() !== firstGets.join() || some !== !!channel?.tags
    || (some && [...tags].sort().join("\n") !== [...channel?.tags ?? []].sort().join("\n"));
  const input: ChannelInput = { kind, name: name.trim(), ...target, tags: some ? tags : null, lang, gets };
  const changed = <T,>(set: (value: T) => void) => (value: T) => { setError(null); set(value); };
  // A result is about the place it was for.
  const moved = <T,>(set: (value: T) => void) => (value: T) => { setTested(null); changed(set)(value); };

  async function run(what: "test" | "save" | "delete", task: () => Promise<object>) {
    if (busy) return;
    setBusy(what); setError(null);
    if (what === "test") setTested(null);
    try {
      const got = await task();
      if (what !== "test") return await onDone();
      setTested(got);
    } catch (e) {
      const key = channelError(codeOf(e), kind);
      setError(key);
      if (what === "save" && !ofForm.includes(key)) field.current?.focus();
    }
    setBusy(null);
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready) void run("save", () => saveChannel(input, channel?.id)); };
  const test = <button type="button" className="settings-btn" data-testid="channel-test" disabled={!!busy || !placed}
    onClick={() => void run("test", () => testChannel({ kind, ...target, lang, id: channel?.id, ...(kind === "mail" ? { name: name.trim() } : {}) }))}>{t(busy === "test" ? "notify.testing" : "notify.test")}</button>;
  const result = error && !ofForm.includes(error) ? <>
      <p role="alert" className="settings-err">{t(error, { app })}</p>
      {!channel && error === "notify.error.permission" && <p className="settings-field-hint">{t("notify.m365.later")}</p>}
    </>
    : tested?.refused ? <p role="alert" className="settings-err">{t("notify.mail.refused", { list: tested.refused.join(", ") })}</p>
    : tested && <p role="status" className="settings-ok">{t(kind === "webhook" || kind === "mail" || kind === "teams" ? `notify.${kind}.tested` : "notify.tested", { app, status: tested.status })}</p>;
  // Where a webhook is made, and what is said about it there.
  const own = kind === "teams" || kind === "slack" ? `notify.${kind}.` : "notify.step.";
  const makeAt = kind === "teams" ? "https://teams.microsoft.com/" : kind === "slack" ? slackApp(t("notify.slack.about")) : "https://discord.com/channels/@me";
  const sample = kind === "teams" ? t("notify.teams.sample") : kind === "slack" ? "https://hooks.slack.com/services/…" : "https://discord.com/api/webhooks/…";
  const steps = { channel, field, tested: !!tested, test, result };

  return <form onSubmit={submit} data-testid="channel-form" aria-labelledby={id} data-leave={busy ? "busy" : dirty ? "draft" : undefined}>
    <div className="settings-panel-title settings-panel-head">
      <Logo kind={kind} />
      <h2 id={id} tabIndex={-1}>{channel ? t("notify.editNamed", { name: channel.name }) : t("notify.connectTitle", { app })}</h2>
      <GuideLink page="notifications/" />
    </div>
    <ol className="nc-steps">
      {kind === "telegram" ? <TelegramSteps channel={channel} typed={typed} onTyped={moved(setTyped)} bot={bot} onBot={next => {
          moved(setBot)(next);
          // Another bot is not in the chat that was found for this one.
          if (bot && bot.username !== next.username) setChat(null);
        }}
        chat={chat ?? channel?.chat ?? null} onChat={found => {
          moved(setChat)(found);
          // A group brings a good name with it.
          if (!name.trim()) setName(found.type === "private" ? t("notify.telegram.mine") : found.title.slice(0, 60));
        }} field={field} test={test} result={result} />
      : kind === "ntfy" ? <NtfySteps {...steps} draft={ntfy} onDraft={moved(setNtfy)} />
      : kind === "mail" ? <MailSteps {...steps} account={account} draft={mail} first={firstMail} onDraft={moved(setMail)} />
      : kind === "webhook" ? <WebhookSteps {...steps} draft={hook} onDraft={moved(setHook)} /> : <>
        {!channel && <Step no={1} done={!!tested} title={t(own + "make")}>
          <p><Trans t={t} i18nKey={own + "makeHint"} components={{ b: <b /> }} /></p>
          {own !== "notify.step." && <p><Trans t={t} i18nKey={own + "moreHint"} components={{ b: <b /> }} /></p>}
          <a className="settings-btn" href={makeAt} target="_blank" rel="noopener noreferrer">{t(own + "open")} ↗</a>
          {kind === "slack" && <p className="settings-field-hint">{t("notify.slack.admin")}</p>}
        </Step>}
        <Step no={channel ? undefined : 2} done={!!tested} title={t(channel ? "notify.address" : "notify.step.paste")}>
          <div className="nc-line">
            <input ref={field} className="settings-input" type="password" autoComplete="off" spellCheck={false} data-testid="channel-address"
              aria-label={t("notify.address")} aria-describedby={id + "-url"} value={typed}
              placeholder={channel ? t("notify.kept") : sample} onChange={e => moved(setTyped)(e.target.value)} />
            {test}
          </div>
          {result}
          <p className="settings-field-hint" id={id + "-url"}>{t("notify.addressHint")}</p>
        </Step>
      </>}
      <Step no={channel ? undefined : kind === "telegram" || (kind === "mail" && mailRight(mail, account)) ? 4 : 3} title={t(kind === "mail" ? "notify.gets.choose" : "notify.step.choose")}>
        <div className="nc-fields">
          <label className="settings-input-row">
            <span className="settings-input-label">{t("notify.name")}</span>
            <input className="settings-input" value={name} maxLength={60} placeholder={t("notify.nameSample")} data-testid="channel-name"
              onChange={e => changed(setName)(e.target.value)} />
          </label>
          <div className="settings-input-row">
            <span className="settings-input-label">{t("notify.lang")}</span>
            <Dropdown ariaLabel={t("notify.lang")} testId="channel-lang" value={lang} options={languageOptions} onChange={value => changed(setLang)(langOf(value))} />
          </div>
          <ChannelGets kind={kind} value={gets} reports={reports} onPick={changed(setGets)} />
          <div className="settings-input-row nc-scope">
            <span className="settings-input-label">{t("notify.scope")}</span>
            <Choice label={t("notify.scope")} value={some} onPick={changed(setSome)} options={[[false, t("notify.all")], [true, t("notify.some")]]} />
            <span className="settings-field-hint">{t((kind === "mail" ? "notify.gets." : "notify.") + (some ? "someHint" : "allHint"))}</span>
            {some && <div className="nc-tags" role="group" aria-label={t("notify.some")}>
              {all.map(tag => <button key={tag} type="button" aria-pressed={tags.includes(tag)}
                onClick={() => changed(setTags)(tags.includes(tag) ? tags.filter(one => one !== tag) : [...tags, tag])}>#{tag}</button>)}
              {!all.length && <p className="settings-field-hint">{t("notify.noTags")}</p>}
            </div>}
          </div>
          {kind === "teams" && <p className="settings-field-hint nc-scope">{t("notify.teams.quiet")}</p>}
          {kind === "mail" && <MailZone draft={mail} onDraft={changed(setMail)} />}
        </div>
        {error && ofForm.includes(error) && <p role="alert" className="settings-err">{t(error, { app })}</p>}
        <div className="settings-subcard-actions">
          {channel && <button type="button" className="settings-btn nc-delete" disabled={!!busy} onClick={() => confirm.current?.showModal()}>{t("notify.delete")}</button>}
          <button type="button" className="settings-btn" disabled={!!busy} onClick={onCancel}>{t("action.cancel")}</button>
          <button className="settings-btn settings-btn--primary" data-testid="channel-save" disabled={!!busy || !ready}>
            {t(channel ? busy === "save" ? "action.saving" : "action.save" : busy === "save" ? "notify.connecting" : "notify.connect")}</button>
        </div>
      </Step>
    </ol>
    {channel && <DeleteDialog ref={confirm} name={channel.name} hint={kind} onDelete={() => void run("delete", () => deleteChannel(channel.id))} />}
  </form>;
}
