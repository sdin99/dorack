import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Dropdown } from "@/components/Dropdown";
import { GuideLink } from "@/components/GuideLink";
import { useDorack } from "@/lib/data-source/DorackData";
import {
  deleteChannel, fetchNotifications, notificationsKey, saveBaseUrl, saveChannel, testChannel, WriteError,
  type ChannelInput, type ChannelView,
} from "@/lib/data-source/api";
import { channelError } from "@/lib/channel-error";
import "./Notifications.css";

const codeOf = (e: unknown) => e instanceof WriteError ? e.code : null;

export function Notifications() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { data, isError } = useQuery({ queryKey: notificationsKey, queryFn: fetchNotifications, refetchInterval: 10_000 });
  const [editing, setEditing] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const open = (id: string, button: HTMLElement) => { opener.current = button; setEditing(id); };
  const close = () => {
    setEditing(null);
    void qc.invalidateQueries({ queryKey: notificationsKey });
  };
  // The button is disabled until the form is gone.
  useEffect(() => { if (editing === null) opener.current?.focus(); }, [editing]);
  const when = (at: string) => {
    const date = new Date(at), today = date.toDateString() === new Date().toDateString();
    return date.toLocaleString(i18n.language, { hourCycle: "h23", ...(today ? {} : { dateStyle: "medium" as const }), timeStyle: "short" });
  };
  return <section className="settings-panel nc">
    <div className="settings-panel-title settings-panel-head">
      <h2>{t("notify.title")}</h2>
      <GuideLink page="notifications/" />
    </div>
    {isError && !data && <p role="alert" className="settings-err">{t("notify.loadFailed")}</p>}
    {data && <>
      <div className="nc-top">
        <p>{t(data.available ? "notify.hint" : "notify.error.secret")}</p>
        <button className="settings-btn" data-testid="channel-add" disabled={!data.available || editing !== null}
          onClick={e => open("new", e.currentTarget)}>{t("notify.add")}</button>
      </div>
      {editing === "new" && <ChannelForm onClose={close} />}
      {!data.channels.length && editing !== "new" && <p className="nc-none">{t("notify.none")}</p>}
      {!!data.channels.length && <ul className="nc-list">{data.channels.map(channel => <li key={channel.id} data-channel={channel.name}>
        <div className="settings-field">
          <div className="settings-field-text">
            <div className="settings-field-label">{channel.name}</div>
            <div className="settings-field-hint">{["Discord", channel.tags ? channel.tags.map(tag => "#" + tag).join(", ") : t("notify.all"),
              channel.lastSentAt ? t("notify.lastSent", { time: when(channel.lastSentAt) }) : t("notify.neverSent")].join(" · ")}</div>
            {channel.failing && <div className="settings-err" role="alert">{t("notify.notSent", { time: when(channel.failing.since) })} · {t(channelError(channel.failing.error))}</div>}
          </div>
          <button className="settings-btn" disabled={editing !== null} aria-label={t("notify.editNamed", { name: channel.name })}
            onClick={e => open(channel.id, e.currentTarget)}>{t("notify.edit")}</button>
        </div>
        {editing === channel.id && <ChannelForm channel={channel} onClose={close} />}
      </li>)}</ul>}
      <Address saved={data.baseUrl} />
    </>}
  </section>;
}

function ChannelForm({ channel, onClose }: { channel?: ChannelView; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { NODES } = useDorack();
  const id = useId();
  const [name, setName] = useState(channel?.name ?? "");
  const [address, setAddress] = useState("");
  const [some, setSome] = useState(!!channel?.tags);
  const [tags, setTags] = useState<string[]>(channel?.tags ?? []);
  const [lang, setLang] = useState<"ko" | "en">(channel?.lang ?? (i18n.resolvedLanguage === "ko" ? "ko" : "en"));
  const [busy, setBusy] = useState<"test" | "save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState(false);
  const confirm = useRef<HTMLDialogElement>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);

  // A tag may be gone from every node and still be chosen here.
  const all = useMemo(() => [...new Set([...Object.values(NODES).flatMap(node => node.tags as string[]), ...(channel?.tags ?? [])])]
    .sort((a, b) => a.localeCompare(b)), [NODES, channel]);
  const url = address.trim() || undefined;
  const ready = !!name.trim() && (!!channel || !!url) && (!some || tags.length > 0);
  const input: ChannelInput = { kind: "discord", name: name.trim(), address: url, tags: some ? tags : null, lang };
  const changed = <T,>(set: (value: T) => void) => (value: T) => { setError(null); setTested(false); set(value); };

  async function run(what: "test" | "save" | "delete", task: () => Promise<unknown>) {
    if (busy) return;
    setBusy(what); setError(null); setTested(false);
    try {
      await task();
      if (what === "test") setTested(true);
      else return onClose();
    } catch (e) { setError(channelError(codeOf(e))); }
    setBusy(null);
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready) void run("save", () => saveChannel(input, channel?.id)); };

  return <form className="settings-subcard" onSubmit={submit} data-testid="channel-form" aria-labelledby={id} data-leave={busy ? "busy" : "draft"}>
    <h3 id={id} className="settings-subcard-title">{t(channel ? "notify.editTitle" : "notify.addTitle")}</h3>
    <label className="settings-input-row">
      <span className="settings-input-label">{t("notify.name")}</span>
      <input ref={first} className="settings-input" value={name} maxLength={60} placeholder={t("notify.nameSample")}
        onChange={e => changed(setName)(e.target.value)} />
    </label>
    <label className="settings-input-row">
      <span className="settings-input-label">Webhook URL</span>
      <input className="settings-input" type="password" autoComplete="off" spellCheck={false} data-testid="channel-address"
        value={address} placeholder={channel ? t("notify.kept") : "https://discord.com/api/webhooks/…"} aria-describedby={id + "-url"}
        onChange={e => changed(setAddress)(e.target.value)} />
      <span className="settings-field-hint" id={id + "-url"}>{t("notify.addressHint")}</span>
    </label>
    <div className="settings-field nc-scope">
      <div className="settings-field-text">
        <div className="settings-field-label">{t("notify.scope")}</div>
        <div className="settings-field-hint">{t(some ? "notify.someHint" : "notify.allHint")}</div>
      </div>
      <div className="settings-seg" role="group" aria-label={t("notify.scope")}>
        {[false, true].map(value => <button key={String(value)} type="button" aria-pressed={some === value}
          className={"settings-seg-btn" + (some === value ? " settings-seg-btn--on" : "")}
          onClick={() => changed(setSome)(value)}>{t(value ? "notify.some" : "notify.all")}</button>)}
      </div>
      {some && <div className="nc-tags" role="group" aria-label={t("notify.some")}>
        {all.map(tag => <button key={tag} type="button" aria-pressed={tags.includes(tag)}
          onClick={() => changed(setTags)(tags.includes(tag) ? tags.filter(one => one !== tag) : [...tags, tag])}>#{tag}</button>)}
        {!all.length && <p className="settings-field-hint">{t("notify.noTags")}</p>}
      </div>}
    </div>
    <div className="settings-field">
      <div className="settings-field-label">{t("notify.lang")}</div>
      <Dropdown className="settings-select" ariaLabel={t("notify.lang")} value={lang} onChange={value => changed(setLang)(value as "ko" | "en")}
        options={[{ value: "ko", label: "한국어" }, { value: "en", label: "English" }]} />
    </div>
    {error && <p role="alert" className="settings-err">{t(error)}</p>}
    {tested && <p role="status" className="settings-ok">{t("notify.tested")}</p>}
    <div className="settings-subcard-actions">
      {channel && <button type="button" className="settings-btn nc-delete" disabled={!!busy} onClick={() => confirm.current?.showModal()}>{t("notify.delete")}</button>}
      <button type="button" className="settings-btn" data-testid="channel-test" disabled={!!busy || (!channel && !url)}
        onClick={() => void run("test", () => testChannel({ kind: "discord", address: url, lang, id: channel?.id }))}>{t(busy === "test" ? "notify.testing" : "notify.test")}</button>
      <button type="button" className="settings-btn" disabled={!!busy} onClick={onClose}>{t("action.cancel")}</button>
      <button className="settings-btn settings-btn--primary" data-testid="channel-save" disabled={!!busy || !ready}>{t(busy === "save" ? "action.saving" : "action.save")}</button>
    </div>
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
