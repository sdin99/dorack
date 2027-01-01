// Run after the api build. When somebody hears of a disk that is nearly full:
// the rule over time, then the messages. Nothing leaves this machine.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { discordMessage } from "../api/dist/notify/discord.js";
import { diskNotice } from "../api/dist/notify/disk-notice.js";
import { FORGET, GAP, hasRoom, LASTS, planDisks } from "../api/dist/notify/disk-plan.js";
import { mailMessage } from "../api/dist/notify/mail.js";
import { testNotice } from "../api/dist/notify/message.js";
import { ntfyMessage } from "../api/dist/notify/ntfy.js";
import { digestIn, lookUp, newestOf } from "../api/dist/notify/releases.js";
import { installationOf } from "../api/dist/lib/installation.js";
import { canGet, getsOf } from "../api/dist/notify/send.js";
import { sendPulse } from "../api/dist/notify/signal.js";
import { slackMessage } from "../api/dist/notify/slack.js";
import { teamsMessage } from "../api/dist/notify/teams.js";
import { telegramMessage } from "../api/dist/notify/telegram.js";
import { webhookBody } from "../api/dist/notify/webhook.js";
import { loopDone, loopStarted, loopStopped, stuckLoops } from "../api/dist/lib/loops.js";
import { leftOf, worthALook } from "../api/dist/usage/disks.js";
import { fullAt } from "../api/dist/usage/high.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, T0 = Date.UTC(2026, 8, 1);

// Plays the readings of disks as the server does, once a minute or less often.
function play(minutes, every, read) {
  let alerts = [], made = 0;
  const said = [];
  for (let m = 0; m <= minutes; m += every) {
    const now = T0 + m * MIN, reads = Object.entries(read(m) ?? {}).filter(([, one]) => one).map(([disk, [used, total = 500, fullAt = null]]) => {
      const one = { path: disk, used, total };
      return { nodeUid: "n", disk, high: worthALook(one, fullAt), said: { path: disk, system: false, used, left: leftOf(one) ?? null, fullAt } };
    });
    for (const step of planDisks(reads, alerts, now)) {
      if (step.do === "forget") alerts = alerts.filter(one => one.id !== step.id);
      if (step.do === "notice") alerts.push({ id: "a" + made++, nodeUid: "n", disk: step.read.disk, since: now, seenAt: now, openedAt: null, easedAt: null });
      if (step.do === "keep") {
        const alert = alerts.find(one => one.id === step.id);
        if (step.openedAt !== null && alert.openedAt === null) said.push([m, "low", alert.disk]);
        if (step.closedAt !== null) { said.push([m, "room", alert.disk]); alerts = alerts.filter(one => one !== alert); }
        Object.assign(alert, { since: step.since, seenAt: now, openedAt: step.openedAt, easedAt: step.easedAt });
      }
    }
  }
  return said;
}

// Ten minutes are needed, and a moment in between starts them again.
assert.deepEqual(play(60, 1, m => ({ "/d": [m >= 5 ? 96 : 80] })), [[15, "low", "/d"]]);
assert.deepEqual(play(60, 1, m => ({ "/d": [m >= 5 && m !== 12 ? 96 : 80] })), [[23, "low", "/d"]]);
assert.deepEqual(play(60, 1, m => ({ "/d": [m >= 5 && m < 14 ? 96 : 80] })), []);
// Room again, once, and only if it lasts.
assert.deepEqual(play(90, 1, m => ({ "/d": [m >= 5 && m < 40 ? 96 : 80] })), [[15, "low", "/d"], [50, "room", "/d"]]);
assert.deepEqual(play(90, 1, m => ({ "/d": [m >= 5 && m % 9 !== 0 ? 96 : 80] })), []);
assert.deepEqual(play(200, 1, m => ({ "/d": [m < 30 || m % 9 !== 0 ? 96 : 80] })), [[10, "low", "/d"]]);
// Two of a server, each at its own time.
assert.deepEqual(play(60, 1, m => ({ "/a": [96], "/b": [m >= 20 ? 97 : 10] })), [[10, "low", "/a"], [30, "low", "/b"]]);
// No reading says nothing: not that it is full, and not that there is room.
assert.deepEqual(play(300, 1, m => m < 30 ? { "/d": [96] } : m < 200 ? {} : { "/d": [96] }), [[10, "low", "/d"]]);
assert.deepEqual(play(60, 1, m => m < 5 || m >= 20 ? { "/d": [96] } : {}), [[30, "low", "/d"]], "what nobody saw does not count");
assert.deepEqual(play(60, 1, m => m === 7 ? {} : { "/d": [96] }), [[10, "low", "/d"]], "one that is missing does no harm");
assert.deepEqual(play(300, 1, m => m < 30 ? { "/d": [96] } : m < 33 ? { "/d": [80] } : m < 200 ? {} : { "/d": [80] }), [[10, "low", "/d"], [210, "room", "/d"]]);
// After a week without it, nobody waits for it any more.
const week = FORGET / MIN;
assert.deepEqual(play(week + 200, 5, m => m < 30 || m > week + 60 ? { "/d": [96] } : {}).map(([, what]) => what), ["low", "low"]);
assert.ok(GAP < LASTS);

// 88 and 93 percent, and 110 GB.
const room = (used, total, high = false) => hasRoom({ high, said: { used, left: total && total * (1 - used / 100) } });
assert.equal(room(87.9, 100), true);
assert.equal(room(88, 100), false);
assert.equal(room(92.9, 4000), true);
assert.equal(room(93, 4000), false);
assert.equal(room(92, 1000), false, "80 GB are not enough");
assert.equal(room(91, 4000, true), false, "it is expected to be full soon");
assert.equal(room(90, null), false);

// A disk that stays near its limit for a quarter is told of once, not every day.
let seed = 7;
const random = () => (seed = seed * 16807 % 2147483647) / 2147483647, noise = () => Math.sqrt(-2 * Math.log(random() || 1e-9)) * Math.cos(2 * Math.PI * random());
function quarter(shape, total) {
  seed = 7;
  const hours = [];
  let trend = null;
  return play(120 * 1440, 5, m => {
    const used = Math.min(99.9, shape(m / 1440));
    if (m % 60 === 0) {
      hours.push({ at: T0 + m * MIN, value: used });
      trend = m >= 30 * 1440 && used >= 90 ? fullAt(hours.slice(-720), T0 + m * MIN) : null;
    }
    return m >= 30 * 1440 ? { "/d": [used, total, used >= 90 ? trend : null] } : {};
  }).map(([, what]) => what).join();
}
const shapes = [
  ["a nightly backup around 95 %", d => 95 + 0.4 * Math.sin(2 * Math.PI * d) + 0.05 * noise(), 4000, "low"],
  ["logs that rotate around 90 %", d => 89.5 + 1.2 * (d % 1), 500, "low"],
  ["a large one that grows from 90 to 96 %", d => 88 + 0.09 * (d - 10), 8000, "low"],
  ["one that fills up once and is cleaned", d => d > 60 && d < 63 ? 96 : 70, 1000, "low,room"],
];
for (const [name, shape, total, expected] of shapes) assert.equal(quarter(shape, total), expected, name);

// ── What is said ──
const node = { id: "nas", uid: "u", name: "nas", tags: ["home"] }, now = Date.UTC(2026, 11, 30, 3), full = Date.UTC(2027, 0, 10, 18);
const photo = { path: "/srv/photo", system: false, used: 96.1, left: 160, fullAt: full }, backup = { path: "/srv/backup", system: false, used: 92, left: 80, fullAt: null };
const ko = { lang: "ko", baseUrl: "https://dorack.example.com" }, en = { lang: "en", baseUrl: null };
const low = diskNotice(ko, { id: "m1", node, since: now - LASTS, easedAt: null, disks: [backup, photo] }, "Asia/Seoul", now);
const back = diskNotice(ko, { id: "m1", own: "a2", node, since: now - LASTS, easedAt: now, disks: [{ ...photo, used: 84, left: 640, fullAt: null }] }, "Asia/Seoul", now);
const plain = text => text.replaceAll("\u00a0", " ");
const embed = discordMessage([low], "ko").body.embeds[0];
assert.equal(embed.title, "nas 디스크 용량 부족");
assert.equal(plain(embed.description), "/srv/photo · 96% 사용 · 160 GB 남음\n/srv/backup · 92% 사용 · 80 GB 남음\n\n/srv/photo · 2027년 1월 11일쯤 가득 찰 것으로 예상합니다.\n\n[도락에서 열기](https://dorack.example.com/monitoring?server=nas)");
assert.equal(embed.color, 0xe8a33d);
const eased = discordMessage([back], "ko").body.embeds[0];
assert.deepEqual([eased.title, plain(eased.description).split("\n")[0], eased.color], ["nas 디스크 여유 확보", "/srv/photo · 84% 사용 · 640 GB 남음", 0x2e9e5b]);
// The day is the one of the reader, and the year is only named if it is another one.
assert.match(diskNotice(en, { id: "m", node, since: now, easedAt: null, disks: [photo] }, "UTC", now).rows[0].more, /^estimated to be full around January 10, 2027$/);
assert.match(diskNotice(en, { id: "m", node, since: now, easedAt: null, disks: [{ ...photo, fullAt: Date.UTC(2026, 11, 31, 12) }] }, "UTC", now).rows[0].more, /around December 31$/);
const root = diskNotice(ko, { id: "m", node, since: now, easedAt: null, disks: [{ path: "", system: true, used: 97, left: null, fullAt: null }] }, "UTC", now);
assert.equal(telegramMessage([root], "ko").html, `🟠 <b>nas 디스크 용량 부족</b>\n시스템 디스크 · 97% 사용\n\n<a href="https://dorack.example.com/monitoring?server=nas">도락에서 열기</a>`);
// A name from the server is only ever a name.
const odd = diskNotice(ko, { id: "m", node: { ...node, name: "<b>*nas*" }, since: now, easedAt: null, disks: [{ ...backup, path: "/srv/[a](http://b)_<i>" }] }, "UTC", now);
assert.ok(!/\[a\]\(http/.test(discordMessage([odd], "ko").body.embeds[0].description));
assert.ok(!telegramMessage([odd], "ko").html.includes("<i>"));
assert.ok(!mailMessage(odd, "ko", "UTC").html.includes("<i>"));
// So many that nobody would read them all.
const many = diskNotice(en, { id: "m", node, since: now, easedAt: null, disks: Array.from({ length: 32 }, (_, i) => ({ ...photo, path: "/srv/" + i + "x".repeat(200) })) }, "UTC", now);
assert.match(discordMessage([many], "en").body.embeds[0].description, /and 22 more/);
assert.ok(discordMessage([many], "en").body.embeds[0].description.length < 4096);
assert.ok(Buffer.byteLength(JSON.stringify(teamsMessage(many, "en"))) < 28_000);
assert.ok(Buffer.byteLength(ntfyMessage({ topic: "t" }, many, "en").message) <= 4096);
const phone = ntfyMessage({ topic: "t" }, low, "ko");
assert.deepEqual([phone.tags, phone.priority, phone.click], [["orange_circle"], 3, "https://dorack.example.com/monitoring?server=nas"]);
assert.equal(plain(phone.message).split("\n").length, 3);
assert.equal(teamsMessage(low, "ko").attachments[0].content.body[0].style, "warning");
assert.ok(!JSON.stringify(teamsMessage(low, "ko")).includes("{{time}}"));
const chat = slackMessage(low, "ko").attachments[0], said = chat.blocks.map(({ text }) => [text.type, text.text.replace(/\u00a0/g, " ")]);
assert.deepEqual([chat.color, said], ["#e8a33d", [["plain_text", "/srv/photo · 96% 사용 · 160 GB 남음\n/srv/backup · 92% 사용 · 80 GB 남음"], ["plain_text", "/srv/photo · 2027년 1월 11일쯤 가득 찰 것으로 예상합니다."],
  ["mrkdwn", "<https://dorack.example.com/monitoring?server=nas|도락에서 열기>"]]]);
assert.ok(slackMessage(many, "en").attachments[0].blocks.every(({ text }) => text.text.length <= 3000));
assert.equal(slackMessage(odd, "ko").attachments[0].blocks[0].text.type, "plain_text");
const mail = mailMessage(low, "ko", "Asia/Seoul", "관리자"), over = mailMessage(back, "ko", "Asia/Seoul", "관리자");
assert.equal(mail.subject, "[도락] nas 디스크 용량 부족");
assert.ok(plain(mail.text).includes("/srv/photo: 96% 사용 · 160 GB 남음\n/srv/photo: 2027년 1월 11일쯤 가득 찰 것으로 예상합니다.\n/srv/backup: 92% 사용 · 80 GB 남음"));
assert.deepEqual([mail.about, over.about], [{ id: "m1.failure" }, { id: "a2.recovery", of: "m1.failure" }]);
const hook = webhookBody(low, "ko"), trial = webhookBody(testNotice("ko"), "ko"), eventBack = webhookBody(back, "ko");
assert.deepEqual([hook.event, eventBack.event, trial.event, hook.id, eventBack.id], ["disk_low", "disk_recovered", "test", "m1", "m1"]);
assert.deepEqual(hook.disks[1], { path: "/srv/photo", system: false, usedPercent: 96.1, freeGb: 160, fullAt: new Date(full).toISOString() });
assert.deepEqual([hook.reason, hook.recoveredAt, trial.disks], [null, null, []]);
assert.deepEqual(Object.keys(hook), Object.keys(trial));

// ── Who gets what ──
assert.deepEqual(getsOf({ kind: "discord", gets: null }), ["alerts"], "a connection from before gets what it got");
assert.deepEqual(getsOf({ kind: "mail", gets: null }), ["alerts"]);
assert.deepEqual(getsOf({ kind: "discord", gets: ["disk"] }), ["disk"]);
assert.deepEqual(getsOf({ kind: "discord", gets: ["week"] }), ["alerts"]);
assert.deepEqual(getsOf({ kind: "mail", gets: ["month", "alerts", "later"] }), ["alerts", "month"]);
assert.deepEqual([canGet("mail", "week"), canGet("discord", "week"), canGet("webhook", "disk")], [true, false, true]);

// ── The signal ──
const answers = {
  "/ok": [200, "OK"], "/kuma": [200, `{"ok":true}`], "/gone": [200, "OK (not found)"], "/kuma-gone": [404, `{"ok":false,"msg":"Monitor not found or not active."}`], "/kuma-off": [200, `{"ok": false}`],
  "/moved": [302, ""], "/error": [503, ""], "/no": [403, ""], "/often": [429, ""], "/long": [200, "x".repeat(200_000)],
};
const seen = [];
const server = createServer((request, response) => {
  seen.push([request.method, request.headers["user-agent"], request.url]);
  const [status, text] = answers[request.url.split("?")[0]];
  response.writeHead(status, status === 302 ? { location: "/ok" } : {}).end(text);
}).listen(0, "127.0.0.1");
await new Promise(done => server.once("listening", done));
const base = `http://127.0.0.1:${server.address().port}`, results = {};
for (const path of Object.keys(answers)) results[path.slice(1)] = await sendPulse(base + path + "?status=up").then(got => got.ok || got.error);
assert.deepEqual(results, { ok: true, kuma: true, gone: "absent", "kuma-gone": "absent", "kuma-off": "absent", moved: "moved", error: "server", no: "denied", often: "limited", long: true });
assert.ok(seen.every(([method, agent, url]) => method === "GET" && agent === "Dorack (https://dorack.dev)" && url.endsWith("?status=up")));
server.close();
server.closeAllConnections();
assert.deepEqual(await sendPulse(base + "/ok"), { ok: false, error: "unreachable" });

// A job that hangs, and one that is slow because it was set to be.
loopStarted("fast", 5_000, 0);
loopStarted("slow", 5 * MIN, 0);
assert.deepEqual(stuckLoops(3 * MIN), []);
assert.deepEqual(stuckLoops(4 * MIN), ["fast"]);
loopDone("fast", 4 * MIN);
assert.deepEqual(stuckLoops(6 * MIN), []);
assert.deepEqual(stuckLoops(16 * MIN), ["fast", "slow"]);
loopStopped("fast"); loopStopped("slow");
loopDone("unknown");
assert.deepEqual(stuckLoops(DAY), []);

// ── A newer version ──
const release = (tag_name, more = {}) => ({ tag_name, draft: false, prerelease: false, published_at: "2026-12-29T01:02:03Z", body: "…", ...more });
assert.deepEqual(newestOf([release("agent-v9.0.0"), release("v0.9.0"), release("v0.17.1"), release("v0.18.0", { draft: true }), release("v0.19.0", { prerelease: true }), release("v0.18.0-rc.1"), release("nightly")]),
  { version: "0.17.1", publishedAt: "2026-12-29T01:02:03.000Z" });
assert.equal(newestOf([release("v1.0.0", { published_at: null }), null, 3]), null);
assert.equal(newestOf({ message: "rate limited" }), null);
assert.equal(newestOf([release("v1.0.0", { assets: [{ name: "compose.yaml" }, { name: "dorack-release.txt" }] })]).signed, true);
for (const assets of [undefined, [], "dorack-release.txt", [null, { name: "update.sh" }]]) assert.equal("signed" in newestOf([release("v1.0.0", { assets })]), false);
const asked = [], github = createServer((request, response) => {
  asked.push(request.headers);
  if (request.url === "/v0.18.0/compose.yaml") return response.end(compose("0.18.0"));
  if (request.url.startsWith("/nowhere")) return response.writeHead(404).end();
  response.writeHead(request.url === "/limited" ? 403 : 200, { "Content-Type": "application/json" }).end(JSON.stringify(request.url === "/limited" ? { message: "rate limited" } : [release("agent-v0.5.0"), release("v0.18.0")]));
}).listen(0, "127.0.0.1");
await new Promise(done => github.once("listening", done));
const list = `http://127.0.0.1:${github.address().port}`;
const digest = "sha256:" + "a1".repeat(32), compose = version => `services:\n  dorack:\n\nx-dorack: &dorack\n  image: ghcr.io/sdin99/dorack:${version}@${digest}\n`;
assert.equal(digestIn(compose("0.18.0"), "0.18.0"), digest);
assert.equal(digestIn(compose("0.17.1"), "0.18.0"), undefined, "the image of another version");
assert.equal(digestIn("  image: ghcr.io/sdin99/dorack:0.18.0\n", "0.18.0"), undefined);
assert.deepEqual(await lookUp(false, list + "/releases", list), { version: "0.18.0", publishedAt: "2026-12-29T01:02:03.000Z" });
assert.equal(asked.length, 1, "only Kubernetes needs the second request");
assert.equal((await lookUp(true, list + "/releases", list)).digest, digest);
assert.equal((await lookUp(true, list + "/releases", list + "/nowhere")).digest, undefined);
await assert.rejects(lookUp(false, list + "/limited"), /status 403/);
assert.equal(installationOf({ KUBERNETES_SERVICE_HOST: "192.0.2.1", DORACK_ENV_FILE: "stack.env" }, "6.8.0-generic"), "kubernetes");
assert.equal(installationOf({ DORACK_ENV_FILE: "stack.env" }, "6.8.0-generic"), "portainer");
assert.deepEqual(["6.8.0-generic", "6.6.87.2-microsoft-standard-WSL2", "6.10.14-linuxkit"].map(kernel => installationOf({}, kernel)), ["compose", "windows", "mac"]);
// Nothing about this installation goes along.
for (const headers of asked) {
  assert.deepEqual(Object.keys(headers).filter(name => !["host", "connection", "accept-language", "sec-fetch-mode", "accept-encoding"].includes(name)).sort(), ["accept", "user-agent"]);
  assert.equal(headers["user-agent"], "Dorack (https://dorack.dev)");
}
github.close();
github.closeAllConnections();
console.log("disk alerts, signal and version: ok");
