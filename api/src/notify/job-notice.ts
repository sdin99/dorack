// What a message about a job says. Pure.

import { duration, linkTo, type Channel, type Named, type Notice } from "./message.js";
import { textsOf } from "./words/index.js";

export interface JobNews {
  /** Of the run that failed or never ended. It is the same when a later one is completed. */
  id: string;
  node: Named & { id: string };
  job: { id: string; name: string; zone: string; grace: number };
  problem: "failed" | "missed";
  code: number | null; dueAt: number | null;
  since: number; doneAt: number | null;
}

export function jobNotice(channel: Pick<Channel, "lang" | "baseUrl">, { id, node, job, problem, code, dueAt, since, doneAt }: JobNews, now = Date.now()): Notice {
  const { lang } = channel, texts = textsOf(lang), t = texts.jobs, { labels } = t, name = job.name.length > 80 ? job.name.slice(0, 79) + "…" : job.name;
  const common = { id, lists: [], runbooks: [], url: linkTo(channel.baseUrl, `/?node=${encodeURIComponent(node.id)}&job=${job.id}`),
    facts: { node: { id: node.id, name: node.name, tags: node.tags, program: null }, reason: code === null ? null : { code: "exit", text: t.code(String(code)) }, since, recoveredAt: doneAt, others: [], remaining: [],
      job: { id: job.id, name: job.name, problem, exitCode: code, dueAt, graceMinutes: job.grace } } };
  if (doneAt !== null) {
    const time = duration(doneAt - since, lang), after = t.after[problem](time);
    return { ...common, tone: "ok", title: t.done(node.name, name), at: doneAt, line: "{{time}} · " + after, brief: after, table: [[labels.done, doneAt], [labels.took[problem], time]] };
  }
  if (problem === "failed") {
    const why = code === null ? t.asked : t.code(String(code)), ago = now - since < 60_000 ? texts.now : texts.ago(duration(now - since, lang));
    return { ...common, tone: "err", title: t.failed(node.name, name), at: since, line: `${texts.since} · ${why}`, brief: `${ago} · ${why}`, table: [[labels.failed, since], [labels.reason, why]] };
  }
  const time = duration(job.grace * 60_000, lang), silent = t.silent(time), due = dueAt ?? since - job.grace * 60_000;
  // Where the time of each reader is not known, the clock of the job says it.
  const clock = new Intl.DateTimeFormat(lang, { timeZone: job.zone, hour: "numeric", minute: "2-digit" }).format(due);
  return { ...common, tone: "warn", title: t.missed(node.name, name), at: due, line: `${t.due} · ${silent}`, brief: `${t.due.replace("{{time}}", clock)} · ${silent}`, table: [[labels.due, due], [labels.grace, time]] };
}
