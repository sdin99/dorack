import { useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Modal } from "@/features/lab/RunbookControls";
import { channelError } from "@/lib/channel-error";
import { fetchNotifications, mailReport, notificationsKey } from "@/lib/data-source/api";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { codeOf } from "@/features/settings/ConnectParts";
import "@/styles/runbooks.css";

export interface Sent { name: string; refused?: string[] }

/** Sends a report to one of the mail connections there are. An address cannot be typed in here. */
export function MailDialog({ report, onSettings, onClose, onSent }: { report: string; onSettings: () => void; onClose: () => void; onSent: (sent: Sent) => void }) {
  const { t } = useTranslation(), say = (key: string, more?: Record<string, string>) => t("monitoring.report.mail." + key, more);
  const list = useQuery({ queryKey: notificationsKey, queryFn: fetchNotifications, retry: 1 }), mails = list.data?.channels.filter(channel => channel.kind === "mail") ?? [];
  const [picked, setPicked] = useState<string | null>(null), chosen = mails.find(one => one.id === picked) ?? mails[0];
  const send = useMutation({ mutationFn: () => mailReport(report, chosen.id), onSuccess: ({ refused }) => onSent({ name: chosen.name, refused }) });
  const code = send.isError ? codeOf(send.error) : null, cancel = () => { if (!send.isPending) onClose(); };
  return createPortal(<div className="rw">
    <DismissOnBack dismiss={cancel} />
    <Modal title={say("open")} onCancel={cancel}>
      {!list.data ? <p role={list.isError ? "alert" : "status"}>{t(list.isError ? "notify.loadFailed" : "monitoring.loading")}</p>
        : !mails.length ? <p data-testid="mail-none">{say("none")}</p>
        : <><fieldset className="rep-mails" disabled={send.isPending}><legend>{say("choose")}</legend>
          {mails.map(({ id, name, mail, tags }) => <label key={id}><input type="radio" name="report-mail" checked={id === chosen.id} onChange={() => { send.reset(); setPicked(id); }} />
            <span><b>{name}</b><small>{[mail?.to.join(", "), tags && say("tagged", { tags: tags.map(tag => "#" + tag).join(", ") })].filter(Boolean).join(" · ")}</small></span></label>)}</fieldset>
          <p className="rep-mails-hint">{say("hint")}</p></>}
      {send.isError && <p className="rw-error" role="alert">{code === "nothing" ? say("nothing") : t(channelError(code, "mail"), { app: t("notify.mail.name") })}</p>}
      <footer><button type="button" className="rw-btn" disabled={send.isPending} onClick={cancel}>{t("runbook.ui.cancel")}</button>
        {list.data && (mails.length ? <button type="button" className="rw-btn rw-primary" data-testid="report-send" disabled={send.isPending} onClick={() => send.mutate()}>{say(send.isPending ? "sending" : "send")}</button>
          : <button type="button" className="rw-btn rw-primary" onClick={onSettings}>{t("notify.settings")}</button>)}</footer>
    </Modal>
  </div>, document.body);
}
