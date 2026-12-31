import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { endDevice, fetchDevices } from "@/lib/data-source/users";
import { useNow } from "@/lib/use-now";
import "./Users.css";
import { dateOf, NOW, sinceWhen } from "./when";

const FEW = 6;
const PHONE = /iPhone|iPad|Android/;
const signs = { pc: "M3 5h18v11H3zM8 20h8M12 16v4", phone: "M7 3h10v18H7zM11 18h2" };

/** Where this account is signed in. Each can be ended, except the one in use. */
export function Devices() {
  const { t, i18n } = useTranslation(), client = useQueryClient(), now = useNow(30_000), lang = i18n.language;
  const { data, isError } = useQuery({ queryKey: ["devices"], queryFn: fetchDevices, refetchInterval: 60_000 });
  const [busy, setBusy] = useState(""), [failed, setFailed] = useState(false), [all, setAll] = useState(false);
  async function end(id: string) {
    setBusy(id); setFailed(false);
    try { await endDevice(id); }
    catch { setFailed(true); }
    await client.invalidateQueries({ queryKey: ["devices"] });
    setBusy("");
  }
  const used = (at: string | null) => !at ? null : now - Date.parse(at) < NOW ? t("users.now") : sinceWhen(Date.parse(at), now, lang);
  return <section className="us-dev" data-testid="devices">
    <div className="us-head"><h3>{t("devices.title")}</h3>
      {data && data.length > 1 && <button type="button" className="settings-btn" disabled={!!busy} data-testid="devices-others" onClick={() => void end("others")}>{t("devices.others")}</button>}</div>
    {(failed || isError && !data) && <p role="alert" className="settings-err">{t(failed ? "devices.failed" : "devices.loadFailed")}</p>}
    <ul>{data?.slice(0, all ? undefined : FEW).map(one => <li key={one.id} data-testid="device">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={signs[PHONE.test(one.device ?? "") ? "phone" : "pc"]} /></svg>
      <div><strong>{one.device ?? t("devices.unknown")}</strong>{one.here && <small>{t("devices.here")}</small>}
        <p>{[one.here ? t("users.now") : used(one.seenAt), t("devices.since", { date: dateOf(Date.parse(one.createdAt), now, lang) })].filter(Boolean).join(" · ")}</p></div>
      {!one.here && <button type="button" className="settings-btn" disabled={!!busy} data-testid="device-end"
        aria-label={t("devices.endOne", { name: one.device ?? t("devices.unknown") })} onClick={() => void end(one.id)}>{t("auth.signOut")}</button>}
    </li>)}</ul>
    {data && !all && data.length > FEW && <button type="button" className="settings-btn us-more" onClick={() => setAll(true)}>{t("devices.more", { count: data.length - FEW })}</button>}
  </section>;
}
