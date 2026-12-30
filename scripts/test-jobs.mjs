// Run at the repo root after building the api. When a job is due, what its
// signals mean, what it means that none came, and what people read about it.
import assert from "node:assert/strict";
const { dueAfter, duesUntil, faultOf, gapOf, readSchedule } = await import("../api/dist/jobs/schedule.js");
const { maySay, nextFrom, overdue, receive, verdict } = await import("../api/dist/jobs/rules.js");
const { jobNotice } = await import("../api/dist/notify/job-notice.js");
const { mailMessage } = await import("../api/dist/notify/mail.js");
const { signalAddress, signalCommand } = await import("../api/dist/jobs/command.js");
const { webhookBody } = await import("../api/dist/notify/webhook.js");
const { discordMessage } = await import("../api/dist/notify/discord.js");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, SEOUL = "Asia/Seoul", NEW_YORK = "America/New_York";
/** A moment by the clock of Seoul, which is never changed. */
const at = text => Date.parse(text.replace(" ", "T") + ":00+09:00"), iso = time => time === null ? null : new Date(time).toISOString().slice(0, 16);

// ── Schedules ──
const daily = { every: "day", at: "02:00" };
for (const good of [daily, { every: "week", on: 0, at: "23:59" }, { every: "month", on: 31, at: "00:00" }, { every: "month", on: "last", at: "03:30" }, { every: "span", minutes: 5 }, { every: "cron", line: "*/5 * * * *" }, { every: "cron", line: "@daily" }])
  assert.deepEqual(readSchedule({ ...good, more: 1 }), good);
assert.deepEqual(readSchedule({ every: "cron", line: "  0   2 * *  1-5 " }), { every: "cron", line: "0 2 * * 1-5" });
for (const bad of [null, "x", {}, { every: "day" }, { every: "day", at: "24:00" }, { every: "day", at: "2:00" }, { every: "week", on: 7, at: "02:00" }, { every: "week", at: "02:00" }, { every: "month", on: 0, at: "02:00" }, { every: "month", on: 32, at: "02:00" },
  { every: "span", minutes: 4 }, { every: "span", minutes: 5.5 }, { every: "span", minutes: 31 * 1440 + 1 }, { every: "cron", line: "" }, { every: "cron", line: "0 2 * *" }, { every: "cron", line: "0 0 2 * * *" }, { every: "cron", line: "2026-12-30T00:00:00" },
  { every: "cron", line: "61 2 * * *" }, { every: "cron", line: "@reboot" }, { every: "cron", line: "@every 5m" }, { every: "cron", line: 5 }, { every: "cron", line: "0 2 * * " + "1,".repeat(60) + "2" }]) assert.equal(readSchedule(bad), null, JSON.stringify(bad));
const line = text => ({ every: "cron", line: text });
assert.equal(iso(dueAfter(daily, SEOUL, at("2026-12-30 01:59"))), "2026-12-29T17:00");
assert.equal(iso(dueAfter(daily, SEOUL, at("2026-12-30 02:00"))), "2026-12-30T17:00", "after, not at");
assert.equal(dueAfter({ every: "span", minutes: 60 }, SEOUL, 0), null);
assert.equal(dueAfter(line("0 2 30 2 *"), SEOUL, at("2026-12-30 02:00")), null);
assert.deepEqual(duesUntil(daily, SEOUL, at("2026-12-30 02:00"), 2), [at("2026-12-29 02:00"), at("2026-12-30 02:00")]);
assert.deepEqual(duesUntil(daily, SEOUL, at("2026-12-30 02:00") - 1, 1), [at("2026-12-29 02:00")]);
assert.equal(dueAfter({ every: "month", on: "last", at: "03:30" }, SEOUL, at("2027-02-01 00:00")), at("2027-02-28 03:30"));
assert.equal(dueAfter({ every: "month", on: 31, at: "03:30" }, SEOUL, at("2027-02-01 00:00")), at("2027-03-31 03:30"), "a month without that day is left out");
assert.equal(dueAfter({ every: "week", on: 0, at: "03:30" }, SEOUL, at("2026-12-30 00:00")), at("2027-01-03 03:30"));
// The clock is changed. As with cron, a time that is left out comes right after that, and one that comes twice counts once.
assert.equal(iso(dueAfter({ every: "day", at: "02:30" }, NEW_YORK, Date.parse("2027-03-14T00:00Z"))), "2027-03-14T07:00");
assert.equal(iso(dueAfter({ every: "day", at: "01:30" }, NEW_YORK, Date.parse("2027-11-07T05:30Z"))), "2027-11-08T06:30");
assert.equal(iso(dueAfter(daily, NEW_YORK, Date.parse("2027-01-10T00:00Z"))), "2027-01-10T07:00");
assert.equal(iso(dueAfter(daily, NEW_YORK, Date.parse("2027-07-10T00:00Z"))), "2027-07-10T06:00");
assert.deepEqual([gapOf(line("*/5 * * * *")), gapOf(line("0 2 * * *")), gapOf(line("0,3 2 * * *")), gapOf(line("0 2 30 2 *")), gapOf(line("0 9-17 * * 1-5")), gapOf({ every: "month", on: 1, at: "00:00" })], [5, 1440, 3, null, 60, 28 * 1440]);
assert.deepEqual([faultOf(daily, 60), faultOf(line("* * * * *"), 5), faultOf(line("0 2 30 2 *"), 60), faultOf(line("*/10 * * * *"), 15), faultOf(line("*/10 * * * *"), 10), faultOf({ every: "span", minutes: 30 }, 60), faultOf({ every: "week", on: 1, at: "02:00" }, 7 * 1440)],
  [null, "often", "never", "grace", null, "grace", null]);

// ── A job as it goes ──
/** Keeps what the database keeps, and nothing else. */
function play(more = {}) {
  const job = { schedule: daily, zone: SEOUL, grace: 60, setAt: at("2026-12-01 12:00"), paused: false, firstAt: null, nextAt: null, ...more }, runs = [];
  const last = () => runs.at(-1) ?? null;
  return { job, runs, last,
    say(signal, now) {
      const due = runs.findLast(run => run.dueAt !== null) ?? null, got = receive(job, last(), signal, now, due);
      if (!got) return "heard";
      if (got.left) runs.splice(-1, 1, { ...last(), state: "missed", deadlineAt: null });
      if (got.freed) runs.splice(runs.indexOf(due), 1, { ...due, dueAt: null });
      if (got.same) runs.pop();
      runs.push(got.run);
      job.firstAt ??= now;
      job.nextAt = got.nextAt;
      return got.run.state + (got.same ? " same" : "") + (got.run.dueAt === null ? " extra" : "");
    },
    wait(now, around = {}) {
      return overdue(job, last(), now).map(wait => {
        const why = verdict(wait, { since: 0, work: [], cut: [], ...around });
        if (wait.running) runs.pop();
        runs.push({ dueAt: wait.dueAt, deadlineAt: null, startedAt: null, endedAt: null, code: null, state: why === "cut" ? "missed" : why });
        job.nextAt = wait.nextAt;
        return why + " " + iso(wait.to);
      });
    } };
}
const ok = { ok: true, code: null }, zero = { ok: true, code: 0 }, one = { ok: false, code: 1 };

{ // Nothing is expected before the first signal. It ends in time, and then the next day is waited for.
  const j = play();
  assert.deepEqual(j.wait(at("2026-12-20 12:00")), []);
  assert.equal(j.say(zero, at("2026-12-21 02:06")), "ok");
  assert.deepEqual([j.last().dueAt, j.job.nextAt], [at("2026-12-21 02:00"), at("2026-12-22 02:00")]);
  assert.equal(j.say(zero, at("2026-12-21 02:06") + 30_000), "heard", "sent twice");
  assert.deepEqual(j.wait(at("2026-12-22 02:59")), []);
  assert.deepEqual(j.wait(at("2026-12-22 03:00")), ["missed 2026-12-21T18:00"]);
  assert.deepEqual([j.job.nextAt, j.wait(at("2026-12-22 03:01"))], [at("2026-12-23 02:00"), []], "once");
  // It was only late. The run is the same.
  assert.equal(j.say(ok, at("2026-12-22 03:20")), "ok same");
  assert.deepEqual([j.runs.length, j.last().dueAt, j.last().endedAt], [2, at("2026-12-22 02:00"), at("2026-12-22 03:20")]);
  // One by hand in the afternoon is not the one that is due.
  assert.equal(j.say(one, at("2026-12-22 15:00")), "failed extra");
  assert.equal(j.job.nextAt, at("2026-12-23 02:00"));
  // The clock of the server is a little ahead.
  assert.equal(j.say(zero, at("2026-12-23 01:59")), "ok");
  assert.deepEqual([j.last().dueAt, j.job.nextAt], [at("2026-12-23 02:00"), at("2026-12-24 02:00")]);
  assert.equal(j.say(one, at("2026-12-24 02:06")), "failed");
  assert.equal(j.say(zero, at("2026-12-24 02:06") + 20_000), "ok extra", "another answer is another run");
}
{ // Somebody tries the command right after adding it, at a time of its own.
  const j = play({ setAt: at("2026-12-20 14:00") });
  assert.equal(j.say(zero, at("2026-12-20 14:05")), "ok extra");
  assert.equal(j.job.nextAt, at("2026-12-21 02:00"));
  // The schedule was made after the time it names, so this is no late run.
  assert.equal(play({ setAt: at("2026-12-20 02:10") }).say(zero, at("2026-12-20 02:20")), "ok extra");
}
{ // Somebody tries it right before its time, with one result and another. The one that comes at its time is the one that was due.
  const j = play({ schedule: line("*/5 * * * *"), grace: 5, setAt: at("2026-12-21 08:18") }), dues = () => j.runs.map(run => run.dueAt && iso(run.dueAt).slice(-5));
  assert.equal(j.say(zero, at("2026-12-21 08:19")), "ok");
  assert.equal(j.say(one, at("2026-12-21 08:19") + 13_000), "failed extra");
  assert.equal(j.say(one, at("2026-12-21 08:20") + 1_000), "failed", "the same result, and yet another run");
  assert.deepEqual(dues(), [null, null, "23:20"]);
  assert.equal(j.say(one, at("2026-12-21 08:20") + 4_000), "heard", "sent twice");
  assert.equal(j.say(zero, at("2026-12-21 08:22")), "ok extra", "that time is taken");
  assert.equal(j.job.nextAt, at("2026-12-21 08:25"));
  // With a start as well.
  assert.equal(j.say(zero, at("2026-12-21 08:24")), "ok");
  assert.equal(j.say("start", at("2026-12-21 08:25")), "running");
  assert.deepEqual([j.last().deadlineAt, j.job.nextAt], [at("2026-12-21 08:30"), at("2026-12-21 08:30")]);
  assert.equal(j.say(zero, at("2026-12-21 08:26")), "ok same");
  assert.deepEqual(dues().slice(-2), [null, "23:25"]);
  // It is not looked for once its time is over, or once the next one is there.
  assert.equal(j.say(zero, at("2026-12-21 08:29")), "ok");
  assert.equal(j.say(one, at("2026-12-21 08:33")), "failed");
  assert.deepEqual(dues().slice(-2), ["23:30", "23:35"]);
}
{ // With a start it is known how long it took, and that it never ended.
  const j = play({ firstAt: 1, nextAt: at("2026-12-21 02:00") });
  assert.equal(j.say("start", at("2026-12-21 02:00")), "running");
  assert.equal(j.last().deadlineAt, at("2026-12-21 03:00"));
  assert.deepEqual(j.wait(at("2026-12-21 02:59")), []);
  assert.equal(j.say("start", at("2026-12-21 02:01")), "running same", "it began anew");
  assert.deepEqual([j.last().startedAt, j.last().deadlineAt], [at("2026-12-21 02:01"), at("2026-12-21 03:00")]);
  assert.equal(j.say(zero, at("2026-12-21 02:06")), "ok same");
  assert.deepEqual([j.last().startedAt, j.last().endedAt, j.job.nextAt], [at("2026-12-21 02:01"), at("2026-12-21 02:06"), at("2026-12-22 02:00")]);
  j.say("start", at("2026-12-22 02:00"));
  assert.deepEqual(j.wait(at("2026-12-22 03:00")), ["missed 2026-12-21T18:00"]);
  assert.equal(j.say(one, at("2026-12-22 03:30")), "failed same");
  // Without an end, the start of the next day says that the last one never came to one.
  j.say("start", at("2026-12-23 02:00"));
  assert.equal(j.say("start", at("2026-12-24 02:00")), "running");
  assert.deepEqual(j.runs.slice(-2).map(run => run.state), ["missed", "running"]);
  // One by hand has as long as any other.
  j.say(zero, at("2026-12-24 02:01"));
  assert.equal(j.say("start", at("2026-12-24 15:00")), "running extra");
  assert.deepEqual(j.wait(at("2026-12-24 16:00")), ["missed 2026-12-24T07:00"]);
}
{ // Every ten minutes, and each time is over before the next one.
  const j = play({ schedule: line("*/10 * * * *"), grace: 10, firstAt: 1, nextAt: at("2026-12-21 10:00") });
  assert.equal(j.say(zero, at("2026-12-21 10:09")), "ok");
  assert.equal(j.job.nextAt, at("2026-12-21 10:10"));
  assert.equal(j.say(zero, at("2026-12-21 10:12")), "ok");
  assert.deepEqual(j.wait(at("2026-12-21 10:30")), ["missed 2026-12-21T01:30"]);
  // After a long time without Dorack only the latest are written down.
  assert.deepEqual(j.wait(at("2026-12-22 10:05"), { since: at("2026-12-22 09:35") }), ["unknown 2026-12-22T00:30", "unknown 2026-12-22T00:40", "missed 2026-12-22T00:50", "missed 2026-12-22T01:00"]);
}
{ // So long after the last one ended.
  const j = play({ schedule: { every: "span", minutes: 360 }, grace: 60 });
  assert.equal(j.say(zero, at("2026-12-21 10:00")), "ok extra");
  assert.equal(j.job.nextAt, at("2026-12-21 16:00"));
  assert.deepEqual(j.wait(at("2026-12-21 16:59")), []);
  assert.deepEqual([j.wait(at("2026-12-21 17:00")), j.job.nextAt], [["missed 2026-12-21T08:00"], null]);
  assert.deepEqual(j.wait(at("2026-12-25 17:00")), [], "it is one problem until it ends");
  assert.equal(j.say(one, at("2026-12-25 18:00")), "failed same");
  assert.equal(j.job.nextAt, at("2026-12-26 00:00"), "also after a failure");
  assert.equal(j.say("start", at("2026-12-26 00:03")), "running");
  assert.deepEqual([j.last().dueAt, j.last().deadlineAt], [at("2026-12-26 00:00"), at("2026-12-26 01:03")]);
  assert.equal(j.say(zero, at("2026-12-26 00:50")), "ok same");
  assert.equal(j.job.nextAt, at("2026-12-26 06:50"));
}
{ // Paused: what comes is written down, and nothing is expected.
  const j = play({ firstAt: 1, paused: true });
  assert.equal(j.say(one, at("2026-12-21 02:06")), "failed extra");
  assert.deepEqual([j.job.nextAt, j.wait(at("2026-12-28 02:06"))], [null, []]);
  assert.equal(nextFrom(j.job, at("2026-12-28 12:00")), at("2026-12-29 02:00"));
}

// ── Why nothing came ──
const night = { from: at("2026-12-21 02:00"), to: at("2026-12-21 03:00") }, span = (from, to) => ({ from: at("2026-12-21 " + from), to: to && at("2026-12-21 " + to) });
for (const [expected, around] of [["missed", {}], ["missed", { cut: [span("00:00", "01:59")] }], ["cut", { cut: [span("00:00", "02:10")] }], ["cut", { cut: [span("02:50", null)] }], ["missed", { cut: [span("03:01", null)] }],
  ["unknown", { since: at("2026-12-21 02:30") }], ["unknown", { since: at("2026-12-21 02:30"), cut: [span("02:00", null)] }], ["skipped", { work: [span("01:00", null)], since: at("2026-12-21 02:30") }]])
  assert.equal(verdict(night, { since: 0, work: [], cut: [], ...around }), expected);
const held = { from: night.from, grace: 60 }, around = more => ({ since: 0, work: [], cut: [], ...more });
assert.equal(maySay(held, around({ cut: [span("01:00", null)] }), at("2026-12-22 02:00")), false, "still away");
assert.equal(maySay(held, around({ cut: [span("01:00", "09:00")] }), at("2026-12-21 09:59")), false);
assert.equal(maySay(held, around({ cut: [span("01:00", "09:00")] }), at("2026-12-21 10:00")), true, "it had an hour to make up for it");
assert.equal(maySay(held, around({ cut: [span("01:00", "09:00")], since: at("2026-12-21 09:30") }), at("2026-12-21 10:00")), false);

// ── The command for the job ──
const address = signalAddress("https://dorack.example.com", "k".repeat(26)), last = "curl -fsS -m 10 --retry 5 --retry-connrefused -o /dev/null -d '' " + address + "/$?";
assert.equal(address, "https://dorack.example.com/api/agent/job/" + "k".repeat(26));
assert.equal(signalCommand("linux", address), "; " + last, "goes behind what is there");
assert.equal(signalCommand("linux", address, "own"), "curl -fsS -m 10 -o /dev/null -d '' " + address + "/start; own; " + last, "a job does not wait for the first signal");
assert(!signalCommand("linux", address, "own").includes("%"), "crontab makes a new line of it");
const end = 'curl.exe -fsS -m 10 --retry 5 --retry-connrefused -o NUL -d 0 "' + address + '/$([int]$LASTEXITCODE)"';
assert.equal(signalCommand("windows", address), end);
assert.equal(signalCommand("windows", address, "own"), 'curl.exe -fsS -m 10 -o NUL -d 0 "' + address + '/start"; $global:LASTEXITCODE = 0\nown\n' + end, "the code of the first signal is not one of the job");

// ── What people read ──
const node = { uid: "u", id: "backup-01", name: "backup-01", tags: ["home"] }, job = { id: "j1", name: "DB 덤프", zone: SEOUL, grace: 60 }, since = at("2026-12-30 02:06");
const news = { id: "r1", node, job, problem: "failed", code: 1, dueAt: at("2026-12-30 02:00"), since, doneAt: null }, ko = { lang: "ko", baseUrl: "https://dorack.example.com" }, en = { lang: "en", baseUrl: null };
const failed = jobNotice(ko, news, since + 5_000);
assert.deepEqual([failed.tone, failed.title, failed.line, failed.brief, failed.at, failed.url], ["err", "backup-01 · 'DB 덤프' 실패", "{{time}}부터 · 종료 코드 1", "방금부터 · 종료 코드 1", since, "https://dorack.example.com/?node=backup-01&job=j1"]);
const missed = jobNotice(ko, { ...news, problem: "missed", code: null, dueAt: at("2026-12-30 04:30"), since: at("2026-12-30 05:30") });
assert.deepEqual([missed.tone, missed.title, missed.line, missed.brief], ["warn", "backup-01 · 'DB 덤프' 신호 없음", "{{time}} 예정 · 1시간 안에 완료 신호가 오지 않았습니다.", "오전 4:30 예정 · 1시간 안에 완료 신호가 오지 않았습니다."]);
const done = jobNotice(ko, { ...news, doneAt: since + 189 * MIN });
assert.deepEqual([done.tone, done.title, done.line, done.id], ["ok", "backup-01 · 'DB 덤프' 완료", "{{time}} · 실패한 지 3시간 9분 만에 완료", "r1"]);
assert.deepEqual([jobNotice(en, news, since).title, jobNotice(en, news, since).url, jobNotice(en, { ...news, code: null }, since + 5 * MIN).brief], ['backup-01 · "DB 덤프" failed', undefined, "For 5 min · Reported as failed"]);
const mail = mailMessage(failed, "ko", SEOUL, "메일");
assert.match(mail.text, /실패: 2026년 12월 30일 오전 2:06 \(GMT\+9\)\n이유: 종료 코드 1\n/);
assert.match(mailMessage(missed, "ko", SEOUL).text, /예정: 2026년 12월 30일 오전 4:30 \(GMT\+9\)\n완료 기한: 1시간\n/);
assert.deepEqual([mail.about, mailMessage(done, "ko", SEOUL).about], [{ id: "r1.failure" }, { id: "r1.recovery", of: "r1.failure" }]);
const [bad, silent, good] = [failed, missed, done].map(notice => webhookBody(notice, "ko"));
assert.deepEqual([bad.event, silent.event, good.event], ["job_failed", "job_missed", "job_recovered"]);
assert.deepEqual(bad.job, { id: "j1", name: "DB 덤프", problem: "failed", exitCode: 1, dueAt: "2026-12-29T17:00:00.000Z", graceMinutes: 60 });
assert.deepEqual([bad.reason, silent.reason, bad.disks], [{ code: "exit", text: "종료 코드 1" }, null, []]);
// A name cannot bring its own formatting, or a mention, into a chat.
const text = JSON.stringify(discordMessage([jobNotice(ko, { ...news, job: { ...job, name: "@everyone **x** " + "y".repeat(100) } })], "ko"));
assert(!text.includes("**x**") && text.includes("…"), text);
console.log("ok: when jobs are due, what their signals mean and what is said about them");
