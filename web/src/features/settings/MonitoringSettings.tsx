import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { fetchMonitoringSettings, saveKeepDays } from "@/lib/data-source/api";

// A row of an hour, with its place in the index. One server has 8,760 of them a year.
const BYTES_A_YEAR = 230 * 8760, DAY = 86_400_000, key = ["monitoring", "settings"];

export function MonitoringSettings() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const { data, isError, refetch } = useQuery({ queryKey: key, queryFn: fetchMonitoringSettings });
  const [asked, setAsked] = useState<number | null>(null);
  const save = useMutation({ mutationFn: saveKeepDays, onSuccess: saved => { client.setQueryData(key, saved); setAsked(null); } });
  const name = (days: number) => t("monitoring.settings.keep." + days);
  const size = (bytes: number) => {
    const [value, unit] = bytes >= 2 ** 30 ? [bytes / 2 ** 30, "gigabyte"] : [bytes / 2 ** 20, "megabyte"];
    return new Intl.NumberFormat(i18n.language, { style: "unit", unit, maximumFractionDigits: value < 10 ? 1 : 0 }).format(value);
  };
  const date = (at: number) => new Date(at).toLocaleDateString(i18n.language, { dateStyle: "long" });
  function choose(days: number) {
    if (!data || save.isPending) return;
    save.reset();
    // Ask only when there is something to lose.
    if (days && data.oldest !== null && data.oldest < Date.now() - (days + 1) * DAY) setAsked(days);
    else {
      setAsked(null);
      if (days !== data.keepDays) save.mutate(days);
    }
  }
  return <section className="settings-panel">
    <h2 className="settings-panel-title">{t("monitoring.title")}</h2>
    {!data ? isError ? <p role="alert" className="settings-err">{t("monitoring.settings.loadFailed")} <button className="settings-btn" onClick={() => void refetch()}>{t("usage.retry")}</button></p>
      : <p role="status">{t("agent.loading")}</p> : <div>
      <div className="settings-field">
        <div className="settings-field-text">
          <div className="settings-field-label">{t("monitoring.settings.keepTitle")}</div>
          <div className="settings-field-hint">{t("monitoring.settings.keepHint")}</div>
        </div>
        <Dropdown className="settings-select" testId="keep-days" ariaLabel={t("monitoring.settings.keepTitle")} disabled={save.isPending}
          value={String(asked ?? data.keepDays)} options={data.choices.map(days => ({ value: String(days), label: name(days) }))}
          onChange={value => choose(Number(value))} />
      </div>
      {asked !== null && <div className="settings-subcard" role="alertdialog" aria-labelledby="keep-ask" aria-describedby="keep-why" data-leave={save.isPending ? "busy" : undefined}>
        <strong id="keep-ask" className="settings-subcard-title">{t("monitoring.settings.shorter", { time: name(asked) })}</strong>
        <p id="keep-why" className="settings-field-hint">{t("monitoring.settings.shorterHint", { from: date(data.oldest!), to: date(Date.now() - asked * DAY) })}</p>
        <div className="settings-subcard-actions">
          <button className="settings-btn" disabled={save.isPending} onClick={() => setAsked(null)}>{t("action.cancel")}</button>
          <button className="nf-btn nf-btn--danger" disabled={save.isPending} onClick={() => save.mutate(asked)}>{t("monitoring.settings.shorterDo")}</button>
        </div>
      </div>}
      {save.isError && <p role="alert" className="settings-err">{t("monitoring.settings.saveFailed")}</p>}
      <div className="settings-field">
        <div className="settings-field-text">
          <div className="settings-field-label">{t("monitoring.settings.size")}</div>
          <div className="settings-field-hint">{data.oldest === null ? t("monitoring.settings.nothing") : t("monitoring.settings.oldest", { date: date(data.oldest) })}
            {data.servers > 0 && <> {t("monitoring.settings.growth", { count: data.servers, size: size(data.servers * BYTES_A_YEAR) })}</>}</div>
        </div>
        <span className="settings-field-value" data-testid="keep-size">{size(data.bytes)}</span>
      </div>
    </div>}
  </section>;
}
