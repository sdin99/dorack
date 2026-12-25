import { useId, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Qr } from "@/components/Qr";
import { copyText } from "@/lib/copy-text";
import type { ChannelTarget, ChannelView } from "@/lib/data-source/api";
import { useIsDesktop } from "@/lib/use-is-desktop";
import { Step, type Place } from "./ConnectParts";

export type NtfyDraft = { server: string; topic: string; signIn: boolean; token: string };
const PUBLIC = "https://ntfy.sh";
// Whoever knows the name can read along. These letters are hard to mix up when they are typed on a phone.
const letters = "abcdefghijkmnpqrstuvwxyz23456789";
const newTopic = () => "dorack-" + [...crypto.getRandomValues(new Uint8Array(16))].map(byte => letters[byte % letters.length]).join("");

export const ntfyDraft = (channel?: ChannelView): NtfyDraft => ({
  server: channel?.ntfy?.server ?? PUBLIC, topic: channel?.ntfy?.topic ?? newTopic(), signIn: !!channel?.ntfy?.signedIn, token: "",
});

function read(draft: NtfyDraft) {
  const server = draft.server.trim().replace(/\/+$/, ""), topic = draft.topic.trim();
  return { server, topic, valid: /^https?:\/\/[^\s/?#@]+$/i.test(server) && /^[\w-]{1,64}$/.test(topic) };
}
/** A saved token stays with its server. For another one it has to be typed again. */
const keepsToken = (draft: NtfyDraft, channel?: ChannelView) => !!channel?.ntfy?.signedIn && read(draft).server === channel.ntfy.server;

export function ntfyPlace(draft: NtfyDraft, first: NtfyDraft, channel?: ChannelView): Place {
  const { server, topic, valid } = read(draft), saved = channel?.ntfy, token = draft.token.trim();
  const target: ChannelTarget = {
    server: saved?.server === server ? undefined : server, topic: saved?.topic === topic ? undefined : topic,
    token: draft.signIn ? token || undefined : saved?.signedIn ? null : undefined,
  };
  return { target, ready: valid && (!draft.signIn || !!token || keepsToken(draft, channel)),
    dirty: server !== first.server || topic !== first.topic || draft.signIn !== first.signIn || !!token };
}

export function NtfySteps({ channel, draft, onDraft, field, tested, test, result }: {
  channel?: ChannelView; draft: NtfyDraft; onDraft: (draft: NtfyDraft) => void; field: RefObject<HTMLInputElement | null>;
  tested: boolean; test: ReactNode; result: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId(), wide = useIsDesktop(), android = /Android/i.test(navigator.userAgent);
  const [copied, setCopied] = useState<"copied" | "copyFailed" | null>(null);
  const { server, topic, valid } = read(draft);
  // Only the Android app can be opened with a link.
  const app = `ntfy://${server.replace(/^https?:\/\//i, "")}/${topic}` + (/^http:/i.test(server) ? "?secure=false" : "");
  const set = (change: Partial<NtfyDraft>) => { setCopied(null); onDraft({ ...draft, ...change }); };
  return <>
    <Step no={channel ? undefined : 1} done={valid} title={t(channel ? "notify.ntfy.placeNow" : "notify.ntfy.place")}>
      <div className="nc-fields">
        <label className="settings-input-row">
          <span className="settings-input-label">{t("notify.ntfy.server")}</span>
          <input ref={field} className="settings-input" type="url" inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false} data-testid="ntfy-server"
            value={draft.server} placeholder={PUBLIC} onChange={e => set({ server: e.target.value })} />
        </label>
        <div className="settings-input-row">
          <label className="settings-input-label" htmlFor={id + "-topic"}>{t("notify.ntfy.topic")}</label>
          <div className="nc-line nc-line--tight">
            <input id={id + "-topic"} className="settings-input" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={64} data-testid="ntfy-topic"
              aria-describedby={id + "-hint"} value={draft.topic} onChange={e => set({ topic: e.target.value })} />
            <button type="button" className="settings-btn" disabled={!topic} onClick={e =>
              void copyText(topic, e.currentTarget).then(() => setCopied("copied"), () => setCopied("copyFailed"))}>{t("notify.ntfy.copy")}</button>
          </div>
        </div>
      </div>
      {copied && <p role="status" className={copied === "copied" ? "settings-ok" : "settings-err"}>{t("notify.ntfy." + copied)}</p>}
      <p className="settings-field-hint" id={id + "-hint"}>{t("notify.ntfy.topicHint")}</p>
      {draft.signIn && <label className="settings-input-row nc-wide">
        <span className="settings-input-label">{t("notify.ntfy.token")}</span>
        <input className="settings-input" type="password" autoComplete="off" spellCheck={false} data-testid="ntfy-token" value={draft.token}
          placeholder={keepsToken(draft, channel) ? t("notify.telegram.tokenKept") : "tk_…"} onChange={e => set({ token: e.target.value })} />
        <span className="settings-field-hint">{t("notify.ntfy.tokenHint")}</span>
      </label>}
      <button type="button" className="nc-link" aria-expanded={draft.signIn} onClick={() => set({ signIn: !draft.signIn, token: "" })}>
        {t(draft.signIn ? "notify.ntfy.signOut" : "notify.ntfy.signIn")}</button>
    </Step>
    <Step no={channel ? undefined : 2} done={tested} title={t("notify.ntfy.subscribe")}>
      {valid ? <div className="nc-open">
        {wide && <Qr text={app} label={t("notify.ntfy.qr")} />}
        <div>
          <p>{t("notify.ntfy." + (wide ? "scan" : android ? "tap" : "type"))}</p>
          <div className="nc-row">
            {!wide && android && <a className="settings-btn" data-testid="ntfy-app" href={app}>{t("notify.ntfy.app")} ↗</a>}
            <a className="settings-btn" data-testid="ntfy-web" href={`${server}/${topic}`} target="_blank" rel="noopener noreferrer">{t("notify.ntfy.web")} ↗</a>
            {test}
          </div>
        </div>
      </div> : <p>{t("notify.ntfy.placeFirst")}</p>}
      {result}
    </Step>
  </>;
}
