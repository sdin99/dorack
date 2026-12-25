// What a message says, in words. Pure. The channels only lay it out.
//
// A messenger is somebody else's server. Only names, times and a known reason
// go there. The text of an error can hold an address, so it stays here.

import { reasonOf } from "../health/reasons.js";

export type Lang = "ko" | "en";
export type Named = { uid: string; name: string; tags: string[]; program?: string };
export type Reason = { name: string; value?: string };
/** An outage as it was when it was noticed. Names may change afterwards. */
export type Opened = {
  cause: Named & { id: string }; since: number; reason: Reason | null;
  others: Named[]; runbooks: { id: string; title: string }[];
};
export type Closed = { recovered: Named[]; remaining: Named[] };
export type Notice = {
  tone: "err" | "ok" | "info"; title: string;
  /** Shown in the reader's own time zone where the messenger can do that. */
  at?: number; line: string; lists: { title: string; names: string[] }[];
  runbooks: { title: string; url?: string }[]; url?: string;
  /** The line for places that cannot show a time to each reader: how long it has lasted. */
  brief: string;
  /** The same outage has the same one when it is over. */
  id: string;
  /** For programs. */
  facts: Facts;
};
export type Facts = {
  node: { id: string; name: string; tags: string[]; program: string | null };
  reason: { code: string; text: string } | null; since: number; recoveredAt: number | null;
  others: string[]; remaining: string[];
};

const reasons: Record<string, [ko: string, en: string]> = {
  ready: ["준비됨: {{value}}", "Ready: {{value}}"],
  http: ["HTTP {{value}}", "HTTP {{value}}"],
  agentLost: ["에이전트 연결 끊김", "Agent signal lost"],
  k8sError: ["쿠버네티스 API 오류 {{value}}", "Kubernetes API error {{value}}"],
  proxmoxError: ["Proxmox API 오류 {{value}}", "Proxmox API error {{value}}"],
  exporterError: ["node_exporter 오류 {{value}}", "node_exporter error {{value}}"],
  pgFailed: ["PostgreSQL 검사 실패", "PostgreSQL check failed"],
  k8sEmpty: ["네임스페이스에서 확인된 리소스가 없음", "No resources found in the namespace"],
  serviceEmpty: ["준비된 엔드포인트가 없음", "No ready endpoints"],
  cronFailed: ["마지막 실행 실패", "Last run failed"],
  dbGone: ["DB 클러스터를 찾을 수 없음", "Database cluster not found"],
  dbBackup: ["최근 백업 실패", "Last backup failed"],
  dbArchiving: ["WAL 아카이빙 실패", "WAL archiving failed"],
  dbFailover: ["장애 조치 중", "Failing over"],
  dbUser: ["사용자 조치 필요", "Waiting for your action"],
  dbUnrecoverable: ["자동으로 복구할 수 없음", "Cannot recover by itself"],
  refused: ["연결이 거부됨", "Connection refused"],
  name: ["주소를 찾을 수 없음", "Address not found"],
  unreachable: ["서버에 닿을 수 없음", "Server unreachable"],
  timeout: ["응답 시간 초과", "No response in time"],
  closed: ["연결이 중간에 끊김", "Connection closed early"],
  expired: ["인증서가 만료됨", "Certificate expired"],
  certificate: ["인증서를 신뢰할 수 없음", "Certificate not trusted"],
  tls: ["HTTPS 연결 실패", "HTTPS connection failed"],
  failed: ["연결할 수 없음", "Could not connect"],
  noMetrics: ["node_exporter 지표가 없음", "No node_exporter metrics"],
  stranger: ["다른 프로그램이 응답함", "Another program answers there"],
  noMcp: ["이 주소에 MCP 서버가 없음", "No MCP server at this address"],
  mcpError: ["MCP 오류 {{value}}", "MCP error {{value}}"],
  containerStopped: ["컨테이너 중지됨", "Container stopped"],
  containerExited: ["컨테이너 중지됨 (종료 코드 {{value}})", "Container stopped (exit code {{value}})"],
  containerGone: ["컨테이너를 찾을 수 없음", "Container not found"],
  dockerDown: ["Docker 데몬 응답 없음", "Docker daemon not responding"],
};

/** Null when there are no safe words for it. Then the message leaves it out. */
export function reasonFor(message?: string): Reason | null {
  const ready = message?.match(/^(\d+\/\d+) (?:instances|pods) ready/), http = message?.match(/^HTTP (\d{3})\b/);
  if (ready) return { name: "ready", value: ready[1] };
  if (http) return { name: "http", value: http[1] };
  const found = reasonOf(message);
  const name = found && { cronFailedAt: "cronFailed", k8sEmptyDenied: "k8sEmpty" }[found.name] || found?.name;
  const words = name && reasons[name];
  if (!words) return null;
  // A number is safe to repeat. Anything else came from the other side.
  if (!words[0].includes("{{value}}")) return { name };
  return /^-?\d{1,6}$/.test(found!.value ?? "") ? { name, value: found!.value } : null;
}

/** After so many days without a message, a workflow in Teams gets one that keeps it on. */
export const QUIET_DAYS = 45;

const texts = {
  ko: {
    failed: (what: string) => what + " 장애", recovered: (what: string) => what + " 복구",
    since: "{{time}}부터", ago: (time: string) => time + " 전부터", now: "방금부터", back: "{{time}}", down: (time: string) => "장애 시간 " + time,
    others: (n: number) => `함께 실패한 노드 ${n}개`, alsoBack: (n: number) => `함께 복구된 노드 ${n}개`,
    remaining: (n: number) => `아직 복구되지 않은 노드 ${n}개`, more: (n: number) => `외 ${n}개`,
    runbook: "런북", runbooks: "런북", open: "도락에서 열기", units: ["일", "시간", "분"], moment: "1분 미만",
    test: ["테스트 알림", "장애와 복구 알림을 이곳으로 보냅니다.", "예시 노드"],
    quiet: ["연결 확인", `${QUIET_DAYS}일 동안 보낸 알림이 없어 연결이 작동하는지 확인했습니다. 필요한 조치는 없습니다.`],
  },
  en: {
    failed: (what: string) => what + " is down", recovered: (what: string) => what + " recovered",
    since: "Since {{time}}", ago: (time: string) => "For " + time, now: "Since just now", back: "{{time}}", down: (time: string) => "Down for " + time,
    others: (n: number) => `Failed along with it: ${n} ${n === 1 ? "node" : "nodes"}`,
    alsoBack: (n: number) => `Also recovered: ${n} ${n === 1 ? "node" : "nodes"}`,
    remaining: (n: number) => `Not recovered yet: ${n} ${n === 1 ? "node" : "nodes"}`, more: (n: number) => `and ${n} more`,
    runbook: "Runbook", runbooks: "Runbooks", open: "Open in Dorack", units: [" d", " h", " min"], moment: "less than a minute",
    test: ["Test alert", "Failures and recoveries will be sent here.", "Example node"],
    quiet: ["Connection check", `There were no alerts for ${QUIET_DAYS} days, so Dorack checked that the connection works. There is nothing to do.`],
  },
} satisfies Record<Lang, object>;
export const textsOf = (lang: Lang) => texts[lang];

export function duration(ms: number, lang: Lang) {
  const minutes = Math.floor(ms / 60_000), { units, moment } = texts[lang];
  if (minutes < 1) return moment;
  const parts = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  const first = parts.findIndex(n => n > 0);
  // Two units say enough: "3 d 2 h", "1 h 5 min".
  return parts.map((n, i) => n > 0 && i >= first && i < first + 2 ? n + units[i] : "").filter(Boolean).join(" ");
}

const calls = ({ name, program }: Named) => program ? name + " · " + program : name;
export type Scope = { tags: string[] | null };
const wanted = ({ tags }: Scope, node: Named) => !tags || node.tags.some(tag => tags.includes(tag));
/** Whether a channel wants to hear of this outage. */
export const concerns = (scope: Scope, { cause, others }: Opened) => [cause, ...others].some(node => wanted(scope, node));

// One line per node, even when several of its checks failed.
function names(list: Named[], scope: Scope, cause: Named) {
  return [...new Map(list.filter(node => node.uid !== cause.uid && wanted(scope, node)).map(node => [node.uid, node.name])).values()];
}

export type Channel = Scope & { lang: Lang; baseUrl: string | null };
export const linkTo = (baseUrl: string | null, path: string) => baseUrl ? baseUrl.replace(/\/+$/, "") + path : undefined;

/** `closed` with its time makes it a recovery, whether or not the failure was sent before. */
export function noticeOf(channel: Channel, id: string, opened: Opened, done?: { closed: Closed; at: number }, now = Date.now()): Notice {
  const t = texts[channel.lang], { cause, since, reason, others, runbooks } = opened;
  const words = reason && reasons[reason.name]?.[channel.lang === "ko" ? 0 : 1].replace("{{value}}", reason.value ?? "");
  const list = (title: (n: number) => string, found: string[]) => found.length ? [{ title: title(found.length), names: found }] : [];
  const pick = (nodes: Named[] = []) => names(nodes, channel, cause);
  const along = pick(done ? done.closed.recovered : others), remaining = pick(done?.closed.remaining);
  const common = { id, url: linkTo(channel.baseUrl, "/?node=" + encodeURIComponent(cause.id)), facts: {
    node: { id: cause.id, name: cause.name, tags: cause.tags, program: cause.program ?? null },
    reason: reason && words ? { code: reason.name, text: words } : null, since, recoveredAt: done?.at ?? null, others: along, remaining } };
  if (done) {
    const down = t.down(duration(done.at - since, channel.lang));
    return { ...common, tone: "ok", title: t.recovered(calls(cause)), at: done.at, line: [t.back, down].join(" · "), brief: down,
      lists: [...list(t.alsoBack, along), ...list(t.remaining, remaining)], runbooks: [] };
  }
  return { ...common, tone: "err", title: t.failed(calls(cause)), at: since, line: [t.since, words].filter(Boolean).join(" · "),
    brief: [now - since < 60_000 ? t.now : t.ago(duration(now - since, channel.lang)), words].filter(Boolean).join(" · "),
    lists: list(t.others, along),
    runbooks: runbooks.map(({ id, title }) => ({ title, url: linkTo(channel.baseUrl, "/runbooks/" + encodeURIComponent(id)) })) };
}

export function testNotice(lang: Lang): Notice {
  const [title, line, name] = texts[lang].test;
  return { tone: "info", title, line, brief: line, lists: [], runbooks: [], id: "00000000-0000-0000-0000-000000000000",
    facts: { node: { id: "example-node", name, tags: ["example"], program: null }, reason: { code: "timeout", text: reasons.timeout[lang === "ko" ? 0 : 1] },
      since: Date.now(), recoveredAt: null, others: [], remaining: [] } };
}

export function quietNotice(lang: Lang): Notice {
  const [title, line] = texts[lang].quiet;
  return { ...testNotice(lang), title, line, brief: line };
}

/** Without any layout. `max` is how long each list of names may get. */
export function plainText({ brief, lists }: Notice, lang: Lang, max: number) {
  return [brief, ...lists.map(({ title, names }) => {
    const { names: some, more } = fit(names, lang, max);
    return `${title}: ${[...some, more].filter(Boolean).join(", ")}`;
  })].filter(Boolean).join("\n");
}

/** As many names as fit, and how many are left. */
export function fit(list: string[], lang: Lang, max: number) {
  const short = list.map(name => name.length > 60 ? name.slice(0, 59) + "…" : name);
  let used = 0, count = 0;
  while (count < short.length && used + short[count].length + 2 <= max) used += short[count++].length + 2;
  return { names: short.slice(0, count), more: count < short.length ? texts[lang].more(short.length - count) : undefined };
}
