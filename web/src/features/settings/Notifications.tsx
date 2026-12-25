import { useContext, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GuideLink } from "@/components/GuideLink";
import { fetchNotifications, notificationsKey, saveBaseUrl, type ChannelView, type Messenger } from "@/lib/data-source/api";
import { channelError, messengerNames } from "@/lib/channel-error";
import { ChannelForm } from "./ChannelForm";
import { codeOf, Logo } from "./ConnectParts";
import { GuardSettings } from "./SettingsGuard";
import "./Notifications.css";

// Only what Dorack can really send to.
const messengers = Object.keys(messengerNames) as Messenger[];

type View = { page: "list" } | { page: "pick" } | { page: "connect"; kind: Messenger; channel?: ChannelView };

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
      || panel.querySelector<HTMLElement>(view.page !== "list" ? "h2" : last.page === "connect" ? `[data-testid=channel-add], [data-testid=messenger-${last.kind}]` : "[data-testid=channel-add]");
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
    {view.page === "connect" ? <ChannelForm kind={view.kind} channel={view.channel} onCancel={back} onDone={done} /> : <>
      <div className="settings-panel-title settings-panel-head">
        <h2 tabIndex={-1}>{t(view.page === "pick" ? "notify.add" : "notify.title")}</h2>
        <GuideLink page="notifications/" />
      </div>
      {isError && !data && <p role="alert" className="settings-err">{t("notify.loadFailed")}</p>}
      {data && !data.available && <p role="alert" className="settings-err nc-off">{t("notify.error.secret")}</p>}
      {picking && <>
        <h3 className="nc-ask">{t("notify.pick")}</h3>
        <ul className="nc-tiles">{messengers.map(kind => <li key={kind}>
          <button className="nc-tile" data-testid={"messenger-" + kind} disabled={!data.available} onClick={() => go({ page: "connect", kind })}>
            <Logo kind={kind} /><span><b>{messengerNames[kind]}</b><small>{t("notify.kind." + kind)}</small></span>
          </button>
        </li>)}</ul>
      </>}
      {data && !picking && <>
        <div className="nc-top">
          <h3>{t("notify.connected")} <span>{data.channels.length}</span></h3>
          <button className="settings-btn" data-testid="channel-add" disabled={!data.available} onClick={() => go({ page: "pick" })}>{t("notify.add")}</button>
        </div>
        <ul className="nc-list">{data.channels.map(channel => <li key={channel.id} data-channel={channel.name}>
          <Logo kind={channel.kind} />
          <div>
            <div className="settings-field-label">{channel.name}</div>
            <div className="settings-field-hint">{[messengerNames[channel.kind], channel.tags ? channel.tags.map(tag => "#" + tag).join(", ") : t("notify.all"),
              channel.lastSentAt ? t("notify.lastSent", { time: when(channel.lastSentAt) }) : t("notify.neverSent")].join(" · ")}</div>
            {channel.failing && <div className="settings-err" role="alert">{t("notify.notSent", { time: when(channel.failing.since) })} · {t(channelError(channel.failing.error, channel.kind), { app: messengerNames[channel.kind] })}</div>}
          </div>
          <button id={"edit-" + channel.id} className="settings-btn" aria-label={t("notify.editNamed", { name: channel.name })}
            onClick={() => go({ page: "connect", kind: channel.kind, channel })}>{t("notify.edit")}</button>
        </li>)}</ul>
        <Address saved={data.baseUrl} />
      </>}
    </>}
  </section>;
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
