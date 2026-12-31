// How a job reads: when it runs, how it stands, and what went wrong.
import { useTranslation } from "react-i18next";
import type { Job, JobRun, Schedule } from "@/lib/data-source/api";
import { useWhen } from "@/features/monitoring/parts";
import { myZone } from "./data";

const DAY = 86_400_000, FAR = 300;
export const toneOf = (state: Job["state"] | JobRun["state"]) => ({ ok: "ok", failed: "err", missed: "warn", paused: "maintenance", maintenance: "maintenance" } as Record<string, string>)[state] ?? "waiting";

export function useJobText() {
  const { t, i18n } = useTranslation(), lang = i18n.language, { lasted, clock } = useWhen();
  /** "today 02:06". What is far away has its year. */
  function when(at: number) {
    const midnight = (one: number) => new Date(one).setHours(0, 0, 0, 0), days = Math.round((midnight(at) - midnight(Date.now())) / DAY);
    return (Math.abs(days) < 2 ? new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(days, "day")
      : new Date(at).toLocaleDateString(lang, { month: "long", day: "numeric", ...(Math.abs(days) > FAR && { year: "numeric" }) })) + " " + clock(at);
  }
  /** When it is due. The clock here may not be the one of the server. */
  const next = (times: number[], zone: string | null) => { const text = times.map(when).join(", "); return zone && zone !== myZone() ? t("jobs.here", { times: text }) : text; };
  const length = (ms: number) => ms < 60_000 ? new Intl.NumberFormat(lang, { style: "unit", unit: "second", unitDisplay: "long" }).format(Math.max(1, Math.round(ms / 1000))) : lasted(ms);
  // The fourth of January 2026 is a Sunday.
  const weekday = (day: number) => new Date(Date.UTC(2026, 0, 4 + day)).toLocaleDateString(lang, { weekday: "long", timeZone: "UTC" });
  function schedule(one: Schedule): string {
    switch (one.every) {
      case "day": return t("jobs.every.day", { at: one.at });
      case "week": return t("jobs.every.week", { day: weekday(one.on), at: one.at });
      case "month": return one.on === "last" ? t("jobs.every.last", { at: one.at }) : t("jobs.every.month", { day: one.on, at: one.at });
      case "span": return t("jobs.every.span", { time: lasted(one.minutes * 60_000) });
      case "cron": return one.line;
    }
  }
  const grace = (minutes: number) => t("jobs.within", { time: lasted(minutes * 60_000) });
  const state = (one: Job["state"] | JobRun["state"]) => t("jobs.state." + one);
  const code = (value: number | null) => value === null ? t("jobs.asked") : t("jobs.code", { code: value });
  /** In a list, next to its state. */
  function brief({ state, at, code, took, dueAt }: Job) {
    if (state === "missed") return dueAt === null ? "" : t("jobs.brief.missed", { when: when(dueAt) });
    if (at === null) return "";
    if (state === "failed") return code === null ? t("jobs.brief.asked", { when: when(at) }) : t("jobs.brief.failed", { when: when(at), code });
    if (state === "ok") return took === null ? when(at) : t("jobs.brief.took", { when: when(at), time: length(took) });
    return state === "running" || state === "paused" ? t("monitoring.from", { time: when(at) }) : when(dueAt ?? at);
  }
  /** What people have to know about one that went wrong. What is kept must not say "today". */
  const trouble = ({ state, code: value, dueAt, grace: minutes }: Pick<Job, "state" | "code" | "dueAt" | "grace">, say = when) =>
    state === "failed" ? code(value) : dueAt === null ? "" : t("jobs.silent", { due: say(dueAt), time: lasted(minutes * 60_000) });
  return { when, next, length, weekday, schedule, grace, state, code, brief, trouble };
}
