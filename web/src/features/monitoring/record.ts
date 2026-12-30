// The text of a runbook about an event. A person reads and changes it before it is saved.
// Pure: node scripts/test-history.mjs
import type { TFunction } from "i18next";
import type { EventDetail } from "@/lib/data-source/api";
import type { useEventText } from "./event-text";

/** Names come from the servers. None of them may turn into markup. */
export const plain = (text: string) => text.replace(/\s+/g, " ").replace(/([\\`*_[\]<>|~#])/g, "\\$1");
export const code = (text: string) => "`" + text.replace(/`+/g, "'").replace(/\s+/g, " ") + "`";
const TOLD = 3;
/** Dorack looks for causes where a server or a service is concerned. A job says itself what went wrong. */
export const explained = (kind: EventDetail["kind"]) => !["maintenance", "jobFailed", "jobMissed"].includes(kind);

export function recordOf(t: TFunction, event: EventDetail, text: ReturnType<typeof useEventText>, { span, clock, day, zone, memoryOf }: {
  span: string; clock: (at: number) => string; day: string; zone: string; memoryOf: (bytes: number) => string;
}) {
  const say = (key: string, values = {}) => t("monitoring.record." + key, values) as string, { idOf, nameOf } = text;
  const mention = (uid: string, name: string) => { const id = idOf(uid); return id && /^[\w/-]+$/.test(id) ? `[[node:${id}]]` : plain(name); };
  const name = nameOf(event), what = text.what(event), length = text.length(event), { causes, facts, kept, own, label, steps } = event;
  const lines = [`## ${say("summary")}`, `- ${say("what")}: ${mention(event.uid, name)} ${plain(what)}`, `- ${say("when")}: ${[span, length].filter(Boolean).join(" · ")} (${zone})`];
  if (label) lines.push(`- ${t("monitoring.label.title")}: ${t("monitoring.label." + label)}`);
  lines.push("", `## ${t("monitoring.history.order")}`, ...steps.map(step => `- ${clock(step.at)} ${plain(text.step(step, event))}`));
  if (explained(event.kind)) {
    lines.push("", `## ${t("monitoring.cause.title")}`);
    if (causes?.length) for (const cause of causes) lines.push(`- **${plain(text.cause(cause))}** (${t(cause.sure ? "monitoring.cause.sure" : "monitoring.cause.likely")}): ${cause.why.map(why => plain(text.why(why, cause))).join(" · ")}`);
    else lines.push(`- ${t("monitoring.cause.nothing")}${causes ? ": " + text.looked(event).map(plain).join(" · ") : ""}`);
    const list = (kept?.processes?.find(one => one.uid === own)?.list ?? []) as { name: string; cpu: number; memory: number }[];
    if (list.length) lines.push(`- ${say("processes")}: ${[...list].sort((a, b) => b.memory - a.memory).slice(0, TOLD).map(one => `${code(one.name)} ${memoryOf(one.memory)}`).join(", ")}`);
    lines.push("", `_${say("found")}_`);
  }
  const others = [...new Map((facts.others ?? []).map(other => [other.uid + (other.program ?? ""), other])).values()];
  if (others.length) lines.push("", `## ${say("affected")}`, ...others.slice(0, 40).map(other => `- ${mention(other.uid, other.name)}${other.program ? " " + plain(other.program) : ""}`), ...(others.length > 40 ? [`- +${others.length - 40}`] : []));
  lines.push("", `## ${say("done")}`, `_${say("doneHint")}_`, "", `## ${say("next")}`, `- [ ] ${say("nextHint")}`);
  const nodeRefs = [...new Set([event.uid, ...(facts.others ?? []).map(other => other.uid)].flatMap(uid => idOf(uid) ?? []))].slice(0, 20);
  return { title: `${day} ${name} ${what}`, markdown: lines.join("\n") + "\n", nodeRefs };
}
