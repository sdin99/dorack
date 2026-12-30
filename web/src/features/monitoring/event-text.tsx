// How an event reads: its name, what it was, and what may have caused it.
import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { EventDetail, MonitoringEvent } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { useJobText } from "@/features/jobs/text";
import { program } from "@/features/lab/node-detail-schema";
import { CAUSES, type Cause, type Why } from "../../../../api/src/usage/causes";
import { isJob, LABELS } from "../../../../api/src/usage/events";
import { KINDS, type Conditions, type Step } from "../../../../api/src/usage/history";
import { useWhen } from "./parts";

const NAMED = 3;
// The names of the reasons are those of the messages that go out. Some differ from the texts here.
const SAME: Record<string, string> = { cronFailed: "cronFailedAt", ready: "podsReady" };
type Facts = MonitoringEvent["facts"];

/** What the list calls it can be typed as well. Only the page knows the names, so it says which are meant. */
export const meansOf = (t: TFunction, texts: string[]) => ([["what.", KINDS], ["cause.names.", CAUSES], ["label.", LABELS]] as const)
  .flatMap(([names, keys]) => keys.filter(key => { const name = t("monitoring." + names + key).toLowerCase(); return texts.some(text => name.includes(text.toLowerCase())); }));
export const withMeans = (t: TFunction, conditions: Conditions): Conditions => {
  const means = meansOf(t, conditions.text ?? []);
  return means.length ? { ...conditions, means } : conditions;
};

export function useEventText() {
  const { t, i18n } = useTranslation(), { NODES } = useDorack(), { lasted, clock, date } = useWhen(), { trouble } = useJobText();
  const places = new Map(Object.values(NODES).map(node => [node.uid as string, node.id as string]));
  const idOf = (uid: string) => places.get(uid);
  /** As it is called now, or as it was called then. */
  const nameOf = ({ uid, facts }: Pick<MonitoringEvent, "uid" | "facts">) => NODES[places.get(uid) ?? ""]?.name as string ?? facts.name;
  function reason(value: Facts["reason"]) {
    if (!value) return "";
    const key = "checkMessage." + (SAME[value.name] ?? value.name);
    return value.name === "http" ? "HTTP " + value.value : i18n.exists(key) ? t(key, { value: value.value }) as string : "";
  }
  const few = (names: string[], most = NAMED) => names.slice(0, most).join(", ") + (names.length > most ? " +" + (names.length - most) : "");
  function what({ uid, checkKey, kind, facts }: Pick<MonitoringEvent, "uid" | "checkKey" | "kind" | "facts">) {
    const place = places.get(uid), app = checkKey && checkKey !== "infra" && ((place && program(NODES[place], checkKey)?.name) ?? facts.program);
    if (isJob(kind) && facts.program) return t(`monitoring.what.${kind}Of`, { job: facts.program });
    return kind === "failed" && app ? t("monitoring.what.failedApp", { program: app }) : t("monitoring.what." + kind);
  }
  const job = ({ kind, facts: { reason, due, grace } }: Pick<MonitoringEvent, "kind" | "facts">, say?: (at: number) => string) =>
    trouble({ state: kind === "jobFailed" ? "failed" : "missed", code: reason ? Number(reason.value) : null, dueAt: due ?? null, grace: grace ?? 0 }, say);
  function note(event: Pick<MonitoringEvent, "kind" | "facts">) {
    const { kind, facts: { boot, others = [], reason: why, name } } = event;
    if (isJob(kind)) return job(event);
    const names = [...new Set(others.map(other => [(other.name !== name || !other.program) && other.name, other.program].filter(Boolean).join(" ")))];
    return [kind === "failed" && reason(why), boot && kind !== "boot" && t("monitoring.what.boot"), names.length > 0 && t("monitoring.also", { names: few(names) })].filter(Boolean).join(" · ");
  }
  const length = ({ kind, from, to }: Pick<MonitoringEvent, "kind" | "from" | "to">) => kind === "boot" ? "" : to === null ? t("monitoring.history.going", { time: lasted(Date.now() - from) }) : lasted(to - from);
  const cause = ({ key, node }: Pick<Cause, "key" | "node">) => node ? node.name + " " + t("monitoring.what." + node.kind) : t("monitoring.cause.names." + key);
  const share = (value: number) => Math.round(value) + "%";
  const names: Record<string, string> = { cpu: "CPU", mem: t("usage.names.mem"), disk: t("usage.names.disk") };
  const named = (key: string, disk?: string) => names[key] + (key === "disk" && disk ? " " + disk : "");
  const values = (last: Step["values"] = {}, disk?: string) => (["cpu", "mem", "disk"] as const).filter(key => last[key] !== undefined).map(key => named(key, disk) + " " + share(last[key]!)).join(", ");
  function why(one: Why, { node }: Pick<Cause, "node"> = {}) {
    if (one.key === "cpu" || one.key === "mem" || one.key === "disk") return t(one.usual === undefined ? "monitoring.cause.last" : "monitoring.cause.unusual", { name: named(one.key, one.name), value: share(one.value), usual: share(one.usual ?? 0) });
    return t("monitoring.cause.why." + one.key, { value: "value" in one ? one.value : "", count: "value" in one ? one.value : 0, name: node?.name });
  }
  /** What was looked at, where nothing explains it. */
  function looked({ kind, machine }: Pick<EventDetail, "kind" | "machine">) {
    return [kind === "lost" && t("monitoring.cause.why.noWord"),
      ...(["cpu", "mem", "disk"] as const).flatMap(key => machine?.last[key] === undefined ? [] : [why({ key, value: machine.last[key]!, ...(machine.usual?.[key] !== undefined && { usual: machine.usual[key]! }), ...(key === "disk" && machine.disk && { name: machine.disk }) })]),
      t("monitoring.cause.noOther"), kind === "failed" && t("monitoring.cause.readLogs")].filter((one): one is string => !!one);
  }
  const who = (step: Step) => few([...new Set((step.who ?? []).map(({ name, program }) => [name, program].filter(Boolean).join(" ")))], 4);
  function step(one: Step, event: Pick<EventDetail, "uid" | "checkKey" | "kind" | "facts" | "machine">): string {
    switch (one.key) {
      case "last": return t("monitoring.steps.last", { values: values(one.values, event.machine?.disk) });
      case "alsoFailed": return t("monitoring.steps.failed", { names: who(one) });
      case "alsoLost": return t("monitoring.steps.lost", { names: who(one) });
      case "alsoBack": return t("monitoring.steps.recovered", { names: who(one) });
      case "booted": return t("monitoring.what.boot");
      case "back": return t("monitoring.steps.back");
      case "over": return t(event.kind === "maintenance" ? "monitoring.steps.over" : isJob(event.kind) ? "jobs.state.ok" : "monitoring.steps.fine");
      case "maintenance": return t("monitoring.steps.maintenance");
      default: return [what(event), isJob(event.kind) ? job(event, at => (new Date(at).toDateString() === new Date(one.at).toDateString() ? "" : date(at) + " ") + clock(at)) : one.key === "failed" && reason(one.reason ?? undefined)].filter(Boolean).join(": ");
    }
  }
  return { idOf, nameOf, what, note, length, cause, why, looked, step, reason, named };
}

/** The words of a search, marked where they stand. */
export function marked(text: string, words: string[]): ReactNode {
  const low = text.toLowerCase(), found = words.map(word => ({ at: low.indexOf(word.toLowerCase()), size: word.length })).filter(one => one.size > 0 && one.at >= 0).sort((a, b) => a.at - b.at)[0];
  // Some letters get longer or shorter in lower case. Then nothing is marked rather than the wrong part.
  if (!found || low.length !== text.length) return text;
  return <>{text.slice(0, found.at)}<mark>{text.slice(found.at, found.at + found.size)}</mark>{text.slice(found.at + found.size)}</>;
}
