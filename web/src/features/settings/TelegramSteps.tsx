import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Qr } from "@/components/Qr";
import { channelError, messengerNames } from "@/lib/channel-error";
import { findTelegramChat, readTelegramBot, type BotSource, type ChannelView, type TelegramChat } from "@/lib/data-source/api";
import { useIsDesktop } from "@/lib/use-is-desktop";
import { Choice, codeOf, Step } from "./ConnectParts";

const WAIT_MS = 10 * 60_000;
type Bot = { token: string; username: string };
const app = messengerNames.telegram;
// Enter in a field asks about that field. It does not save the whole form.
const onEnter = (act: () => void) => (e: KeyboardEvent) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); act(); } };

export function TelegramSteps({ channel, typed, onTyped, bot, onBot, chat, onChat, field, test, result }: {
  channel?: ChannelView; typed: string; onTyped: (value: string) => void; bot: Bot | null; onBot: (bot: Bot) => void;
  chat: TelegramChat | null; onChat: (chat: TelegramChat) => void; field: RefObject<HTMLInputElement | null>; test: ReactNode; result: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The name of the bot is needed to open it. A saved token is asked for it only when the chat changes.
  const [saved, setSaved] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const place = useRef<HTMLLIElement>(null);
  const token = typed.trim(), checked = !!bot && bot.token === token;
  const username = checked ? bot.username : !token ? saved : null;
  const from: BotSource | null = checked ? { token } : channel && !token ? { id: channel.id } : null;
  const open = (finding || !chat) && !!username && !!from;

  async function ask(source: BotSource) {
    if (checking) return null;
    setChecking(true); setError(null);
    try { return (await readTelegramBot(source)).username; }
    catch (e) { setError(channelError(codeOf(e))); field.current?.focus(); return null; }
    finally { setChecking(false); }
  }
  async function check() {
    if (!token) return;
    const username = await ask({ token });
    if (username) onBot({ token, username });
  }
  async function change() {
    if (!username && from) {
      const name = await ask(from);
      if (!name) return;
      setSaved(name);
    }
    setFinding(true);
  }
  useEffect(() => { if (open) place.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  function found(chat: TelegramChat) {
    setFinding(false);
    onChat(chat);
    // The person was in Telegram, or in a field that is gone now.
    requestAnimationFrame(() => { if (document.activeElement === document.body) place.current?.querySelector<HTMLElement>("[data-testid=channel-test]")?.focus(); });
  }

  return <>
    {!channel && <Step no={1} done={checked} title={t("notify.telegram.make")}>
      <p><Trans t={t} i18nKey="notify.telegram.makeHint" components={{ b: <b /> }} /></p>
      <a className="settings-btn" href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer">{t("notify.telegram.father")} ↗</a>
    </Step>}
    <Step no={channel ? undefined : 2} done={checked} title={t(channel ? "notify.telegram.token" : "notify.telegram.paste")}>
      <div className="nc-line">
        <input ref={field} className="settings-input" type="password" autoComplete="off" spellCheck={false} data-testid="telegram-token"
          aria-label={t("notify.telegram.token")} aria-describedby={id} value={typed} readOnly={checking}
          placeholder={channel ? t("notify.telegram.tokenKept") : "123456789:ABC…"} onKeyDown={onEnter(() => void check())}
          onChange={e => { setError(null); onTyped(e.target.value); }} />
        <button type="button" className="settings-btn" data-testid="telegram-check" disabled={checking || !token} onClick={() => void check()}>
          {t(checking ? "notify.telegram.checking" : "notify.telegram.check")}</button>
      </div>
      {error ? <p role="alert" className="settings-err">{t(error, { app })}</p>
        : checked && <p role="status" className="settings-ok">{t("notify.telegram.checked", { bot: bot.username })}</p>}
      <p className="settings-field-hint" id={id}>{t("notify.addressHint")}</p>
    </Step>
    <Step ref={place} no={channel ? undefined : 3} done={!!chat && !open} title={t(channel ? "notify.telegram.placeNow" : "notify.telegram.place")}>
      {open ? <FindChat key={username} username={username} from={from} onFound={found} onCancel={chat ? () => setFinding(false) : undefined} />
        : chat ? <>
          <div className="nc-chat" data-testid="telegram-chat">
            <div><b>{chat.title}</b><small>{t("notify.telegram." + chat.type)}</small></div>
            <button type="button" className="settings-btn" disabled={checking || !from} onClick={() => void change()}>{t("notify.telegram.change")}</button>
            {test}
          </div>
          {result}
        </> : <p>{t("notify.telegram.tokenFirst")}</p>}
    </Step>
  </>;
}

type Finding = { from: BotSource; onFound: (chat: TelegramChat) => void };

function FindChat({ username, onCancel, ...finding }: Finding & { username: string; onCancel?: () => void }) {
  const { t } = useTranslation();
  const [way, setWay] = useState<"private" | "group">("private");
  const [byId, setById] = useState(false);
  return <>
    {byId ? <ById {...finding} /> : <>
      <Choice label={t("notify.telegram.place")} value={way} onPick={setWay}
        options={[["private", t("notify.telegram.private")], ["group", t("notify.telegram.group")]]} />
      {/* Another way gets another link, so a Start from before does not count for it. */}
      <ByLink key={way} way={way} username={username} {...finding} />
    </>}
    <div className="nc-links">
      <button type="button" className="nc-link" onClick={() => setById(!byId)}>{t(byId ? "notify.telegram.byLink" : "notify.telegram.byId")}</button>
      {onCancel && <button type="button" className="nc-link" onClick={onCancel}>{t("action.cancel")}</button>}
    </div>
  </>;
}

// Whoever opens the link and presses Start sends its code to the bot. That is the chat.
function ByLink({ way, username, from, onFound }: Finding & { way: "private" | "group"; username: string }) {
  const { t } = useTranslation();
  const wide = useIsDesktop();
  const [code] = useState(() => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))).replace(/\+/g, "-").replace(/\//g, "_"));
  const [over, setOver] = useState(false);
  const { data, error } = useQuery({
    queryKey: ["telegram-chat", code], queryFn: () => findTelegramChat({ ...from, code }),
    refetchInterval: query => over || query.state.data?.chat ? false : 2_000, retry: false, gcTime: 0,
  });
  useEffect(() => {
    if (over) return;
    const timer = setTimeout(() => setOver(true), WAIT_MS);
    return () => clearTimeout(timer);
  }, [over]);
  const done = useRef(onFound);
  done.current = onFound;
  useEffect(() => { if (data?.chat) done.current(data.chat); }, [data]);

  const link = `https://t.me/${username}?${way === "group" ? "startgroup" : "start"}=${code}`;
  return <div className="nc-open">
    {wide && <Qr text={link} label={t("notify.telegram.qr")} />}
    <div>
      <p><Trans t={t} i18nKey={`notify.telegram.${way}${wide ? "Scan" : "Hint"}`} components={{ b: <b /> }} /></p>
      <a className="settings-btn" data-testid="telegram-open" href={link} target="_blank" rel="noopener noreferrer">{t("notify.telegram.open")} ↗</a>
      {over ? <>
        <p role="status">{t("notify.telegram.over")}</p>
        <button type="button" className="settings-btn" onClick={() => setOver(false)}>{t("notify.telegram.again")}</button>
      </> : error ? <p role="alert" className="settings-err">{t(channelError(codeOf(error)), { app })}</p>
        : <p role="status" className="nc-wait"><i aria-hidden="true" />{t(`notify.telegram.${way}Wait`)}</p>}
    </div>
  </div>;
}

// For a channel, where nobody can press Start, and for a bot that another program listens to.
function ById({ from, onFound }: Finding) {
  const { t } = useTranslation();
  const id = useId();
  const [value, setValue] = useState("");
  const [state, setState] = useState<"busy" | string | null>(null);
  async function check() {
    if (!value.trim() || state === "busy") return;
    setState("busy");
    try {
      const { chat } = await findTelegramChat({ ...from, chat: value });
      if (chat) return onFound(chat);
      setState(channelError("chat"));
    } catch (e) { setState(channelError(codeOf(e))); }
  }
  return <>
    <div className="nc-line">
      <input className="settings-input" value={value} autoFocus autoComplete="off" spellCheck={false} data-testid="telegram-id" readOnly={state === "busy"}
        aria-label={t("notify.telegram.id")} aria-describedby={id} placeholder={t("notify.telegram.idSample")}
        onKeyDown={onEnter(() => void check())} onChange={e => { setState(null); setValue(e.target.value); }} />
      <button type="button" className="settings-btn" data-testid="telegram-id-check" disabled={!value.trim() || state === "busy"} onClick={() => void check()}>
        {t(state === "busy" ? "notify.telegram.checking" : "notify.telegram.check")}</button>
    </div>
    {state && state !== "busy" && <p role="alert" className="settings-err">{t(state, { app })}</p>}
    <p className="settings-field-hint" id={id}>{t("notify.telegram.idHint")}</p>
  </>;
}
