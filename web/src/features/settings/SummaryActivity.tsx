import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { keyActivity, type ActivityFilter } from "@/lib/data-source/summary-keys";

const filters: ActivityFilter[] = ["all", "allowed", "denied", "management"];
const management = new Set(["issued", "enabled", "revoked", "suspended"]);

export function SummaryActivity({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const label = (key: string, count?: number) => t("restricted." + key, { count });
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [history, setHistory] = useState<number[]>([]);
  const before = history.at(-1);
  const activity = useQuery({
    queryKey: ["summary-activity", id, filter, before],
    queryFn: () => keyActivity(id, filter, before),
    gcTime: 0, retry: false, refetchInterval: before ? false : 15000,
  });
  const day = new Intl.DateTimeFormat(i18n.language, {
    year: "numeric", month: "short", day: "numeric", timeZoneName: "short",
  });
  const time = new Intl.DateTimeFormat(i18n.language, {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const rows = activity.data?.items ?? [];
  const next = activity.data?.before;
  return <section className="sk-log" aria-labelledby="activity-heading">
    <div className="sk-top">
      <h3 id="activity-heading">{label("events")}</h3>
      <span>{label("retention")}</span>
    </div>
    <div className="sk-tabs" role="group" aria-label={label("events")}>
      {filters.map(f => <button key={f} aria-pressed={filter === f} data-testid={"summary-filter-" + f}
        onClick={() => { setFilter(f); setHistory([]); }}>{label(f)}</button>)}
    </div>
    {activity.isError ? <div role="alert"><p className="settings-err">{label("activityError")}</p>
      <button className="settings-btn" onClick={() => void activity.refetch()}>{label("retry")}</button></div>
      : activity.isPending ? <p role="status">{label("loading")}</p> : !rows.length ?
        <p role="status">{label("noActivity")}</p> :
        <div className="sk-activity" data-testid="summary-activity">
          {rows.map(({ at, reason, count }, index) => {
            const manage = management.has(reason);
            const rejected = !manage && reason !== "ok";
            const result = manage ? "completed" : rejected ? "denied" : "allowed";
            return <Fragment key={at + reason}>
              {(!index || day.format(rows[index - 1].at) !== day.format(at)) &&
                <p className="sk-day">{day.format(at)}</p>}
              <div className="sk-entry">
                <time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>
                <span>{label(manage ? "action_" + reason : "readAction")}</span>
                <span>{label(manage ? reason === "suspended" ? "system" : "admin" : "reason_" + reason)}
                  {count > 1 && <small> · {label("times", count)}</small>}</span>
                <strong className={rejected ? "sk-denied" : ""}>{label(result)}</strong>
              </div>
            </Fragment>;
          })}
        </div>}
    {(before || next) && <div className="sk-top">
      <button className="settings-btn" disabled={!before}
        onClick={() => setHistory(history.slice(0, -1))}>{label("newer")}</button>
      <button className="settings-btn" disabled={!next}
        onClick={() => next && setHistory([...history, next])}>{label("older")}</button>
    </div>}
    <p>{label("grouped")}</p>
  </section>;
}
