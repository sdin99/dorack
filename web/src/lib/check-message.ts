import type { TFunction } from "i18next";
import { reasonOf } from "../../../api/src/health/reasons.ts";

// "jobs: 1 failed, 2 running, 3 succeeded"
const jobs = (t: TFunction, part: string) => t("checkMessage.k8sJobs", {
  value: part.slice(6).split(", ").map(one => { const [count, state] = one.split(" "); return t("checkMessage.k8sJob." + state, { value: count }); }).join(", "),
});
const time = (value?: string) => value && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString(document.documentElement.lang) : value;

export function checkMessage(t: TFunction, message?: string): string | undefined {
  // How many are ready, and then what else is going on.
  const ready = message?.match(/^(\d+\/\d+) (instances|pods) ready/);
  if (ready) return [t(ready[2] === "pods" ? "checkMessage.podsReady" : "checkMessage.dbReady", { value: ready[1] }),
    ...message!.slice(ready[0].length).replace(/ \((cronjobs not readable)\)$/, " · $1").split(" · ").filter(Boolean)
      .map(part => part.startsWith("jobs: ") ? jobs(t, part) : checkMessage(t, part))].join(" · ");
  const reason = reasonOf(message);
  // Anything else, such as "HTTP 503", already reads as it is.
  return reason ? t("checkMessage." + reason.name, { value: time(reason.value) }) : message;
}
