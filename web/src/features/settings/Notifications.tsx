import { useContext, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Trans, useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { siDiscord } from "simple-icons";
import { GuideLink } from "@/components/GuideLink";
import { useDorack } from "@/lib/data-source/DorackData";
import {
  deleteChannel, fetchNotifications, notificationsKey, saveBaseUrl, saveChannel, testChannel, WriteError,
  type ChannelInput, type ChannelView,
} from "@/lib/data-source/api";
import { channelError } from "@/lib/channel-error";
import { GuardSettings } from "./SettingsGuard";
import "./Notifications.css";

const codeOf = (e: unknown) => e instanceof WriteError ? e.code : null;

// Only what Dorack can really send to. The marks belong to their owners and are shown unchanged.
const messengers = [{ kind: "discord", name: "Discord", icon: siDiscord }] as const;
const Logo = () => <span className="nc-logo" aria-hidden="true">
  <svg viewBox="0 0 24 24" fill={"#" + siDiscord.hex}><path d={siDiscord.path} /></svg>
</span>;

type View = { page: "list" } | { page: "pick" } | { page: "connect"; channel?: ChannelView };

export function Notifications({ backSlot }: { backSlot: HTMLElement | null }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const root = useRef<HTMLElement>(null);
  const guard = useContext(GuardSettings);
  const { data, isError } = useQuery({ queryKey: notificationsKey, queryFn: fetchNotifications, refetchInterval: 10_000 });
  const [view, setView] = useState<View>({ page: "list" });
  const from = useRef<View>(null);
  const go = (next: View) => { from.current = view; setView(next); };
  useEffect(() => {
    const last = from.current, panel = root.current;
    if (!last || !panel) return;
    panel.closest(".settings-content")?.scrollTo(0, 0);
    const edited = view.page === "list" && last.page === "connect" && last.channel;
    const target = edited && document.getElementById("edit-" + edited.id)
      || panel.querySelector<HTMLElement>(view.page === "list" ? "[data-testid=channel-add], .nc-tile" : "h2");
    target?.focus({ preventScroll: true });
  }, [view]);

  const back = () => guard(() => go({ page: "list" }));
  // The list is read again first, so a new channel is there when the page opens.
  const done = async () => {
    await qc.invalidateQueries({ queryKey: notificationsKey });
    go({ page: "list" });
  };
  const when = (at: string) => {
    const date = new Date(at), today = date.toDateString() === new Date().toDateString();
    return date.toLocaleString(i18n.language, { hourCycle: "h23", ...(today ? {} : { dateStyle: "medium" as const }), timeStyle: "short" });
  };
  const picking = !!data && (view.page === "pick" || !data.channels.length);

  return <section ref={root} className="settings-panel nc">
    {view.page !== "list" && <>
      {backSlot && createPortal(<button onClick={back}>← {t("notify.title")}</button>, backSlot)}
      <button className="nc-back" onClick={back}>← {t("notify.title")}</button>
    </>}
    {view.page === "connect" ? <ChannelForm channel={view.channel} onCancel={back} onDone={done} /> : <>
      <div className="settings-panel-title settings-panel-head">
        <h2 tabIndex={-1}>{t(view.page === "pick" ? "notify.add" : "notify.title")}</h2>
        <GuideLink page="notifications/" />
      </div>
      {isError && !data && <p role="alert" className="settings-err">{t("notify.loadFailed")}</p>}
      {data && !data.available && <p role="alert" className="settings-err nc-off">{t("notify.error.secret")}</p>}
      {picking && <>
        <h3 className="nc-ask">{t("notify.pick")}</h3>
        <ul className="nc-tiles">{messengers.map(({ kind, name }) => <li key={kind}>
          <button className="nc-tile" data-testid={"messenger-" + kind} disabled={!data.available} onClick={() => go({ page: "connect" })}>
            <Logo /><span><b>{name}</b><small>{t("notify.kind." + kind)}</small></span>
          </button>
        </li>)}</ul>
      </>}
      {data && !picking && <>
        <div className="nc-top">
          <h3>{t("notify.connected")} <span>{data.channels.length}</span></h3>
          <button className="settings-btn" data-testid="channel-add" disabled={!data.available} onClick={() => go({ page: "pick" })}>{t("notify.add")}</button>
        </div>
        <ul className="nc-list">{data.channels.map(channel => <li key={channel.id} data-channel={channel.name}>
          <Logo />
          <div>
            <div className="settings-field-label">{channel.name}</div>
            <div className="settings-field-hint">{["Discord", channel.tags ? channel.tags.map(tag => "#" + tag).join(", ") : t("notify.all"),
              channel.lastSentAt ? t("notify.lastSent", { time: when(channel.lastSentAt) }) : t("notify.neverSent")].join(" · ")}</div>
            {channel.failing && <div className="settings-err" role="alert">{t("notify.notSent", { time: when(channel.failing.since) })} · {t(channelError(channel.failing.error))}</div>}
          </div>
          <button id={"edit-" + channel.id} className="settings-btn" aria-label={t("notify.editNamed", { name: channel.name })}
            onClick={() => go({ page: "connect", channel })}>{t("notify.edit")}</button>
        </li>)}</ul>
        <Address saved={data.baseUrl} />
      </>}
    </>}
  </section>;
}

function Step({ no, done, title, children }: { no?: number; done?: boolean; title: string; children: ReactNode }) {
  return <li>
    {no && <span className={"nc-no" + (done ? " nc-no--done" : "")} aria-hidden="true">{done ? "✓" : no}</span>}
    <div><h3>{title}</h3>{children}</div>
  </li>;
}

// Errors about the address belong next to it. The others are about the rest of the form.
const ofForm = ["name", "tags", "secret", "many", "missing", "failed"].map(code => "notify.error." + code);

function ChannelForm({ channel, onCancel, onDone }: { channel?: ChannelView; onCancel: () => void; onDone: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const { NODES } = useDorack();
  const id = useId();
  const [initialLang] = useState<"ko" | "en">(channel?.lang ?? (i18n.resolvedLanguage === "ko" ? "ko" : "en"));
  const [name, setName] = useState(channel?.name ?? "");
  const [address, setAddress] = useState("");
  const [some, setSome] = useState(!!channel?.tags);
  const [tags, setTags] = useState<string[]>(channel?.tags ?? []);
  const [lang, setLang] = useState(initialLang);
  const [busy, setBusy] = useState<"test" | "save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState(false);
  const confirm = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);

  // A tag may be gone from every node and still be chosen here.
  const all = useMemo(() => [...new Set([...Object.values(NODES).flatMap(node => node.tags as string[]), ...(channel?.tags ?? [])])]
    .sort((a, b) => a.localeCompare(b)), [NODES, channel]);
  const url = address.trim() || undefined;
  const ready = !!name.trim() && (!!channel || !!url) && (!some || tags.length > 0);
  const dirty = !!address || name !== (channel?.name ?? "") || lang !== initialLang || some !== !!channel?.tags
    || (some && [...tags].sort().join("\n") !== [...channel?.tags ?? []].sort().join("\n"));
  const input: ChannelInput = { kind: "discord", name: name.trim(), address: url, tags: some ? tags : null, lang };
  const changed = <T,>(set: (value: T) => void) => (value: T) => { setError(null); set(value); };

  async function run(what: "test" | "save" | "delete", task: () => Promise<unknown>) {
    if (busy) return;
    setBusy(what); setError(null);
    if (what === "test") setTested(false);
    try {
      await task();
      if (what !== "test") return await onDone();
      setTested(true);
    } catch (e) {
      const key = channelError(codeOf(e));
      setError(key);
      if (what === "save" && !ofForm.includes(key)) field.current?.focus();
    }
    setBusy(null);
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready) void run("save", () => saveChannel(input, channel?.id)); };
  const choice = <T,>(label: string, value: T, set: (value: T) => void, options: [T, string][]) =>
    <div className="settings-seg" role="group" aria-label={label}>{options.map(([option, text]) =>
      <button key={text} type="button" aria-pressed={value === option} className={"settings-seg-btn" + (value === option ? " settings-seg-btn--on" : "")}
        onClick={() => changed(set)(option)}>{text}</button>)}</div>;

  return <form onSubmit={submit} data-testid="channel-form" aria-labelledby={id} data-leave={busy ? "busy" : dirty ? "draft" : undefined}>
    <div className="settings-panel-title settings-panel-head">
      <Logo />
      <h2 id={id} tabIndex={-1}>{channel ? t("notify.editNamed", { name: channel.name }) : t("notify.connectTitle")}</h2>
      <GuideLink page="notifications/" />
    </div>
    <ol className="nc-steps">
      {!channel && <Step no={1} title={t("notify.step.make")}>
        <p><Trans t={t} i18nKey="notify.step.makeHint" components={{ b: <b /> }} /></p>
        <a className="settings-btn" href="https://discord.com/channels/@me" target="_blank" rel="noopener noreferrer">{t("notify.step.open")} ↗</a>
      </Step>}
      <Step no={channel ? undefined : 2} done={tested} title={t(channel ? "notify.address" : "notify.step.paste")}>
        <div className="nc-line">
          <input ref={field} className="settings-input" type="password" autoComplete="off" spellCheck={false} data-testid="channel-address"
            aria-label={t("notify.address")} aria-describedby={id + "-url"} value={address}
            placeholder={channel ? t("notify.kept") : "https://discord.com/api/webhooks/…"} onChange={e => { setTested(false); changed(setAddress)(e.target.value); }} />
          <button type="button" className="settings-btn" data-testid="channel-test" disabled={!!busy || (!channel && !url)}
            onClick={() => void run("test", () => testChannel({ kind: "discord", address: url, lang, id: channel?.id }))}>{t(busy === "test" ? "notify.testing" : "notify.test")}</button>
        </div>
        {error && !ofForm.includes(error) ? <p role="alert" className="settings-err">{t(error)}</p>
          : tested && <p role="status" className="settings-ok">{t("notify.tested")}</p>}
        <p className="settings-field-hint" id={id + "-url"}>{t("notify.addressHint")}</p>
      </Step>
      <Step no={channel ? undefined : 3} title={t("notify.step.choose")}>
        <div className="nc-fields">
          <label className="settings-input-row">
            <span className="settings-input-label">{t("notify.name")}</span>
            <input className="settings-input" value={name} maxLength={60} placeholder={t("notify.nameSample")}
              onChange={e => changed(setName)(e.target.value)} />
          </label>
          <div className="settings-input-row">
            <span className="settings-input-label">{t("notify.lang")}</span>
            {choice(t("notify.lang"), lang, setLang, [["ko", "한국어"], ["en", "English"]])}
          </div>
          <div className="settings-input-row nc-scope">
            <span className="settings-input-label">{t("notify.scope")}</span>
            {choice(t("notify.scope"), some, setSome, [[false, t("notify.all")], [true, t("notify.some")]])}
            <span className="settings-field-hint">{t(some ? "notify.someHint" : "notify.allHint")}</span>
            {some && <div className="nc-tags" role="group" aria-label={t("notify.some")}>
              {all.map(tag => <button key={tag} type="button" aria-pressed={tags.includes(tag)}
                onClick={() => changed(setTags)(tags.includes(tag) ? tags.filter(one => one !== tag) : [...tags, tag])}>#{tag}</button>)}
              {!all.length && <p className="settings-field-hint">{t("notify.noTags")}</p>}
            </div>}
          </div>
        </div>
        {error && ofForm.includes(error) && <p role="alert" className="settings-err">{t(error)}</p>}
        <div className="settings-subcard-actions">
          {channel && <button type="button" className="settings-btn nc-delete" disabled={!!busy} onClick={() => confirm.current?.showModal()}>{t("notify.delete")}</button>}
          <button type="button" className="settings-btn" disabled={!!busy} onClick={onCancel}>{t("action.cancel")}</button>
          <button className="settings-btn settings-btn--primary" data-testid="channel-save" disabled={!!busy || !ready}>
            {t(channel ? busy === "save" ? "action.saving" : "action.save" : busy === "save" ? "notify.connecting" : "notify.connect")}</button>
        </div>
      </Step>
    </ol>
    {channel && <dialog ref={confirm} className="sk-dialog" aria-labelledby={id + "-delete"}>
      <h2 id={id + "-delete"}>{t("notify.deleteTitle", { name: channel.name })}</h2>
      <p>{t("notify.deleteHint")}</p>
      <div className="settings-subcard-actions">
        <button type="button" className="settings-btn" onClick={() => confirm.current?.close()}>{t("action.cancel")}</button>
        <button type="button" className="settings-btn settings-btn--primary" data-testid="channel-delete"
          onClick={() => { confirm.current?.close(); void run("delete", () => deleteChannel(channel.id)); }}>{t("notify.delete")}</button>
      </div>
    </dialog>}
  </form>;
}

// The address people open Dorack at. The server cannot know it.
function Address({ saved }: { saved: string | null }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [state, setState] = useState<"busy" | "saved" | string | null>(null);
  const value = draft ?? saved ?? "", dirty = draft !== null && draft.trim() !== (saved ?? "");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!dirty || state === "busy") return;
    setState("busy");
    try {
      await saveBaseUrl(value.trim() || null);
      await qc.invalidateQueries({ queryKey: notificationsKey });
      setDraft(null);
      setState("saved");
    } catch (e) { setState(channelError(codeOf(e))); }
  }
  return <form className="nc-address" onSubmit={submit} data-leave={state === "busy" ? "busy" : dirty ? "draft" : undefined}>
    <label className="settings-input-row">
      <span className="settings-field-label">{t("notify.baseUrl")}</span>
      <span className="settings-field-hint">{t("notify.baseUrlHint")}</span>
      <span className="nc-line">
        <input className="settings-input" type="url" inputMode="url" value={value} placeholder={location.origin} data-testid="base-url"
          onChange={e => { setState(null); setDraft(e.target.value); }} />
        <button className="settings-btn" disabled={!dirty || state === "busy"}>{t("action.save")}</button>
      </span>
    </label>
    {state === "saved" ? <p role="status" className="settings-ok">{t("action.saved")}</p>
      : state && state !== "busy" && <p role="alert" className="settings-err">{t(state)}</p>}
  </form>;
}
