import { useId, type ReactNode, type RefObject } from "react";
import { Trans, useTranslation } from "react-i18next";
import { guideUrl } from "@/components/GuideLink";
import type { ChannelTarget, ChannelView } from "@/lib/data-source/api";
import { Step, type Place } from "./ConnectParts";

export type WebhookDraft = { address: string; header: boolean; name: string; value: string };
export const webhookDraft = (channel?: ChannelView): WebhookDraft =>
  ({ address: "", header: !!channel?.webhook?.header, name: channel?.webhook?.header ?? "Authorization", value: "" });

const hostOf = (address: string) => { try { return new URL(address.trim()).host; } catch { return null; } };
/** A saved value stays with its server. For another one it has to be typed again. */
const keepsValue = (draft: WebhookDraft, channel?: ChannelView) =>
  !!channel?.webhook?.header && (!draft.address.trim() || hostOf(draft.address) === channel.webhook.host);

export function webhookPlace(draft: WebhookDraft, first: WebhookDraft, channel?: ChannelView): Place {
  const address = draft.address.trim() || undefined, name = draft.name.trim(), value = draft.value.trim() || undefined, saved = channel?.webhook;
  const target: ChannelTarget = { address, header: !draft.header ? saved?.header ? null : undefined
    : saved?.header === name && !value ? undefined : { name, value } };
  return { target, ready: (address ? !!hostOf(address) : !!saved) && (!draft.header || (!!name && (!!value || keepsValue(draft, channel)))),
    dirty: !!address || !!value || draft.header !== first.header || (draft.header && name !== first.name) };
}

export function WebhookSteps({ channel, draft, onDraft, field, tested, test, result }: {
  channel?: ChannelView; draft: WebhookDraft; onDraft: (draft: WebhookDraft) => void; field: RefObject<HTMLInputElement | null>;
  tested: boolean; test: ReactNode; result: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const id = useId(), saved = channel?.webhook;
  const set = (change: Partial<WebhookDraft>) => onDraft({ ...draft, ...change });
  return <>
    {!channel && <Step no={1} done={tested} title={t("notify.webhook.make")}>
      <p><Trans t={t} i18nKey="notify.webhook.makeHint" components={{ b: <b /> }} /></p>
    </Step>}
    <Step no={channel ? undefined : 2} done={tested} title={t(channel ? "notify.webhook.url" : "notify.webhook.paste")}>
      <div className="nc-line">
        <input ref={field} className="settings-input" type="password" autoComplete="off" spellCheck={false} data-testid="webhook-address"
          aria-label={t("notify.webhook.url")} aria-describedby={id} value={draft.address}
          placeholder={saved ? t("notify.webhook.kept") : "https://n8n.example.com/webhook/…"} onChange={e => set({ address: e.target.value })} />
        {test}
      </div>
      {saved && !draft.address && <p className="settings-field-hint">{t("notify.webhook.now", { host: saved.host })}</p>}
      {/\/webhook-test\//.test(draft.address) && <p role="status" className="settings-field-hint nc-note">{t("notify.webhook.testUrl")}</p>}
      {result}
      {draft.header && <div className="nc-fields">
        <label className="settings-input-row">
          <span className="settings-input-label">{t("notify.webhook.header")}</span>
          <input className="settings-input" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={64} data-testid="webhook-header"
            value={draft.name} onChange={e => set({ name: e.target.value })} />
        </label>
        <label className="settings-input-row">
          <span className="settings-input-label">{t("notify.webhook.value")}</span>
          <input className="settings-input" type="password" autoComplete="off" spellCheck={false} data-testid="webhook-value" value={draft.value}
            placeholder={keepsValue(draft, channel) ? t("notify.webhook.valueKept") : ""} onChange={e => set({ value: e.target.value })} />
        </label>
      </div>}
      <p className="settings-field-hint" id={id}>{t(draft.header ? "notify.webhook.hiddenBoth" : "notify.addressHint")}</p>
      <div className="nc-links">
        <button type="button" className="nc-link" aria-expanded={draft.header} onClick={() => set({ header: !draft.header, value: "" })}>
          {t(draft.header ? "notify.webhook.noHeader" : "notify.webhook.addHeader")}</button>
        <a className="nc-link" href={guideUrl(i18n.resolvedLanguage, "notifications/") + t("notify.webhook.jsonPart")} target="_blank" rel="noopener noreferrer">
          {t("notify.webhook.json")} ↗</a>
      </div>
    </Step>
  </>;
}
