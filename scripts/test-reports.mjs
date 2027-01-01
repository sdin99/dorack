// Pure rules only: run after the api build. Which days a report covers, what it tells, and how that reads.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { reportMail } from "../api/dist/notify/report-mail.js";
import { addDays, before, dayAt, daysOf, diskChange, dueAt, eventChanges, momentOf, onlyFor, periodOf, ranked, sinceWhen, usageChange } from "../api/dist/usage/report-rules.js";
import { rangeText } from "../web/src/i18n/range.ts";
import { fromNow, inUnits } from "../web/src/i18n/units.ts";
import { eventNote, gapsText, periodName, signed, sizeOf, told } from "../api/dist/usage/report-text.js";
const HOUR = 3_600_000, DAY = 24 * HOUR, iso = at => new Date(at).toISOString().slice(0, 16), seoul = "Asia/Seoul";

// ── Weeks and months, also where clocks change ──
const week = periodOf("week", "2026-12-20", seoul);
assert.deepEqual([week.day, week.last, iso(week.from), iso(week.to)], ["2026-12-14", "2026-12-20", "2026-12-13T15:00", "2026-12-20T15:00"]);
assert.equal(periodOf("week", "2026-12-21", seoul).day, "2026-12-21", "a week begins on Monday");
assert.deepEqual([periodOf("month", "2028-02-10", "UTC").last, periodOf("month", "2026-12-31", "UTC").last, periodOf("month", "2027-02-28", "UTC").last], ["2028-02-29", "2026-12-31", "2027-02-28"]);
assert.deepEqual(before(periodOf("month", "2027-01-15", "UTC"), 3, "UTC").map(one => one.day), ["2026-12-01", "2026-11-01", "2026-10-01"]);
assert.deepEqual(before(periodOf("week", "2027-01-05", seoul), 2, seoul).map(one => one.day), ["2026-12-28", "2026-12-21"]);
assert.equal(iso(dueAt(week, 8, seoul)), "2026-12-20T23:00");
const hours = ({ from, to }) => (to - from) / HOUR, paris = "Europe/Paris";
assert.deepEqual([hours(periodOf("week", "2026-03-29", paris)), hours(periodOf("week", "2026-10-25", paris)), hours(periodOf("month", "2026-03-01", paris))], [167, 169, 743]);
assert.equal(daysOf(periodOf("week", "2026-10-25", paris), paris).length, 8);
assert.equal(daysOf(periodOf("month", "2028-02-01", paris), paris).length, 30);
// Three in the morning on the day when two o'clock is followed by three, and two that comes twice.
assert.equal(iso(momentOf("2026-03-29", 3, paris)), "2026-03-29T01:00");
assert.equal(iso(momentOf("2026-03-29", 2, paris)), "2026-03-29T01:00", "an hour that is skipped");
assert.equal(iso(momentOf("2026-10-25", 2, paris)), "2026-10-25T00:00", "the first of two");
// In Santiago midnight itself is skipped, and that day begins at one.
assert.equal(dayAt(momentOf("2026-09-06", 0, "America/Santiago"), "America/Santiago"), "2026-09-06");
assert.equal(dayAt(momentOf("2026-09-06", 0, "America/Santiago") - 1, "America/Santiago"), "2026-09-05");
for (const zone of [seoul, paris, "America/New_York", "Asia/Kolkata", "Pacific/Auckland", "America/St_Johns", "Pacific/Kiritimati"]) for (let day = "2026-01-01"; day < "2027-01-10"; day = addDays(day, 1)) {
  const at = momentOf(day, 0, zone);
  assert.ok(dayAt(at, zone) === day && dayAt(at - 1, zone) === addDays(day, -1), zone + " " + day);
}

// ── What is worth telling ──
const w = (mean, share = 1, total = 16) => ({ mean, share, total }), line = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const to = Date.parse("2026-12-21T00:00Z"), from = to - 7 * DAY;
const disk = (values, totals = [500, 500]) => diskChange({ points: values.slice(-30).map((value, i, all) => ({ at: to - (all.length - i - .5) * DAY, value })), start: values.at(-8) ?? null, end: values.at(-1), totals }, from, to)?.what;
const happened = (kind, minutes, more = {}, times = 1, report = "week") => eventChanges(line(times, i => ({ uid: "a", kind, from: to - (i + 2) * DAY, to: minutes === null ? null : to - (i + 2) * DAY + minutes * 60_000, others: [], ...more })), report)[0]?.why;
const others = n => ({ others: line(n, i => ({ uid: "b" + i, name: "b" + i })) });
for (const [name, got, want] of [
  ["more memory in use", usageChange([w(47), w(48), w(48), w(48), w(48), w(62)])?.what, "usage"],
  ["five hours a day at full speed", usageChange([w(12), w(12), w(12), w(12), w(12), w(14.6)])?.what],
  ["back to normal after a busy week", usageChange([w(20), w(21), w(20), w(20), w(33), w(20)])?.what],
  ["connected three days ago", usageChange([null, null, null, null, null, w(40, 3 / 7)])?.what],
  ["on for only two days of the week before", usageChange([w(30), w(30), w(30), w(30), w(12, 2 / 7), w(31)])?.what],
  ["2 GB became 8 GB", usageChange([w(76, 1, 2), w(77, 1, 2), w(76, 1, 2), w(76, 1, 2), w(76, 1, 2), w(21, 1, 8)])?.what, "total"],
  ["there are only two weeks", usageChange([null, null, null, null, w(30), w(45)])?.what, "usage"],
  ["a little more every day", disk(line(30, i => 81 + i * .27)), "full"],
  ["61 to 84 percent in a day", disk(line(30, i => i < 26 ? 61 : 84)), "jump"],
  ["84 to 61 percent", disk(line(30, i => i < 26 ? 84 : 61)), "jump"],
  ["a backup every night", disk(line(30, i => 60 + (i % 2) * 4))],
  ["a backup that is cleared every three weeks", disk(line(30, i => 40 + (i + 12) % 21 * 2))],
  ["very slowly from 40 percent", disk(line(30, i => 40 + i * .05))],
  ["a larger disk", disk(line(30, i => i < 26 ? 90 : 45), [500, 1000]), "total"],
  ["five minutes, and two others failed", happened("lost", 5, others(2)), "others"],
  ["its own program failed along", happened("lost", 5, { others: [{ uid: "a", name: "a", program: "Immich" }] })],
  ["five minutes once", happened("lost", 5)],
  ["two minutes, four times", happened("failed", 2, {}, 4), "often"],
  ["four times in a month", happened("failed", 2, {}, 4, "month")],
  ["shut down for eight hours", happened("stopped", 490)],
  ["shut down every night", happened("stopped", 490, {}, 5)],
  ["shut down with everything on it", happened("stopped", 490, others(3))],
  ["shut down and still off", happened("stopped", null), "open"],
  ["three hours that somebody had planned", happened("lost", 180, { ...others(3), label: "planned" })],
  ["two hours without a word", happened("lost", 120), "long"],
  ["maintenance", happened("maintenance", 500)],
]) assert.equal(got, want, name);
assert.deepEqual(usageChange([w(47), w(48), w(46), w(47), w(48.4), w(62.4)]), { what: "usage", from: 48, mean: 62, usual: { mean: 47, of: 4 } });
// The day before, then the seven of the week.
assert.equal(sinceWhen([48, 48, 48, 67, 68, 66, 67, 68], 48, 62), 2);
assert.equal(sinceWhen([60, 62, 62, 62, 62, 62, 62, 62], 48, 62), null, "it began before");
assert.equal(sinceWhen([48, 62, 62, 48, 62, 62, 48, 48], 48, 60), null, "up and down");
assert.equal(sinceWhen([48, 48, null, null, 67, 68, 66, 67], 48, 62), 3, "it was off for two days");
assert.equal(sinceWhen([null, 67, 68, 66, 67, 67, 67, 67], 48, 62), null, "nobody knows the day before");

// ── How it reads ──
const about = lang => ({ kind: "week", day: "2026-12-14", zone: seoul, lang }), at = Date.parse("2026-12-18T03:24:00+09:00");
const event = { id: "e", uid: "nas", name: "nas", kind: "lost", from: at, to: at + 5 * 60_000, boot: at + 2 * 60_000, others: [{ uid: "m", name: "media-01" }, { uid: "w", name: "web-01", program: "Immich" }], cause: { key: "memory", sure: false } };
const say = (change, lang = "ko", events = [event], processes) => told({ uid: "nas", name: "nas", ...change }, { events }, about(lang), processes);
assert.deepEqual(say({ what: "event", why: "others", id: "e" }), { title: "nas의 연결이 5분 동안 끊겨 다른 노드 2개의 검사도 실패했습니다",
  lines: ["12월 18일 (금) 03:24에 시작해 5분 뒤에 정상으로 돌아왔습니다.", "그 사이에 서버를 다시 시작했습니다.", "함께 실패: media-01, web-01 Immich"], cause: { text: "메모리 부족", sure: false } });
const full = { what: "full", disk: "/backup", used: 89, left: 37, full: Date.parse("2027-01-30T00:00Z"), perDay: .267, line: line(31, () => 80) };
assert.deepEqual(say(full), { title: "nas의 디스크가 1월 30일쯤 가득 찰 것으로 예상됩니다", lines: ["/backup 사용률은 89%이고 37\u00a0GB 남았습니다.", "최근 30일 동안 하루에 0.27%p씩 늘었습니다."] });
assert.match(say(full, "en").title, /^The disk of nas is estimated to be full around January 30$/);
const usage = { what: "usage", of: "mem", from: 48, mean: 62, usual: { mean: 47, of: 4 }, since: Date.parse("2026-12-15T15:00Z"), top: "postgres", now: [], before: [] };
assert.deepEqual(say(usage), { title: "nas의 메모리 평균이 48%에서 62%로 늘었습니다", lines: ["12월 16일 (수)부터 높아졌습니다.", "그 전 4주 평균은 47%입니다.", "메모리를 가장 많이 쓴 프로세스는 postgres입니다."] });
assert.ok(!JSON.stringify(say(usage, "ko", [], false)).includes("postgres"));
assert.equal(say({ what: "total", of: "mem", from: 2, total: 8 }).title, "nas의 메모리를 2\u00a0GB에서 8\u00a0GB로 늘렸습니다");
const often = [1, 2, 3, 4].map(n => ({ from: at - n * DAY, to: at - n * DAY + 6 * 60_000 }));
assert.deepEqual(say({ what: "event", why: "often", id: "f", times: often }, "ko", [{ ...event, id: "f", kind: "failed", program: "Immich", boot: undefined, others: [], cause: null }]),
  { title: "nas의 Immich 검사가 한 주 동안 4번 실패했습니다", lines: ["모두 합쳐 24분이고 마지막은 12월 18일 (금) 03:24입니다."], cause: null });
for (const lang of ["ko", "en", "ja", "zh-CN", "de"]) for (const why of ["open", "others", "often", "long"]) for (const kind of ["lost", "stopped", "quit", "failed", "boot"]) for (const program of [undefined, "Immich"]) {
  const { title, lines } = say({ what: "event", why, id: "x", times: often }, lang, [{ ...event, id: "x", kind, program, to: why === "open" ? null : event.to }]);
  for (const text of [title, ...lines]) assert.ok(text.includes("undefined") === false && !text.includes("NaN") && !text.includes("장애"), text);
  // A day in German ends with a period: "Fr., 18. Dez."
  if (lang === "de") for (const text of [title, ...lines]) assert.ok(!/\.\.|\{\{/.test(text), text);
}
assert.deepEqual([periodName(about("ko"), at), periodName({ kind: "week", day: "2026-11-30", lang: "ko" }, at), periodName({ kind: "month", day: "2026-11-01", lang: "ko" }, at)], ["12월 14일 ~ 20일", "11월 30일 ~ 12월 6일", "2026년 11월"]);
assert.match(periodName({ kind: "week", day: "2025-12-29", lang: "ko" }, at), /2025년 12월 29일.*2026년 1월 4일/);
assert.deepEqual([["week", "2026-12-14"], ["week", "2025-12-15"], ["week", "2025-12-29"], ["month", "2026-11-01"]].map(([kind, day]) => periodName({ kind, day, lang: "ja" }, at)), ["12月14日〜12月20日", "2025年12月15日〜12月21日", "2025年12月29日〜2026年1月4日", "2026年11月"]);
assert.deepEqual([["week", "2026-12-14"], ["week", "2025-12-15"], ["week", "2025-12-29"], ["month", "2026-11-01"]].map(([kind, day]) => periodName({ kind, day, lang: "zh-CN" }, at)), ["12月14日至12月20日", "2025年12月15日至12月21日", "2025年12月29日至2026年1月4日", "2026年11月"]);
assert.deepEqual([["week", "2026-12-14"], ["week", "2025-12-29"], ["month", "2026-11-01"]].map(([kind, day]) => periodName({ kind, day, lang: "de" }, at).replace(/\s/g, " ")), ["14.–20. Dezember", "29. Dezember 2025 – 4. Januar 2026", "November 2026"]);
// The same on the pages: no space before a unit in Japanese, one in Chinese, and the year only once.
{
  const spelled = (lang, options, ...times) => rangeText(lang, options, ...times.map(time => +new Date(time))), full = { year: "numeric", month: "short", day: "numeric" }, hours = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  assert.deepEqual([inUnits("ja", 30, "minute"), fromNow("ja", -9, "minute"), fromNow("ja", -1, "day"), inUnits("ko", 30, "minute"), fromNow("en", -9, "minute")], ["30分", "9分前", "昨日", "30분", "9 minutes ago"]);
  assert.deepEqual([inUnits("zh-CN", 30, "minute"), fromNow("zh-CN", -9, "minute"), fromNow("zh-CN", -1, "day")], ["30 分钟", "9 分钟前", "昨天"]);
  assert.deepEqual([spelled("ja", full, "2026-12-21T00:00", "2026-12-27T00:00"), spelled("ja", full, "2026-12-31T00:00", "2027-01-01T00:00"), spelled("ja", hours, "2026-12-20T09:00", "2026-12-20T18:30")], ["2026年12月21日〜12月27日", "2026年12月31日〜2027年1月1日", "12月20日 09:00〜18:30"]);
  assert.deepEqual([spelled("zh-CN", full, "2026-12-21T00:00", "2026-12-27T00:00"), spelled("zh-CN", full, "2026-12-31T00:00", "2027-01-01T00:00"), spelled("zh-CN", hours, "2026-12-20T09:00", "2026-12-20T18:30"), spelled("zh-CN", hours, "2026-12-20T09:00", "2026-12-21T18:30")], ["2026年12月21日至12月27日", "2026年12月31日至2027年1月1日", "12月20日 09:00–18:30", "12月20日 09:00 至 12月21日 18:30"]);
}
assert.equal(eventNote(event, "ko"), "5분 · 재부팅 · 함께 실패: media-01, web-01 Immich");
assert.deepEqual([signed(14), signed(-2), signed(0), signed(-.04, 1), signed(null)], ["+14", "−2", "0", "0", "–"]);
assert.deepEqual([15.52, 8, 931, 3726].map(gb => sizeOf(gb, "ko")), ["15.5\u00a0GB", "8\u00a0GB", "931\u00a0GB", "3.6\u00a0TB"]);
// A comma before the decimals in German.
assert.deepEqual([15.52, 8, 3726].map(gb => sizeOf(gb, "de")), ["15,5\u00a0GB", "8\u00a0GB", "3,6\u00a0TB"]);
assert.deepEqual(say(full, "de"), { title: "Datenträger von nas voraussichtlich um den 30. Januar voll", lines: ["/backup: 89% belegt, 37\u00a0GB frei.", "Zuwachs in den letzten 30 Tagen: 0,27 Prozentpunkte pro Tag."] });
assert.deepEqual(say(usage, "de").lines, ["Seit Mi., 16. Dez. ist sie höher.", "Durchschnitt der 4 Wochen davor: 47%.", "Prozess mit dem höchsten RAM-Verbrauch: postgres."]);
const server = (name, share) => ({ uid: name, id: name, name, depth: 0, cpu: null, mem: null, disk: null, share, away: 0 });
assert.deepEqual(gapsText({ servers: [server("a", 1), server("win-01", .953)], deaf: 0 }, "ko"), ["평균은 기록이 있는 시간만으로 계산했습니다. 기록이 빠진 서버: win-01 95%."]);
assert.deepEqual(gapsText({ servers: [server("a", 1)], deaf: 60_000 }, "ko"), []);

// ── What comes first, and what somebody may see ──
const named = (what, more) => ({ uid: "a", name: "a", what, ...more });
assert.deepEqual(ranked([named("total"), named("event", { why: "long" }), named("jump", { from: 1, used: 20 }), named("usage", { from: 1, mean: 20 }), named("event", { why: "open" }), named("full", { full: 9 }), named("full", { full: 3 })]).map(one => one.full ?? one.why ?? one.what),
  [3, 9, "open", "usage", "jump", "long", "total"]);
const report = { servers: [server("nas", 1), server("m", 1)], deaf: 0, eventCount: 2, events: [event, { ...event, id: "2", uid: "m", name: "media-01", others: [], cause: { key: "above", sure: true, node: { uid: "nas", name: "nas", kind: "lost" } } }],
  changes: [{ uid: "nas", name: "nas", what: "event", why: "others", id: "e", rows: [{ uid: "nas", name: "nas" }, { uid: "m", name: "media-01" }] }, { uid: "m", name: "media-01", what: "jump", disk: "/secret", from: 1, used: 20, line: [] }] };
const nas = onlyFor(report, uid => uid === "nas"), media = onlyFor(report, uid => uid === "m");
assert.ok(!/media-01|web-01|secret/.test(JSON.stringify(nas)) && !/"nas"|web-01/.test(JSON.stringify(media)));
assert.deepEqual([nas.events[0].unnamed, nas.eventCount, media.events[0].cause], [2, 1, { key: "above", sure: true }]);
assert.equal(told(nas.changes[0], nas, about("ko")).lines.at(-1), "함께 실패: 그 밖의 노드 2개");

// ── As a mail ──
{
  const levels = { cpu: { mean: 21.6, max: 80, by: 3 }, mem: { mean: 62, max: 91, by: 14 }, disk: { name: "/backup", used: 89, by: 2 } };
  const sample = { ...report, servers: [{ ...server("nas", 1), ...levels }, server("m", .5)], changes: [{ uid: "nas", name: "nas", ...full }, { uid: "nas", name: "nas", ...usage }, ...report.changes.slice(0, 1)] };
  const write = (content, lang = "ko", more = {}) => reportMail(content, about(lang), { id: "r1", name: "관리자 메일", url: "https://dorack.example.com/monitoring/reports?report=r1", madeAt: at, ...more }), mail = write(sample);
  assert.equal(mail.subject, "[도락] 주간 리포트 12월 14일 ~ 20일: 달라진 것 3건");
  assert.equal(mail.text, `12월 14일 ~ 20일
주간 리포트 · 서버 2대

달라진 것 3건

* nas의 디스크가 1월 30일쯤 가득 찰 것으로 예상됩니다
  /backup 사용률은 89%이고 37\u00a0GB 남았습니다. 최근 30일 동안 하루에 0.27%p씩 늘었습니다.

* nas의 메모리 평균이 48%에서 62%로 늘었습니다
  12월 16일 (수)부터 높아졌습니다. 그 전 4주 평균은 47%입니다.

* nas의 연결이 5분 동안 끊겨 다른 노드 2개의 검사도 실패했습니다
  12월 18일 (금) 03:24에 시작해 5분 뒤에 정상으로 돌아왔습니다. 그 사이에 서버를 다시 시작했습니다. 함께 실패: media-01, web-01 Immich
  원인 후보: 메모리 부족 (가능성)

서버별 사용량
- nas: CPU 평균 22%, 메모리 평균 62% (+14), 디스크 89%
- m: CPU 평균 –, 메모리 평균 –, 디스크 –

이벤트 2건 · 연결 끊김 2

평균은 기록이 있는 시간만으로 계산했습니다. 기록이 빠진 서버: m 50%.

도락에서 리포트 보기: https://dorack.example.com/monitoring/reports?report=r1

--\x20
도락의 '관리자 메일' 연결에서 보냈습니다. 설정 → 외부 알림에서 바꿀 수 있습니다.`);
  assert.ok(mail.html.includes('width="89%"') && !/postgres|<img|<svg|<script|class=/.test(mail.html) && !mail.text.includes("postgres"), "no pictures, no names of processes");
  assert.deepEqual([mail.about, write(sample, "en").subject.replace(/\s/g, " ")], [{ id: "r1" }, "[Dorack] Weekly report December 14 – 20: 3 changes"]);
  const quiet = write({ ...sample, changes: [], events: [], eventCount: 0 }, "ko", { url: undefined });
  assert.ok(quiet.subject.endsWith(": 크게 달라진 서버가 없습니다") && !/<a |이벤트/.test(quiet.html));
  // Names come from the inventory. They are text, however they look.
  const sly = '</td><script>x</script><img src="//example.com">\r\nBcc: x@example.com', tricky = write({ ...sample, servers: [server(sly, 1)], changes: [{ uid: "x", name: sly, ...full, disk: sly }] }, "ko", { name: sly });
  assert.ok(!/<script|<img/.test(tricky.html) && !/[\r\n]/.test(tricky.subject));
  // Mail services cut off what is too long. The page has all of it.
  const many = { ...sample, servers: line(128, i => ({ ...server("server-with-a-long-name-" + i, 1), ...levels })), changes: line(30, () => ({ uid: "nas", name: "nas", ...full })), eventCount: 140 }, long = write(many), size = Buffer.byteLength(long.html);
  assert.ok(size < 18_000, size + " bytes");
  assert.ok(long.html.includes("서버 108대는 도락에서") && long.html.includes("25건") && long.html.includes("이벤트 140건</b></p>"), "how many of each kind is not known");
}

// ── As a runbook ──
// The page takes these rules from their source. Here they are built already.
registerHooks({ resolve: (path, from, next) => next(path.replace(/api\/src\/(.+)\.ts$/, "api/dist/$1.js"), from) });
const { reportRecord } = await import("../web/src/features/monitoring/report-record.ts");
const level = { mean: 48.4, max: 90, by: 12 }, whole = { ...report, servers: [{ ...server("nas_1", 1), cpu: level, disk: { name: "/srv/photo", used: 93.2, by: 1 }, away: 6 * 60_000 }, server("m", 1)] };
const record = reportRecord(whole, about("ko"), { idOf: uid => uid === "nas" ? "nas-1" : undefined, away: ms => ms / 60_000 + "분", next: "다음에 할 일" });
assert.deepEqual([record.title, record.nodeRefs], ["주간 리포트 2026년 12월 14일 ~ 20일", ["nas-1"]]);
for (const text of ["- **nas의 연결이 5분 동안 끊겨", "\n  - 원인 후보: 메모리 부족 (가능성)\n", "| nas\\_1 | 48% (+12) | – | 93% /srv/photo | 6분 |", "- 12월 18일 (금) 03:24 nas 연결 끊김 · 5분", "## 다음에 할 일\n- [ ] "]) assert.ok(record.markdown.includes(text), text + "\n" + record.markdown);
assert.ok(!/undefined|NaN|null/.test(record.markdown));
const unfinished = { ...event, from: week.to - 5 * 60_000, to: null, boot: undefined };
const copied = reportRecord({ ...whole, changes: [], events: [unfinished] }, about("ko"), { idOf: () => undefined, away: String, next: "" });
assert.match(copied.markdown, /23:55 nas 연결 끊김 · 5분/);
console.log("Report checks passed.");
