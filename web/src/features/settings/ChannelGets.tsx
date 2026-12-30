import { useTranslation } from "react-i18next";
import type { Gets, Messenger, Notifications } from "@/lib/data-source/api";

const GETS: Gets[] = ["alerts", "jobs", "disk", "week", "month"];
/** What a new connection starts with. One that is there already keeps what it has. */
export const FIRST_GETS: Gets[] = ["alerts", "jobs", "disk"];
const isReport = (one: Gets) => one === "week" || one === "month";

/** What a connection sends. Only a mail has the room for a report. */
export function ChannelGets({ kind, value, reports, onPick }: { kind: Messenger; value: Gets[]; reports: Notifications["reports"]; onPick: (value: Gets[]) => void }) {
  const { t, i18n } = useTranslation(), time = new Date(2026, 0, 5, reports.hour).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return <fieldset className="nc-gets nc-scope">
    <legend className="settings-input-label">{t("notify.gets.title")}</legend>
    <div>{GETS.filter(one => kind === "mail" || !isReport(one)).map(one => <label key={one}><input type="checkbox" data-testid={"gets-" + one} checked={value.includes(one)} onChange={() => onPick(GETS.filter(other => value.includes(other) !== (other === one)))} />
      <span><b>{t("notify.gets." + one)}</b><small>{t(`notify.gets.${one}Hint`, { time })}</small></span></label>)}</div>
    {!reports.on && value.some(isReport) && <p className="settings-field-hint nc-note" role="status">{t("notify.gets.off")}</p>}
  </fieldset>;
}
