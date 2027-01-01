// Run after the api build. Plays failures over time and checks what is said
// about them, then how each messenger gets it. Nothing leaves this machine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { discordMessage, discordWebhook, sendDiscord } from "../api/dist/notify/discord.js";
import { mailAccount, mailAddress, mailMessage, mailPlace, mailProblem, readAccount, readPlace, sendMail } from "../api/dist/notify/mail.js";
import { concerns, duration, noticeOf, quietNotice, reasonFor, testNotice } from "../api/dist/notify/message.js";
import { accessToken, ntfyMessage, readNtfy, sendNtfy, topicName } from "../api/dist/notify/ntfy.js";
import { CHECKOUT, overlayLinks, overlayOf, workflowFor } from "../api/dist/notify/overlay.js";
import { plan } from "../api/dist/notify/plan.js";
import { programName } from "../api/dist/notify/programs.js";
import { botToken, chatId, chatOf, findChat, readBot, readChat, readTarget, sendTelegram, telegramMessage, wordsOf } from "../api/dist/notify/telegram.js";
import { isKind, webAddress } from "../api/dist/notify/send.js";
import { sendSlack, slackMessage, slackWebhook } from "../api/dist/notify/slack.js";
import { sendTeams, teamsMessage, teamsWebhook } from "../api/dist/notify/teams.js";
import { headerName, headerValue, readWebhook, sendWebhook, webhookBody, webhookUrl } from "../api/dist/notify/webhook.js";

const S = 1000, TICK = 5 * S;
const places = [["pve-01"], ["pve-02"], ["nas-01"], ["media-vm", "pve-01"], ["immich", "media-vm"], ["jellyfin", "media-vm"], ["db-vm", "pve-01"],
  ["web-vm", "pve-02"], ["nextcloud", "web-vm"], ["box"], ["app-1", "box"], ["app-2", "box"]];
const links = [["nextcloud", "db-vm", "depends"], ["immich", "nas-01", "mounts"], ["jellyfin", "nas-01", "mounts"]]
  .map(([sourceId, targetId, type], i) => ({ id: "edge-" + i, sourceId, targetId, type }));
const DOCKER = "Docker does not answer";

// `script` says when a check changes: [seconds, "node" or "node#program", state].
// Every step is saved the way the server does it, and looked at again.
function play(script, seconds) {
  const checks = {}, unsure = new Set(), alerts = [], outages = [], said = [];
  for (const [id] of places) checks[id] = "ok";
  checks["db-vm#postgresql"] = "ok";
  let made = 0;
  const known = key => key.split("#").concat("infra").slice(0, 2);
  const nodes = () => Object.fromEntries(places.map(([id, parentId = null]) => {
    const own = Object.entries(checks).filter(([key]) => known(key)[0] === id);
    const docker = checks[id] === "err:docker";
    return [id, { id, uid: "uid-" + id, parentId, currentHealth: { primary: "infra",
      checks: Object.fromEntries(own.map(([key, state]) => [known(key)[1], { status: state.split(":")[0], validForMs: 60 * S }])) },
    meta: id.startsWith("app-") ? { probe: { type: "system", transport: "container", hostUid: "uid-box", container: id },
      observed: { health: { message: docker ? DOCKER : "container stopped" } } }
      : id === "db-vm" ? { softwareSettings: { postgresql: { edgeIds: ["edge-0"] } } } : {} }];
  }));
  const name = alert => alert.nodeUid.slice(4) + (alert.checkKey === "infra" ? "" : "#" + alert.checkKey);
  for (let now = 0; now <= seconds * S; now += TICK) {
    for (const [at, key, state] of script) if (at * S > now - TICK && at * S <= now) {
      if (state === "unsure" || state === "sure") { unsure[state === "unsure" ? "add" : "delete"](key); continue; }
      const [node, checkKey] = known(key), open = alerts.find(a => name(a) === key && a.closedAt === null);
      if (state === "removed") { if (open) Object.assign(open, { closedAt: at * S, ended: true }); delete checks[key]; continue; }
      checks[key] = state;
      if (state.startsWith("err") && !open) alerts.push({ id: "a" + alerts.length, nodeUid: "uid-" + node, checkKey, since: at * S, closedAt: null, ended: false, outageId: null });
      if (state === "ok" && open) open.closedAt = at * S;
    }
    const live = () => outages.filter(o => !o.closed);
    const look = () => plan({ nodes: nodes(), edges: links, unsure: [...unsure], now, outages: live(),
      alerts: alerts.filter(a => a.closedAt === null || live().some(o => o.id === a.outageId)) });
    const names = ids => ids.map(id => name(alerts.find(a => a.id === id)));
    const move = (ids, outage) => { for (const id of ids) alerts.find(a => a.id === id).outageId = outage; };
    const merge = (ids, outage) => { for (const id of ids) {
      for (const a of alerts) if (a.outageId === id) a.outageId = outage;
      outages.splice(outages.findIndex(o => o.id === id), 1);
    } };
    for (const step of look()) {
      const outage = outages.find(o => o.id === step.outage);
      if (step.do === "recovering") outage.recoveredAt = step.at;
      if (step.do === "join") { move(step.alerts, outage.id); merge(step.merged, outage.id); }
      if (step.do === "open") {
        const id = "o" + made++, cause = step.cause.nodeUid.slice(4) + (step.cause.checkKey === "infra" ? "" : "#" + step.cause.checkKey);
        assert.ok(!live().some(o => o.nodeUid === step.cause.nodeUid && o.checkKey === step.cause.checkKey), "two outages of " + cause);
        outages.push({ id, nodeUid: step.cause.nodeUid, checkKey: step.cause.checkKey, recoveredAt: null, closed: false, cause });
        if (!step.told) said.push(`${now / S} ${cause} down` + list(" with", names(step.alerts).filter(one => one !== cause)));
        move(step.alerts, id); merge(step.merged, id);
      }
      if (step.do === "close") {
        outage.closed = true;
        if (!step.quiet) said.push(`${now / S} ${outage.cause} back` + list(" with", names(step.recovered).filter(one => one !== outage.cause)) + list(", not", names(step.remaining)));
      }
    }
    // Saved once, there is nothing left to do. A restart would find the same.
    assert.deepEqual(look(), [], "not settled at " + now / S);
  }
  return said;
}
const list = (word, names) => names.length ? word + " " + [...new Set(names)].sort().join(" ") : "";
const at = (second, keys, state) => keys.map(key => [second, key, state]);
const host = ["pve-01", "media-vm", "immich", "jellyfin", "db-vm", "db-vm#postgresql", "nextcloud"];

// A host stops, and everything comes back with it.
const down = [[2, "immich", "err"], [5, "media-vm", "err"], [12, "jellyfin", "err"], [14, "db-vm", "err"], [14, "db-vm#postgresql", "err"], [25, "nextcloud", "err"], [31, "pve-01", "err"]];
assert.deepEqual(play([...down, ...at(700, host, "ok")], 1000),
  ["65 pve-01 down with db-vm db-vm#postgresql immich jellyfin media-vm nextcloud", "760 pve-01 back with db-vm db-vm#postgresql immich jellyfin media-vm nextcloud"]);
// Machines start later than their host. One of them does not.
assert.deepEqual(play([...down, [700, "pve-01", "ok"], ...at(760, host.slice(1, -1), "ok"), [2000, "nextcloud", "ok"]], 2200),
  ["65 pve-01 down with db-vm db-vm#postgresql immich jellyfin media-vm nextcloud",
    "880 pve-01 back with db-vm db-vm#postgresql immich jellyfin media-vm, not nextcloud", "2060 nextcloud back"]);
// Back within a minute, or down again before the minute is over.
assert.deepEqual(play([[1, "nas-01", "err"], [45, "nas-01", "ok"]], 300), []);
assert.deepEqual(play([[1, "nas-01", "err"], [100, "nas-01", "ok"], [130, "nas-01", "err"], [400, "nas-01", "ok"]], 600), ["65 nas-01 down", "460 nas-01 back"]);
assert.deepEqual(play([...down, [200, "immich", "ok"], [260, "immich", "err"], ...at(400, host, "ok")], 600).length, 2);
// A machine that fails later has failed by itself.
assert.deepEqual(play([[1, "pve-01", "err"], [1500, "media-vm", "err"]], 1800), ["65 pve-01 down", "1560 media-vm down"]);
// But soon after its host, it belongs to it.
assert.deepEqual(play([[1, "pve-01", "err"], [150, "media-vm", "err"], ...at(300, ["pve-01", "media-vm"], "ok")], 500), ["65 pve-01 down", "360 pve-01 back with media-vm"]);
// Only the database stops, and what the connection says uses it.
assert.deepEqual(play([...at(1, ["db-vm#postgresql", "nextcloud"], "err")], 100), ["65 db-vm#postgresql down with nextcloud"]);
// The agent of the host is late. Its machines wait for the answer.
const late = [[1, "immich", "err"], [1, "media-vm", "err"], [10, "pve-01", "unsure"]];
assert.deepEqual(play([...late, [70, "pve-01", "sure"], [70, "pve-01", "err"]], 200), ["70 pve-01 down with immich media-vm"]);
assert.deepEqual(play([...late, [70, "pve-01", "sure"]], 200), ["70 media-vm down with immich"]);
assert.deepEqual(play(late, 400), ["245 media-vm down with immich"]);
// The host is noticed after a message about its machine. One message ends both.
assert.deepEqual(play([[1, "immich", "err"], [70, "pve-01", "err"], [75, "media-vm", "err"], ...at(300, host, "ok")], 500),
  ["65 immich down", "130 pve-01 down with immich media-vm", "360 pve-01 back with immich media-vm"]);
// Two that have nothing to do with each other.
assert.deepEqual(play([[1, "nas-01", "err"], [20, "web-vm", "err"]], 100), ["65 nas-01 down", "80 web-vm down"]);
// Docker itself has no check. Its containers tell.
assert.deepEqual(play([...at(1, ["app-1", "app-2"], "err:docker"), ...at(200, ["app-1", "app-2"], "ok")], 400), ["65 box#docker down with app-1 app-2", "260 box#docker back with app-1 app-2"]);
assert.deepEqual(play([...at(1, ["app-1", "app-2"], "err:docker"), [200, "app-1", "ok"], [200, "app-2", "err"], [900, "app-2", "ok"]], 1100),
  ["65 box#docker down with app-1 app-2", "380 box#docker back with app-1, not app-2", "960 app-2 back"]);
// In maintenance nobody looks, so there is nothing to say until someone does.
assert.deepEqual(play([[1, "nas-01", "err"], [30, "nas-01", "maintenance"]], 900), []);
assert.deepEqual(play([[1, "nas-01", "err"], [100, "nas-01", "maintenance"], [900, "nas-01", "ok"]], 1000), ["65 nas-01 down", "960 nas-01 back"]);
// Whoever removes a check knows.
assert.deepEqual(play([[1, "nas-01", "err"], [100, "nas-01", "removed"]], 400), ["65 nas-01 down"]);
assert.deepEqual(play([[1, "pve-01", "err"], [1, "media-vm", "err"], [100, "pve-01", "removed"], [300, "media-vm", "ok"]], 500), ["65 pve-01 down with media-vm", "360 media-vm back"]);

// ── words ──
const node = (name, more = {}) => ({ uid: name, name, tags: [], ...more });
const opened = { cause: { id: "pve 01", ...node("pve-01", { tags: ["core"] }) }, since: 1_766_640_120_000, reason: reasonFor("agent signal lost"),
  others: [node("media-vm"), node("db-vm", { tags: ["db"] }), node("db-vm", { tags: ["db"], program: "PostgreSQL" }), node("pve-01", { program: "Proxmox VE" })],
  runbooks: [{ id: "host-down", title: "서버가 응답하지 않을 때" }] };
const ko = { lang: "ko", tags: null, baseUrl: "https://dorack.example.com" };
const text = message => message.body.embeds.map(e => e.title + "\n" + e.description).join("\n---\n");
assert.equal(text(discordMessage([noticeOf(ko, "o1", opened)], "ko")), `pve-01 연결 끊김
<t:1766640120:f>부터 · 에이전트 연결 끊김

**함께 실패한 노드 2개**
media-vm, db-vm

**런북**
[서버가 응답하지 않을 때](https://dorack.example.com/runbooks/host-down)

[도락에서 열기](https://dorack.example.com/?node=pve%2001)`);
const closed = { recovered: [node("media-vm")], remaining: [node("db-vm", { tags: ["db"] })] };
assert.equal(text(discordMessage([noticeOf({ ...ko, lang: "en", baseUrl: null }, "o1", opened, { closed, at: opened.since + 65 * 60_000 })], "en")), `pve-01 reconnected
<t:1766644020:f> · Disconnected for 1 h 5 min

**Also recovered: 1 node**
media-vm

**Not recovered yet: 1 node**
db-vm`);
assert.deepEqual([30, 60, 720, 3600, 90_000, 266_400].map(s => duration(s * S, "ko")), ["1분 미만", "1분", "12분", "1시간", "1일 1시간", "3일 2시간"]);
assert.deepEqual([30, 90_000].map(s => duration(s * S, "ja")), ["1分未満", "1日1時間"]);
assert.deepEqual([30, 90_000].map(s => duration(s * S, "zh-CN")), ["不到 1 分钟", "1 天 1 小时"]);
assert.deepEqual([30, 90_000].map(s => duration(s * S, "de")), ["weniger als 1 min", "1 d 1 h"]);
// A channel for some tags hears of an outage when one of them is in it, and names only those.
assert.deepEqual([["db"], ["core"], ["web"], null].map(tags => concerns({ tags }, opened)), [true, true, false, true]);
// A newer version may have saved a language that this one does not have.
assert.deepEqual(noticeOf({ ...ko, lang: "xx" }, "o1", opened), noticeOf({ ...ko, lang: "en" }, "o1", opened));
assert.deepEqual(noticeOf({ ...ko, tags: ["db"] }, "o1", opened).lists.map(l => l.names), [["db-vm"]]);
assert.deepEqual(noticeOf({ ...ko, tags: ["core"] }, "o1", opened).lists, []);

// Nothing that a check quotes may leave.
for (const [message, words] of [["connect ECONNREFUSED 192.0.2.10:5432", { name: "refused" }], ["HTTP 503", { name: "http", value: "503" }],
  ["getaddrinfo ENOTFOUND nas.example.com", { name: "name" }], ["0/3 pods ready · jobs: 1 failed", { name: "ready", value: "0/3" }],
  ["container stopped (exit 137)", { name: "containerExited", value: "137" }], ["last run failed (2026-12-24T03:00:00Z)", { name: "cronFailed" }],
  ["no endpoints — owned by Cluster/pg-main, which decides", null], ["something with 192.0.2.10 in it", null], [undefined, null]]) {
  assert.deepEqual(reasonFor(message), words, String(message));
}
const web = readFileSync(new URL("../web/src/features/lab/node-detail-schema.ts", import.meta.url), "utf8");
const catalog = web.slice(web.indexOf("export const SOFTWARE")).matchAll(/^  "?([a-z0-9-]+)"?: \{\n(?: {4}\/\/.*\n)*    name: "([^"]+)"/gm);
let programs = 0;
for (const [, id, name] of catalog) { programs++; assert.equal(programName(id), name); }
assert.ok(programs >= 28, `only ${programs} programs were found`);

// ── Discord ──
const token = "A".repeat(40) + "-_" + "b".repeat(26), hook = `https://discord.com/api/v10/webhooks/123456789012345678/${token}`;
for (const same of [hook, ` ${hook}/ `, hook.replace("/v10", ""), hook.replace("discord.com", "ptb.discord.com"), hook.replace("discord.com", "discordapp.com")]) assert.equal(discordWebhook(same), hook);
assert.equal(discordWebhook(hook + "?thread_id=123456789012345679&wait=true"), hook + "?thread_id=123456789012345679");
for (const wrong of [null, "", "x", hook.replace("https", "http"), hook.replace("discord.com", "discord.com.example.com"), hook.replace("discord.com", "example.com"),
  hook.replace("discord.com", "discord.com:8443"), hook.replace("discord.com", "a:b@discord.com"), hook + "/slack", hook + "?thread_id=x",
  "https://discord.com/channels/1/2", hook.replace(token, "../../users")]) assert.equal(discordWebhook(wrong), null, String(wrong));

const hostile = discordMessage([noticeOf(ko, "o1", { ...opened, cause: { ...opened.cause, name: "@everyone [x](https://example.com)\n# **big**" } })], "ko");
assert.deepEqual(hostile.body.allowed_mentions, { parse: [] });
assert.equal(hostile.body.embeds[0].title, "\\@everyone \\[x\\]\\(https\\://example.com\\) \\# \\*\\*big\\*\\* 연결 끊김");
// Discord refuses a message that is too long. The rest goes with the next one.
const crowd = Array.from({ length: 400 }, (_, i) => node(`node-${i}-${"x".repeat(90)}`));
const many = Array.from({ length: 30 }, () => noticeOf(ko, "o1", { ...opened, others: crowd }));
const big = discordMessage(many, "ko");
assert.ok(big.count >= 4 && big.count <= 10);
assert.ok(big.body.embeds.reduce((n, e) => n + e.title.length + e.description.length, 0) <= 6000);
assert.match(big.body.embeds[0].description, /함께 실패한 노드 400개\*\*\n.*, 외 39\d개\n/);
assert.equal(discordMessage(many.slice(0, 1).concat(Array(14).fill(testNotice("ko"))), "ko").count, 10);

const real = globalThis.fetch, calls = [];
const answer = (status, body, headers) => { globalThis.fetch = async (url, options) => { calls.push([String(url), options]); return new Response(body && JSON.stringify(body), { status, headers }); }; };
for (const [status, body, wanted, headers] of [[200, { id: "1" }, { ok: true }], [404, { code: 10015 }, { ok: false, error: "gone" }], [401, { code: 50027 }, { ok: false, error: "gone" }],
  [400, { code: 220001 }, { ok: false, error: "forum" }], [400, { code: 50035 }, { ok: false, error: "rejected" }], [502, null, { ok: false, error: "server" }],
  [429, { retry_after: 1.25 }, { ok: false, error: "limited", retryAfterMs: 1250 }], [429, null, { ok: false, error: "limited", retryAfterMs: 7000 }, { "Retry-After": "7" }]]) {
  answer(status, body, headers);
  assert.deepEqual(await sendDiscord(hook + "?thread_id=123456789012345679", big.body), wanted);
}
assert.equal(calls[0][0], hook + "?thread_id=123456789012345679&wait=true");
assert.equal(calls[0][1].redirect, "manual");
assert.match(calls[0][1].headers["User-Agent"], /^DiscordBot \(https:\/\/\S+, \S+\)$/);
globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
assert.deepEqual(await sendDiscord(hook, {}), { ok: false, error: "unreachable" });
globalThis.fetch = async () => { throw new DOMException("late", "TimeoutError"); };
assert.deepEqual(await sendDiscord(hook, {}), { ok: false, error: "timeout" });

// ── Telegram ──
const bot = "123456789:" + "e2eExampleOnly_".repeat(2) + "00000", home = { id: -1001234567890, title: "홈랩 알림방", type: "group" };
for (const [value, wanted] of [[bot, bot], [` ${bot}\n`, bot], ["", null], [undefined, null], ["123:x", null], [bot + "/../x", null], ["bot" + bot, null]]) assert.equal(botToken(value), wanted, String(value));
for (const [value, wanted] of [["-1001234567890", -1001234567890], [" 42 ", 42], ["@homelab_alerts", "@homelab_alerts"], ["homelab", null], ["0", null], ["1.5", null], ["@a b", null], [7, null]]) assert.equal(chatId(value), wanted, String(value));
assert.deepEqual(chatOf({ id: 42 }), { id: 42, title: "42", type: "private" });
assert.deepEqual(chatOf({ ...home, title: " 홈랩\n알림방 ", more: 1 }), home);
for (const wrong of [null, "x", {}, { id: "42" }, { id: 0 }, { id: 1.5 }, { id: 2 ** 60 }]) assert.equal(chatOf(wrong), null);
assert.deepEqual(readTarget(JSON.stringify({ token: bot, chat: home })), { token: bot, chat: home });
for (const wrong of ["", hook, "null", JSON.stringify({ token: bot }), JSON.stringify({ token: "x", chat: home })]) assert.equal(readTarget(wrong), null);

assert.equal(telegramMessage([noticeOf(ko, "o1", opened)], "ko").html, `🔴 <b>pve-01 연결 끊김</b>
<tg-time unix="1766640120" format="Dt">2025년 12월 25일 05:22 UTC</tg-time>부터 · 에이전트 연결 끊김

<b>함께 실패한 노드 2개</b>
media-vm, db-vm

<b>런북</b>
<a href="https://dorack.example.com/runbooks/host-down">서버가 응답하지 않을 때</a>

<a href="https://dorack.example.com/?node=pve%2001">도락에서 열기</a>`);
assert.equal(telegramMessage([noticeOf({ ...ko, lang: "en", baseUrl: null }, "o1", opened, { closed, at: opened.since + 65 * 60_000 })], "en").html, `🟢 <b>pve-01 reconnected</b>
<tg-time unix="1766644020" format="Dt">December 25, 2025 at 06:27 UTC</tg-time> · Disconnected for 1 h 5 min

<b>Also recovered: 1 node</b>
media-vm

<b>Not recovered yet: 1 node</b>
db-vm`);
assert.equal(telegramMessage([testNotice("ko")], "ko").html, "<b>테스트 알림</b>\n알림을 이곳으로 보냅니다.");
const odd = telegramMessage([noticeOf(ko, "o1", { ...opened, cause: { ...opened.cause, name: '</b><a href="https://example.com">x</a> & {{time}}' } })], "ko").html;
assert.ok(odd.startsWith("🔴 <b>&lt;/b&gt;&lt;a href=&quot;https://example.com&quot;&gt;x&lt;/a&gt; &amp; {{time}} 연결 끊김</b>\n<tg-time"), odd.slice(0, 200));
assert.ok(wordsOf(odd).startsWith('🔴 </b><a href="https://example.com">x</a> & {{time}} 연결 끊김\n2025년'));
// Telegram refuses more than 4096 characters. The rest goes with the next one.
const long = telegramMessage(many, "ko");
assert.ok(long.count >= 2 && long.count <= 5 && wordsOf(long.html).length <= 4096);
assert.equal(telegramMessage(Array(9).fill(testNotice("ko")), "ko").count, 5);

const bodies = () => calls.map(([url, options]) => [url.replace("https://api.telegram.org/bot" + bot, ""), JSON.parse(options.body)]);
const replies = (...list) => { calls.length = 0; globalThis.fetch = async (url, options) => { calls.push([String(url), options]); const [status, body] = list.length > 1 ? list.shift() : list[0]; return new Response(JSON.stringify(body), { status }); }; };
const fine = [200, { ok: true, result: {} }], target = { token: bot, chat: home };
const refuse = (status, description, parameters) => [status, { ok: false, error_code: status, description, parameters }];
for (const [reply, error] of [[refuse(401, "Unauthorized"), "token"], [refuse(404, "Not Found"), "token"], [refuse(403, "Forbidden: bot was blocked by the user"), "blocked"],
  [refuse(400, "Bad Request: chat not found"), "chat"], [refuse(400, "Bad Request: not enough rights to send text messages to the chat"), "blocked"],
  [refuse(400, "Bad Request: message is too long"), "rejected"], [refuse(409, "Conflict"), "busy"], [refuse(502, "Bad Gateway"), "server"]]) {
  replies(reply);
  assert.deepEqual(await sendTelegram(target, "x"), { ok: false, error, retryAfterMs: undefined });
}
replies(refuse(429, "Too Many Requests: retry after 35", { retry_after: 35 }));
assert.deepEqual(await sendTelegram(target, "x"), { ok: false, error: "limited", retryAfterMs: 35_000 });
replies(fine);
assert.deepEqual(await sendTelegram(target, "<b>x</b>"), { ok: true });
assert.deepEqual(bodies(), [["/sendMessage", { chat_id: home.id, link_preview_options: { is_disabled: true }, text: "<b>x</b>", parse_mode: "HTML" }]]);
assert.equal(calls[0][1].redirect, "manual");
// A group that became a supergroup, and a layout that Telegram does not take.
replies(refuse(400, "Bad Request: group chat was upgraded to a supergroup chat", { migrate_to_chat_id: -1009876543210 }), fine);
assert.deepEqual(readTarget((await sendTelegram(target, "x")).secret), { token: bot, chat: { ...home, id: -1009876543210 } });
assert.deepEqual(bodies().map(([, body]) => body.chat_id), [home.id, -1009876543210]);
replies(refuse(400, "Bad Request: can't parse entities"), fine);
assert.deepEqual(await sendTelegram(target, "<b>a &amp; b</b>"), { ok: true });
assert.deepEqual(bodies().map(([, body]) => [body.text, body.parse_mode]), [["<b>a &amp; b</b>", "HTML"], ["a & b", undefined]]);

replies([200, { ok: true, result: { id: 1, is_bot: true, username: "example_homelab_bot" } }]);
assert.deepEqual(await readBot(bot), { ok: true, username: "example_homelab_bot" });
const update = (id, text, chat) => ({ update_id: id, message: { text, chat } }), me = { id: 42, type: "private", first_name: "Ada", last_name: "Kim" };
const secretCode = "abcdefgh_ABCDEFGH-12345";
const look = async list => { replies([200, { ok: true, result: list }]); return (await findChat(bot, secretCode)).chat; };
assert.equal(await look([]), null);
assert.equal(await look([update(1, "/start", me), update(2, "/start " + secretCode + "x", me), { update_id: 3 }]), null);
assert.deepEqual(await look([update(1, "/start", me), update(2, "/start " + secretCode, me)]), { id: 42, title: "Ada Kim", type: "private" });
assert.deepEqual(await look([update(1, "/start@example_homelab_bot " + secretCode, { id: home.id, type: "supergroup", title: home.title })]), home);
// Asking does not throw away what others may still want to read, unless there is a long backlog.
assert.equal(bodies()[0][1].offset, undefined);
replies([200, { ok: true, result: Array.from({ length: 100 }, (_, i) => update(i + 1, "x", me)) }], [200, { ok: true, result: [update(101, "/start " + secretCode, me)] }]);
assert.equal((await findChat(bot, secretCode)).chat.id, 42);
assert.deepEqual(bodies().map(([, body]) => body.offset), [undefined, 101]);
replies([200, { ok: true, result: { id: -1005, type: "channel", title: "Alerts" } }]);
assert.deepEqual(await readChat(bot, "@alerts"), { ok: true, chat: { id: -1005, title: "Alerts", type: "channel" } });

// ── ntfy ──
for (const [value, wanted] of [["discord", true], ["webhook", true], ["pigeon", false], ["constructor", false], [null, false]]) assert.equal(isKind(value), wanted, String(value));
for (const [value, wanted] of [["https://ntfy.sh", "https://ntfy.sh"], [" http://192.0.2.7:8080/ ", "http://192.0.2.7:8080"], ["ntfy.sh", null], ["https://ntfy.sh/topic", null], ["https://a:b@ntfy.sh", null], ["ftp://ntfy.sh", null], [null, null]]) assert.equal(webAddress(value), wanted, String(value));
for (const [value, wanted] of [["dorack-k7Qm2xVt", "dorack-k7Qm2xVt"], [" a_b ", "a_b"], ["", null], ["a/b", null], ["a".repeat(65), null], ["가", null]]) assert.equal(topicName(value), wanted, String(value));
for (const [value, wanted] of [["tk_example", "tk_example"], ["", null], ["a b", null], ["a\r\nX: y", null], [null, null]]) assert.equal(accessToken(value), wanted, String(value));
const phone = { server: "https://ntfy.sh", topic: "dorack-k7Qm2xVt" };
assert.deepEqual(readNtfy(JSON.stringify(phone)), phone);
assert.deepEqual(readNtfy(JSON.stringify({ ...phone, token: "tk_example" })), { ...phone, token: "tk_example" });
for (const wrong of ["", hook, "null", JSON.stringify({ server: phone.server }), JSON.stringify({ ...phone, token: "a b" })]) assert.equal(readNtfy(wrong), null);

const later = opened.since + 125_000, done = { closed, at: opened.since + 65 * 60_000 }, english = { ...ko, lang: "en", baseUrl: null };
assert.deepEqual(ntfyMessage(phone, noticeOf(ko, "o1", opened, undefined, later), "ko"), { topic: phone.topic, title: "pve-01 연결 끊김",
  message: "2분 전부터 · 에이전트 연결 끊김\n함께 실패한 노드 2개: media-vm, db-vm", tags: ["red_circle"], priority: 4, click: "https://dorack.example.com/?node=pve%2001",
  actions: [{ action: "view", label: "도락에서 열기", url: "https://dorack.example.com/?node=pve%2001" }, { action: "view", label: "서버가 응답하지 않을 때", url: "https://dorack.example.com/runbooks/host-down" }] });
assert.deepEqual(ntfyMessage(phone, noticeOf(english, "o1", opened, undefined, later), "en"), { topic: phone.topic, title: "pve-01 lost connection",
  message: "For 2 min · Agent signal lost\nFailed along with it: 2 nodes: media-vm, db-vm\nRunbooks: 서버가 응답하지 않을 때", tags: ["red_circle"], priority: 4 });
assert.deepEqual(ntfyMessage(phone, noticeOf(english, "o1", opened, done), "en"), { topic: phone.topic, title: "pve-01 reconnected",
  message: "Disconnected for 1 h 5 min\nAlso recovered: 1 node: media-vm\nNot recovered yet: 1 node: db-vm", tags: ["green_circle"], priority: 3 });
assert.equal(noticeOf(ko, "o1", opened, undefined, opened.since + 5 * S).brief, "방금부터 · 에이전트 연결 끊김");
// Somebody may have switched off a host that is silent. A check that got an answer, or none, failed for certain.
{
  const broken = { ...opened, reason: reasonFor("HTTP 503") }, [first, last] = [noticeOf(ko, "o1", broken, undefined, later), noticeOf(ko, "o1", broken, done)];
  assert.deepEqual([first.title, last.title, last.brief], ["pve-01 장애", "pve-01 복구", "장애 시간 1시간 5분"]);
  const again = noticeOf(ko, "o1", opened, done);
  assert.deepEqual([again.title, again.brief], ["pve-01 연결 복구", "끊긴 시간 1시간 5분"]);
  assert.deepEqual([noticeOf(english, "o1", broken).title, noticeOf(english, "o1", broken, done).brief], ["pve-01 is down", "Down for 1 h 5 min"]);
  assert.match(mailMessage(last, "ko", "UTC").text, /^장애 시간: 1시간 5분$/m);
  assert.match(mailMessage(again, "ko", "UTC").text, /^끊긴 시간: 1시간 5분$/m);
}
// Three buttons at most, and what has none is named.
const helped = ntfyMessage(phone, noticeOf(ko, "o1", { ...opened, runbooks: ["하나", "둘", "셋"].map(title => ({ id: title, title })) }, undefined, later), "ko");
assert.deepEqual(helped.actions.map(({ label }) => label), ["도락에서 열기", "하나", "둘"]);
assert.ok(helped.message.endsWith("\n런북: 셋"));
// ntfy makes a file of anything that is longer.
const korean = Array.from({ length: 400 }, (_, i) => node("노드-" + i + "가".repeat(50)));
for (const others of [crowd, korean]) {
  const { message } = ntfyMessage(phone, noticeOf({ ...ko, baseUrl: null }, "o1", { ...opened, others, runbooks: Array(3).fill({ id: "x", title: "가".repeat(200) }) }, undefined, later), "ko");
  assert.ok(Buffer.byteLength(message) <= 4096 && /외 39\d개\n런북: /.test(message), message.slice(0, 200));
}

const reply = (status, body, headers) => { calls.length = 0; globalThis.fetch = async (url, options) => { calls.push([String(url), options]); return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers }); }; };
const taken = { id: "xE73Iyuabi", time: 1, event: "message", topic: phone.topic };
for (const [status, body, wanted, headers] of [[200, taken, { ok: true }], [200, "<html>", { ok: false, error: "stranger" }], [200, { ok: true }, { ok: false, error: "stranger" }], [404, "x", { ok: false, error: "stranger" }],
  [401, { code: 40101 }, { ok: false, error: "denied" }], [403, { code: 40301 }, { ok: false, error: "denied" }], [400, { code: 40024 }, { ok: false, error: "rejected" }], [502, "x", { ok: false, error: "server" }],
  [301, "", { ok: false, error: "moved" }, { Location: "https://example.com" }], [429, { code: 42908 }, { ok: false, error: "limited", retryAfterMs: undefined }], [429, {}, { ok: false, error: "limited", retryAfterMs: 5000 }, { "Retry-After": "5" }]]) {
  reply(status, body, headers);
  assert.deepEqual(await sendNtfy(phone, { topic: phone.topic }), wanted, String(status));
  assert.equal(calls.length, 1);
}
assert.deepEqual([calls[0][0], calls[0][1].headers.Authorization], ["https://ntfy.sh/", undefined]);
reply(200, taken);
await sendNtfy({ ...phone, token: "tk_example" }, {});
assert.equal(calls[0][1].headers.Authorization, "Bearer tk_example");

// ── The repository that a cluster is deployed from ──
{
  const wanted = { repo: "example/cluster", path: "apps/dorack" };
  for (const repo of ["example/cluster", " https://github.com/example/cluster ", "https://github.com/example/cluster.git", "https://github.com/example/cluster/", "github.com/example/cluster", "git@github.com:example/cluster.git"])
    assert.deepEqual(overlayOf(repo, "apps/dorack"), wanted, repo);
  for (const path of ["apps/dorack", " /apps/dorack/ ", "./apps/dorack"]) assert.deepEqual(overlayOf("example/cluster", path), wanted, path);
  for (const path of ["", ".", "/", "./"]) assert.deepEqual(overlayOf("example/cluster", path), { repo: "example/cluster", path: "" }, path);
  for (const wrong of [null, "", "example", "https://gitlab.com/example/cluster", "https://github.com/example/cluster/tree/main", "https://github.com.example.com/a/b", "example/..", "-a/b", "a/b c", "a/b\nc"]) assert.equal(overlayOf(wrong, ""), "repo", String(wrong));
  for (const wrong of [null, "..", "a/../b", "a//b", "a b", 'a"', "a\nb", "-a", "${{ x }}", "a".repeat(201)]) assert.equal(overlayOf("example/cluster", wrong), "path", String(wrong));

  const commit = "0a".repeat(20), file = workflowFor(wanted, "0.23.0", commit);
  const [, minute, hour] = /cron: "(\d+) (\d+) \* \* \*"/.exec(file).map(Number);
  assert.ok(minute > 0 && minute < 60 && hour < 24);
  assert.match(file, new RegExp(`uses: sdin99/dorack/packaging/update-overlay@${commit} # v0\\.23\\.0\n        with:\n          overlay: "apps/dorack"\n$`));
  assert.match(workflowFor({ ...wanted, path: "" }, "0.23.0", null), /update-overlay@v0\.23\.0\n$/);
  // A newer commit of this action is taken over there as well.
  const own = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.ok(own.includes("uses: " + CHECKOUT + "\n"), "the checkout action of our own workflows has moved on: change CHECKOUT in api/src/notify/overlay.ts");
  assert.deepEqual(overlayLinks(wanted, "0.23.0"), { repo: "https://github.com/example/cluster", pulls: "https://github.com/example/cluster/pulls?q=is%3Apr%20is%3Aopen%20in%3Atitle%20%22Update%20Dorack%20to%200.23.0%22",
    runs: "https://github.com/example/cluster/actions/workflows/dorack-update.yml", settings: "https://github.com/example/cluster/settings/actions" });
}

// ── Teams ──
{
  const work = "https://example.westeurope.environment.api.powerplatform.com/workflows/x/triggers/manual/paths/invoke?api-version=1&sig=example";
  assert.deepEqual(teamsWebhook(` ${work.replace(".com/", ".com:443/")}#x `), { url: work });
  // Wherever Microsoft puts them next, they are signed.
  assert.deepEqual(teamsWebhook("https://flows.example.com/x?sig=example"), { url: "https://flows.example.com/x?sig=example" });
  for (const old of ["https://example.webhook.office.com/webhookb2/a@b/IncomingWebhook/c/d", "https://outlook.office.com/webhook/a", "https://outlook.office365.com/webhook/a?sig=x"]) assert.equal(teamsWebhook(old), "retired", old);
  for (const wrong of [null, "", "x", "https://example.com/hook", hook, work.replace("https", "http"), work.replace("https://", "https://a:b@"), "https://example.com/?sig=", "https://api.powerplatform.com.example.com/x", work + "a".repeat(2000)])
    assert.equal(teamsWebhook(wrong), "workflow", String(wrong));

  const cardOf = message => { const [{ contentType, contentUrl, content }, ...more] = message.attachments;
    assert.deepEqual([message.type, contentType, contentUrl, content.type, more], ["message", "application/vnd.microsoft.card.adaptive", null, "AdaptiveCard", []]); return content; };
  const words = card => card.body.flatMap(block => block.items ?? block).map(block => block.text ?? block.inlines.map(({ text }) => text).join(""));
  const down = cardOf(teamsMessage(noticeOf(ko, "o1", opened), "ko")), up = cardOf(teamsMessage(noticeOf(english, "o1", opened, done), "en"));
  assert.deepEqual(words(down), ["pve-01 연결 끊김", "{{DATE(2025-12-25T05:22:00Z, SHORT)}} {{TIME(2025-12-25T05:22:00Z)}}부터 · 에이전트 연결 끊김", "함께 실패한 노드 2개", "media-vm, db-vm"]);
  assert.deepEqual(down.actions, [{ type: "Action.OpenUrl", title: "도락에서 열기", url: "https://dorack.example.com/?node=pve%2001" },
    { type: "Action.OpenUrl", title: "런북: 서버가 응답하지 않을 때", url: "https://dorack.example.com/runbooks/host-down" }]);
  // Without the address of Dorack nothing can be opened. A runbook is still named.
  assert.deepEqual([up.body[0].style, up.actions, words(up)[0]], ["good", undefined, "pve-01 reconnected"]);
  assert.deepEqual(words(cardOf(teamsMessage(noticeOf({ ...ko, baseUrl: null }, "o1", opened), "ko"))).slice(-2), ["런북", "서버가 응답하지 않을 때"]);
  assert.equal(down.body[0].style, "attention");
  const check = cardOf(teamsMessage(quietNotice("ko"), "ko"));
  assert.deepEqual([check.body[0].style, ...words(check)], ["accent", "연결 확인", "45일 동안 보낸 알림이 없어 연결이 작동하는지 확인했습니다. 필요한 조치는 없습니다."]);
  // Only our own words may be read as Markdown. A name stands where there is none.
  const link = "[x](https://example.com) **big** {{DATE(2025-12-25T05:22:00Z)}}";
  const odd = cardOf(teamsMessage(noticeOf(ko, "o1", { ...opened, cause: { ...opened.cause, name: link }, others: [node(link)] }), "ko"));
  assert.ok(odd.body.flatMap(block => block.items ?? block).filter(block => block.type === "TextBlock").every(block => !block.text.includes("example.com")));
  assert.equal(words(odd)[0], link + " 연결 끊김");
  const crowded = teamsMessage(noticeOf(ko, "o1", { ...opened, others: crowd.map(one => ({ ...one, name: "가".repeat(120) + one.name })), runbooks: Array.from({ length: 3 }, (_, i) => ({ id: "x".repeat(200) + i, title: "가".repeat(300) })) },
    { closed: { recovered: crowd.slice(0, 200), remaining: crowd.slice(200) }, at: done.at }), "ko");
  assert.ok(Buffer.byteLength(JSON.stringify(crowded)) < 28_000, "Teams takes 28 KB");
  assert.ok(Buffer.byteLength(JSON.stringify(teamsMessage(noticeOf(ko, "o1", { ...opened, others: crowd.map(one => ({ ...one, name: "가".repeat(120) + one.name })), runbooks: Array.from({ length: 3 }, (_, i) => ({ id: "x".repeat(200) + i, title: "가".repeat(300) })) }), "ko"))) < 28_000);

  for (const [status, body, wanted, headers] of [[202, null, { ok: true }], [200, { ok: 1 }, { ok: true }], [404, { error: { code: "WorkflowNotFound" } }, { ok: false, error: "absent" }],
    [400, { error: { code: "WorkflowTriggerIsNotEnabled" } }, { ok: false, error: "absent" }], [400, { error: { code: "InvalidJson" } }, { ok: false, error: "rejected" }], [401, { error: { code: "Unauthorized" } }, { ok: false, error: "denied" }],
    [403, null, { ok: false, error: "denied" }], [502, "x", { ok: false, error: "server" }], [302, null, { ok: false, error: "moved" }, { Location: "https://example.com" }], [429, null, { ok: false, error: "limited", retryAfterMs: 9000 }, { "Retry-After": "9" }]]) {
    reply(status, body, headers);
    assert.deepEqual(await sendTeams(work, crowded), wanted, String(status));
    assert.equal(calls.length, 1, "a redirect is not followed");
  }
  assert.deepEqual([calls[0][0], calls[0][1].method, calls[0][1].redirect, calls[0][1].headers.Authorization], [work, "POST", "manual", undefined]);
}

// ── Slack ──
{
  const hook = "https://hooks.slack.com/services/T00000000/B00000000/exampleOnly";
  for (const same of [` ${hook}/ `, hook + "?x=1#y", hook.replace(".com/", ".com:443/")]) assert.deepEqual(slackWebhook(same), { url: hook });
  assert.deepEqual(slackWebhook(hook.replace("slack.com", "slack-gov.com")), { url: hook.replace("slack.com", "slack-gov.com") });
  for (const flow of ["https://hooks.slack.com/triggers/T00000000/1/a", "https://hooks.slack.com/workflows/T00000000/A1/2/b"]) assert.equal(slackWebhook(flow), "workflow", flow);
  for (const wrong of [null, "", "x", "https://example.com/services/T00000000/B00000000/exampleExample", hook.replace("https", "http"), hook.replace("https://", "https://a:b@"), hook.replace(".com/", ".com:8443/"), hook + "/more",
    hook.replace("hooks.slack.com", "hooks.slack.com.example.com"), "https://hooks.slack.com/services/T00000000/B00000000", "https://hooks.slack.com/", "https://slack.com/api/chat.postMessage", hook + "a".repeat(500)])
    assert.equal(slackWebhook(wrong), "address", String(wrong));

  const shape = message => { const { text, unfurl_links, unfurl_media, blocks: [head, ...others], attachments: [{ color, blocks }, ...more] } = message;
    assert.deepEqual([unfurl_links, unfurl_media, head.type, others, more], [false, false, "header", [], []]); return { text, title: head.text.text, color, lines: blocks.map(block => block.text.text), kinds: blocks.map(block => block.text.type) }; };
  const down = shape(slackMessage(noticeOf(ko, "o1", opened), "ko")), up = shape(slackMessage(noticeOf(english, "o1", opened, done), "en")), at = Date.parse("2025-12-25T05:22:00Z") / 1000;
  assert.deepEqual(down, { text: "pve-01 연결 끊김", title: "pve-01 연결 끊김", color: "#d93f3f", lines: [`<!date^${at}^{date_short_pretty} {time}|2025-12-25 05:22 UTC>부터 · 에이전트 연결 끊김`,
    "*함께 실패한 노드 2개*", "media-vm, db-vm", "*런북*\n<https://dorack.example.com/runbooks/host-down|서버가 응답하지 않을 때>", "<https://dorack.example.com/?node=pve%2001|도락에서 열기>"], kinds: ["mrkdwn", "mrkdwn", "plain_text", "mrkdwn", "mrkdwn"] });
  assert.deepEqual([up.title, up.color, up.lines.some(line => line.includes("https://"))], ["pve-01 reconnected", "#2e9e5b", false]);
  assert.equal(shape(slackMessage(noticeOf({ ...ko, baseUrl: null }, "o1", opened), "ko")).lines.at(-1), "*런북*\n서버가 응답하지 않을 때");
  assert.deepEqual(shape(slackMessage(testNotice("ko"), "ko")).lines, ["알림을 이곳으로 보냅니다."]);
  // A name calls nobody, opens nothing and is not formatted. Only our own words and links are.
  const odd = "<!channel> *a* & <https://example.com|x>", bad = noticeOf(ko, "o1", { ...opened, cause: { ...opened.cause, name: odd }, others: [node(odd)], runbooks: [{ id: "a|b>", title: "<!here>|x" }] });
  const said = slackMessage(bad, "ko"), all = [...said.blocks, ...said.attachments[0].blocks].map(block => block.text);
  assert.ok(all.filter(text => text.text.includes("*a*")).every(text => text.type === "plain_text" && text.emoji === false) && all.filter(text => text.text.includes("*a*")).length === 2);
  assert.ok(![said.text, ...all.map(text => text.text)].join("\n").replace(/<!date\^/g, "").includes("<!"), "nobody is called");
  assert.ok(all.at(-2).text.endsWith("<https://dorack.example.com/runbooks/a%7Cb%3E|&lt;!here&gt;|x>"), all.at(-2).text);
  assert.ok(all.every(text => text.type === "plain_text" || text.verbatim === true));
  // Slack refuses the whole message when one text is too long, and it counts "&amp;" as five.
  const crowded = slackMessage(noticeOf(ko, "o1", { ...opened, cause: { ...opened.cause, name: "&".repeat(400) }, others: crowd.map(one => ({ ...one, name: "&".repeat(120) + one.name })), runbooks: Array.from({ length: 3 }, (_, i) => ({ id: "가".repeat(60) + i, title: "<".repeat(300) })) }), "ko");
  assert.ok(crowded.blocks[0].text.text.length <= 150 && /&amp;…$/.test(crowded.blocks[0].text.text), crowded.blocks[0].text.text);
  assert.ok(crowded.attachments[0].blocks.every(({ text }) => text.text.length > 0 && text.text.length <= 3000));

  // Slack answers with a word, not with JSON.
  const say = (status, body, headers) => { calls.length = 0; globalThis.fetch = async (url, options) => { calls.push([String(url), options]); return new Response(body, { status, headers }); }; };
  for (const [status, body, wanted, headers] of [[200, "ok", { ok: true }], [404, "no_service", "gone"], [404, "no_team", "gone"], [403, "invalid_token", "gone"], [403, "no_active_hooks", "gone"], [404, "channel_not_found", "gone"], [410, "channel_is_archived", "archived"], [404, "channel_is_archived", "archived"],
    [403, "action_prohibited", "denied"], [403, "posting_to_general_channel_denied", "denied"], [403, "", "denied"], [404, "", "gone"], [400, "invalid_payload", "rejected"], [400, "constructor", "rejected"], [500, "rollup_error", "server"], [302, "", "moved", { Location: "https://example.com" }],
    [429, "rate_limited", { ok: false, error: "limited", retryAfterMs: 30_000 }, { "Retry-After": "30" }]]) {
    say(status, body, headers);
    assert.deepEqual(await sendSlack(hook, slackMessage(bad, "ko")), typeof wanted === "string" ? { ok: false, error: wanted } : wanted, status + " " + body);
    assert.equal(calls.length, 1, "a redirect is not followed");
  }
  assert.deepEqual([calls[0][0], calls[0][1].method, calls[0][1].redirect, calls[0][1].headers.Authorization], [hook, "POST", "manual", undefined]);
}

// ── Webhook ──
for (const [value, wanted] of [["https://n8n.example.com/webhook/a?b=c#d", "https://n8n.example.com/webhook/a?b=c"], [" http://192.0.2.7:5678/webhook/x ", "http://192.0.2.7:5678/webhook/x"],
  ["n8n.example.com", null], ["https://a:b@n8n.example.com/x", null], ["file:///etc/passwd", null], ["https://example.com/" + "a".repeat(2000), null], [1, null]]) assert.equal(webhookUrl(value), wanted, String(value));
for (const [value, wanted] of [["Authorization", "Authorization"], [" X-Api-Key ", "X-Api-Key"], ["Host", null], ["content-type", null], ["Content-Length", null], ["Transfer-Encoding", null], ["a b", null], ["a:b", null], ["", null]]) assert.equal(headerName(value), wanted, String(value));
for (const [value, wanted] of [["Bearer abc", "Bearer abc"], [" x ", "x"], ["a\r\nX: y", null], ["", null], ["가", null]]) assert.equal(headerValue(value), wanted, String(value));
const flow = { url: "https://n8n.example.com/webhook/a", header: { name: "X-Api-Key", value: "example" } };
assert.deepEqual(readWebhook(JSON.stringify(flow)), flow);
assert.deepEqual(readWebhook(JSON.stringify({ url: flow.url })), { url: flow.url });
for (const wrong of ["", "null", "{}", JSON.stringify({ ...flow, header: { name: "Host", value: "x" } })]) assert.equal(readWebhook(wrong), null);

const sent = webhookBody(noticeOf(ko, "o1", opened, undefined, later), "ko");
assert.deepEqual(sent, { event: "outage", id: "o1", title: "pve-01 연결 끊김", text: "2분 전부터 · 에이전트 연결 끊김\n함께 실패한 노드 2개: media-vm, db-vm",
  node: { id: "pve 01", name: "pve-01", tags: ["core"], program: null }, reason: { code: "agentLost", text: "에이전트 연결 끊김" }, since: "2025-12-25T05:22:00.000Z", recoveredAt: null,
  others: [{ name: "media-vm" }, { name: "db-vm" }], remaining: [], runbooks: [{ title: "서버가 응답하지 않을 때", url: "https://dorack.example.com/runbooks/host-down" }], disks: [], job: null, url: "https://dorack.example.com/?node=pve%2001" });
const back = webhookBody(noticeOf(english, "o1", opened, done), "en"), trial = webhookBody(testNotice("ko"), "ko");
assert.deepEqual([back.event, back.id, back.recoveredAt, back.others, back.remaining, back.runbooks, back.url], ["recovery", "o1", "2025-12-25T06:27:00.000Z", [{ name: "media-vm" }], [{ name: "db-vm" }], [], null]);
assert.equal(trial.event, "test");
for (const body of [back, trial]) assert.deepEqual(Object.keys(body), Object.keys(sent), "the same fields every time");
// A failure without a known reason says so, and never quotes the check.
assert.equal(webhookBody(noticeOf(ko, "o1", { ...opened, reason: null }), "ko").reason, null);

for (const [status, wanted, headers] of [[200, { ok: true, status: 200 }], [202, { ok: true, status: 202 }], [404, { ok: false, error: "absent" }], [410, { ok: false, error: "absent" }], [401, { ok: false, error: "denied" }],
  [403, { ok: false, error: "denied" }], [400, { ok: false, error: "rejected" }], [500, { ok: false, error: "server" }], [302, { ok: false, error: "moved" }, { Location: "https://example.com" }], [429, { ok: false, error: "limited", retryAfterMs: 5000 }, { "Retry-After": "5" }]]) {
  reply(status, "x", headers);
  assert.deepEqual(await sendWebhook(flow, sent), wanted, String(status));
  assert.equal(calls.length, 1, "a redirect is not followed");
}
assert.deepEqual([calls[0][0], calls[0][1].method, calls[0][1].redirect, calls[0][1].headers["X-Api-Key"], calls[0][1].headers["Content-Type"]], [flow.url, "POST", "manual", "example", "application/json"]);
globalThis.fetch = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "DEPTH_ZERO_SELF_SIGNED_CERT" } }); };
assert.deepEqual(await sendWebhook(flow, sent), { ok: false, error: "certificate" });
globalThis.fetch = real;
// ── Mail ──
for (const [value, wanted] of [["me@example.com", "me@example.com"], [" a.b+c@mail.example.co.kr ", "a.b+c@mail.example.co.kr"], ["root@nas", "root@nas"], ["me", null], ["me@", null], ["a@b@example.com", null], ["a b@example.com", null],
  ["me@example.com\r\nBcc: x@example.com", null], ['"a@evil.example"@example.com', null], ["Ada <me@example.com>", null], ["me@example.com, you@example.com", null], ["me@(x)example.com", null], ["me@-example.com", null],
  ["me@example..com", null], ["나@example.com", null], ["a".repeat(65) + "@example.com", null], [["me@example.com"], null], [null, null]]) assert.equal(mailAddress(value), wanted, String(value));
const box = { address: "alerts@example.com", host: "smtp.example.com", port: 587, security: "starttls" }, login = { user: "alerts@example.com", password: "example only" };
assert.deepEqual(mailAccount({ ...box, password: login.password }), { ...box, login }, "the user is the address unless it is given");
assert.deepEqual(mailAccount({ ...box, user: "relay", password: "x" }).login, { user: "relay", password: "x" });
for (const empty of [{}, { user: "", password: null }, { user: null }]) assert.deepEqual(mailAccount({ ...box, ...empty }), box);
for (const [change, wanted] of [[{ address: "x" }, "sender"], [{ host: "smtp.example.com/x" }, "smtp"], [{ host: "https://smtp.example.com" }, "smtp"], [{ host: "" }, "smtp"], [{ port: "587" }, "smtp"], [{ port: 0 }, "smtp"], [{ port: 65536 }, "smtp"],
  [{ security: "ssl" }, "smtp"], [{ user: "relay" }, "password"], [{ password: "" }, "password"], [{ password: "a\r\nQUIT" }, "password"], [{ user: "a\u0000b", password: "x" }, "password"]]) assert.equal(mailAccount({ ...box, ...change }), wanted, JSON.stringify(change));
for (const host of ["192.0.2.7", "2001:db8::7", "nas"]) assert.equal(mailAccount({ ...box, host }).host, host);
for (const saved of [box, { ...box, login }]) assert.deepEqual(readAccount(JSON.stringify(saved)), saved);
for (const wrong of ["", "null", "{}", JSON.stringify({ ...box, login: { user: "x" } })]) assert.equal(readAccount(wrong), null);
const readers = { to: ["ada@example.com", "lin@example.com"], zone: "Asia/Seoul" };
assert.deepEqual(mailPlace({ ...readers, to: [...readers.to, " ada@example.com "] }), readers);
for (const [change, wanted] of [[{ to: [] }, "to"], [{ to: "ada@example.com" }, "to"], [{ to: ["ada"] }, "to"], [{ to: Array.from({ length: 11 }, (_, i) => `a${i}@example.com`) }, "to"], [{ zone: "Mars/Base" }, "zone"], [{ zone: undefined }, "zone"]])
  assert.equal(mailPlace({ ...readers, ...change }), wanted, JSON.stringify(change));
assert.deepEqual(readPlace(JSON.stringify(readers)), readers);
assert.equal(readPlace(""), null);

const failed = mailMessage(noticeOf(ko, "o1", opened), "ko", "Asia/Seoul", "내 메일"), over = mailMessage(noticeOf(english, "o1", opened, done), "en", "UTC", "My email");
assert.equal(failed.subject, "[도락] pve-01 연결 끊김");
assert.equal(failed.text, `pve-01 연결 끊김

시작: 2025년 12월 25일 오후 2:22 (GMT+9)
원인: 에이전트 연결 끊김
함께 실패한 노드 2개: media-vm, db-vm
런북: 서버가 응답하지 않을 때
https://dorack.example.com/runbooks/host-down

도락에서 열기: https://dorack.example.com/?node=pve%2001

--\x20
도락의 '내 메일' 연결에서 보냈습니다. 설정 → 외부 알림에서 바꿀 수 있습니다.`);
assert.equal(over.subject, "[Dorack] pve-01 reconnected");
assert.equal(over.text, `pve-01 reconnected

Recovered: December 25, 2025 at 6:27 AM (GMT+0)
Disconnected for: 1 h 5 min
Also recovered: 1 node: media-vm
Not recovered yet: 1 node: db-vm

--\x20
Sent by the connection "My email" in Dorack. Change it in Settings → Notifications.`);
assert.ok(mailMessage(testNotice("ko"), "ko", "UTC").text.startsWith("테스트 알림\n\n알림을 이곳으로 보냅니다.\n\n-- \n"));
const sly = '</h1><script>x</script>\r\nBcc: x@example.com', tricky = mailMessage(noticeOf(ko, "o1", { ...opened, cause: { ...opened.cause, name: sly }, others: [node('"><img src=x>')] }), "ko", "UTC", "<b>");
assert.ok(!/<script|<img|<b>/.test(tricky.html) && tricky.html.includes("&#60;script&#62;") && !/[\r\n]/.test(tricky.subject));

// A server that says what the test tells it to.
async function mailServer(answers = {}) {
  const mails = [], sockets = new Set();
  const server = createServer(socket => {
    const mail = { to: [] }, say = text => socket.write(text + "\r\n");
    let body = null, rest = "";
    sockets.add(socket);
    socket.on("error", () => {}).on("data", chunk => {
      rest += chunk;
      for (let at; (at = rest.indexOf("\r\n")) >= 0;) {
        const line = rest.slice(0, at), verb = line.toUpperCase().split(/[\s:]/)[0];
        rest = rest.slice(at + 2);
        if (body !== null) {
          if (line !== ".") { body += line + "\n"; continue; }
          mails.push({ ...mail, body }); body = null; say(answers.END ?? "250 2.0.0 taken"); continue;
        }
        const own = typeof answers[verb] === "function" ? answers[verb](line) : answers[verb];
        if (verb === "AUTH") mail.auth = Buffer.from(line.split(" ")[2] ?? "", "base64").toString().split("\0").slice(1);
        if (verb === "MAIL") mail.from = line;
        if (verb === "RCPT" && !own) mail.to.push(line.match(/<(.*)>/)[1]);
        if (verb === "DATA" && !own) body = "";
        say(own ?? { EHLO: "250-mail.example.com\r\n250 AUTH PLAIN", AUTH: "235 2.7.0 welcome", DATA: "354 go on", QUIT: "221 bye", STARTTLS: "502 5.5.1 not here" }[verb] ?? "250 ok");
      }
    });
    say("220 mail.example.com ESMTP");
  });
  await new Promise(ready => server.listen(0, "127.0.0.1", ready));
  return { mails, port: server.address().port, close: () => { for (const socket of sockets) socket.destroy(); server.close(); } };
}
async function trySending(answers, message = failed, more = {}) {
  const { mails, port, close } = await mailServer(answers);
  const got = await sendMail({ ...box, login, host: "127.0.0.1", port, security: "none", ...more }, readers, message);
  close();
  return { got, mails };
}
const parts = body => [...body.matchAll(/Content-Type: text\/(\w+)[^]*?Content-Transfer-Encoding: (\S+)\n(?:.+\n)*\n([^]*?)\n-{4}/g)].map(([, type, how, text]) => [type,
  how === "base64" ? Buffer.from(text, "base64").toString() : Buffer.from(text.replace(/=\n/g, "").replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))), "latin1").toString()]);
const header = (body, name) => body.split("\n\n")[0].replace(/\n[ \t]+/g, " ").match(new RegExp(`^${name}: (.*)$`, "mi"))?.[1];
const plain = value => value.replace(/\?=\s+=\?/g, "?==?").replace(/=\?UTF-8\?B\?(.*?)\?=/gi, (_, text) => Buffer.from(text, "base64").toString());
{
  const { got, mails: [mail] } = await trySending();
  assert.deepEqual(got, { ok: true });
  assert.deepEqual([mail.auth, mail.to, mail.from.match(/<(.*)>/)[1]], [[login.user, login.password], readers.to, box.address]);
  assert.deepEqual([plain(header(mail.body, "Subject")), plain(header(mail.body, "From")), header(mail.body, "To"), header(mail.body, "Auto-Submitted"), header(mail.body, "In-Reply-To")],
    [failed.subject, "도락 <alerts@example.com>", readers.to.join(", "), "auto-generated", undefined]);
  assert.deepEqual(parts(mail.body).map(([type, text]) => [type, text.replace(/\r\n/g, "\n").trim()]), [["plain", failed.text], ["html", failed.html]]);
  // The recovery belongs to the failure, and the same mail is the same one when it is sent again.
  const [again] = (await trySending()).mails, [recovered] = (await trySending({}, { ...over, brand: failed.brand })).mails, [test, other] = [(await trySending({}, mailMessage(testNotice("ko"), "ko", "UTC"))).mails[0], (await trySending({}, mailMessage(testNotice("ko"), "ko", "UTC"))).mails[0]];
  const own = header(mail.body, "Message-ID");
  assert.match(own, /^<dorack\.o1\.failure\.[0-9a-f]{16}@example\.com>$/);
  assert.equal(header(again.body, "Message-ID"), own);
  assert.deepEqual([header(recovered.body, "In-Reply-To"), header(recovered.body, "References"), header(recovered.body, "Message-ID") === own], [own, own, false]);
  assert.notEqual(header(test.body, "Message-ID"), header(other.body, "Message-ID"));
}
assert.equal((await trySending({}, failed, { login: undefined })).mails[0].auth, undefined);
for (const [answers, wanted, more] of [
  [{ AUTH: "535 5.7.8 Username and Password not accepted" }, { error: "login", retryAfterMs: 1_800_000 }], [{ AUTH: "534 5.7.9 Application-specific password required" }, { error: "login", retryAfterMs: 1_800_000 }],
  [{ AUTH: "454 4.7.0 Temporary authentication failure" }, { error: "server" }], [{ MAIL: "530 5.7.0 Authentication required" }, { error: "login", retryAfterMs: 1_800_000 }, { login: undefined }],
  [{ MAIL: "553 5.7.1 Sender address rejected: not owned by user" }, { error: "from" }], [{ RCPT: "550 5.1.1 No such user" }, { error: "recipient" }], [{ RCPT: "450 4.2.0 Greylisted" }, { error: "server" }],
  [{ DATA: "554 5.7.1 no" }, { error: "rejected" }], [{ END: "554 5.7.1 spam" }, { error: "rejected" }], [{ END: "550 5.4.5 Daily user sending limit exceeded" }, { error: "limited", retryAfterMs: 3_600_000 }],
  [{ END: "452 4.3.1 Insufficient system storage" }, { error: "server" }], [{}, { error: "tls" }, { security: "starttls" }], [{}, { error: "tls" }, { security: "tls" }]]) {
  assert.deepEqual((await trySending(answers, failed, more)).got, { ok: false, ...wanted }, JSON.stringify([answers, more]));
}
// One of them has it. Sending it again would only repeat it there.
const alike = { to: ["da@example.com", "Ada@Example.com"], zone: "UTC" };
{
  const { port, close } = await mailServer({ RCPT: line => /<ada@/i.test(line) ? "550 5.1.1 No such user" : undefined });
  assert.deepEqual(await sendMail({ ...box, host: "127.0.0.1", port, security: "none" }, alike, failed), { ok: true, refused: ["Ada@Example.com"] });
  close();
}
assert.deepEqual((await trySending({ RCPT: line => line.includes("lin@") ? "550 5.1.1 No such user" : undefined })).got, { ok: true, refused: ["lin@example.com"] });
const { port: free, close: shut } = await mailServer();
shut();
assert.deepEqual(await sendMail({ ...box, host: "127.0.0.1", port: free, security: "none" }, readers, failed), { ok: false, error: "unreachable" });
for (const [error, wanted] of [[{ code: "ESOCKET", message: "self-signed certificate" }, "certificate"], [{ code: "ESOCKET", message: "Hostname/IP does not match certificate's altnames: x" }, "certificate"],
  [{ code: "ETIMEDOUT", message: "Greeting never received" }, "timeout"], [{ code: "EDNS", message: "getaddrinfo ENOTFOUND x" }, "unreachable"], [null, "unreachable"]]) assert.deepEqual(mailProblem(error), { ok: false, error: wanted });
// ── Mail through Microsoft 365 ──
const tenant = "11111111-2222-4333-8444-555555555555", client = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", cloud = { address: box.address, tenant, client, clientSecret: "Example~only.1", expires: "2027-06-23" };
assert.deepEqual(mailAccount({ ...cloud, tenant: ` ${tenant.toUpperCase()} `, clientSecret: " Example~only.1\n", host: "smtp.example.com" }), cloud);
assert.deepEqual(readAccount(JSON.stringify(cloud)), cloud);
for (const [change, wanted] of [[{ address: "x" }, "sender"], [{ tenant: "example.onmicrosoft.com" }, "tenant"], [{ tenant: null }, "tenant"], [{ tenant: tenant + "/../x" }, "tenant"], [{ client: "" }, "app"], [{ client: undefined }, "app"],
  [{ clientSecret: undefined }, "appSecret"], [{ clientSecret: "a b" }, "appSecret"], [{ clientSecret: "x".repeat(501) }, "appSecret"], [{ expires: "" }, "expires"], [{ expires: "2027-02-30" }, "expires"], [{ expires: "23.06.2027" }, "expires"]])
  assert.equal(mailAccount({ ...cloud, ...change }), wanted, JSON.stringify(change));
/** Plays Microsoft: a token for the first address, an answer for the second. */
function microsoft({ sign = [200, { access_token: "t1", expires_in: 3599 }], graph = [202, null] } = {}) {
  calls.length = 0;
  globalThis.fetch = async (url, options) => {
    calls.push([String(url), options]);
    const [status, body, headers] = String(url).startsWith("https://login.microsoftonline.com/") ? sign : graph;
    return new Response(body && JSON.stringify(body), { status, headers });
  };
}
// Every case has a secret of its own, so none of them finds the token of another.
let cases = 0;
const fresh = () => ({ ...cloud, clientSecret: "Example~" + ++cases }), hosts = () => calls.map(([url]) => new URL(url).host.split(".")[0]);
{
  microsoft();
  const account = fresh();
  assert.deepEqual(await sendMail(account, readers, failed), { ok: true });
  const [[signUrl, sign], [url, sent]] = calls;
  assert.deepEqual([signUrl, sign.method, sign.redirect, sign.headers["Content-Type"]], [`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, "POST", "manual", "application/x-www-form-urlencoded"]);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(sign.body)), { client_id: client, client_secret: account.clientSecret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" });
  assert.deepEqual([url, sent.method, sent.redirect, sent.headers], ["https://graph.microsoft.com/v1.0/users/alerts%40example.com/sendMail", "POST", "manual", { "Content-Type": "text/plain", Authorization: "Bearer t1" }]);
  // The very same mail as over SMTP.
  const raw = Buffer.from(sent.body, "base64").toString(), body = raw.replace(/\r\n/g, "\n"), [{ body: smtp }] = (await (globalThis.fetch = real, trySending())).mails;
  assert.ok(!/[^\r]\n/.test(raw), "lines end as in a mail");
  for (const name of ["Subject", "From", "To", "Message-ID", "Auto-Submitted"]) assert.equal(header(body, name), header(smtp, name), name);
  assert.deepEqual(parts(body + "\n----"), parts(smtp));
  // One token serves the next mails, also several at once.
  microsoft();
  await Promise.all([sendMail(account, readers, { ...over, brand: failed.brand }), sendMail(account, readers, failed)]);
  assert.deepEqual(hosts(), ["graph", "graph"]);
  const recovered = Buffer.from(calls[0][1].body, "base64").toString().replace(/\r\n/g, "\n");
  assert.deepEqual([header(recovered, "In-Reply-To"), header(recovered, "References")], [header(body, "Message-ID"), header(body, "Message-ID")]);
  microsoft();
  const both = fresh();
  await Promise.all([sendMail(both, readers, failed), sendMail(both, readers, failed)]);
  assert.deepEqual(hosts(), ["login", "graph", "graph"], "they ask for one token together");
  microsoft({ sign: [200, { access_token: "t2", expires_in: 50 }] });
  const brief = fresh();
  for (let i = 0; i < 2; i++) await sendMail(brief, readers, failed);
  assert.deepEqual(hosts(), ["login", "graph", "login", "graph"], "a token is not used in its last minute");
}
const wait = { retryAfterMs: 1_800_000 };
for (const [answers, wanted] of [
  ...[[7000215, "appSecret"], [7000222, "appExpired"], [700016, "app"], [7000112, "app"], [90002, "tenant"], [900023, "tenant"], [53003, "signIn"]].map(([code, error]) => [{ sign: [400, { error: "x", error_description: "secret words", error_codes: [code] }] }, { error, ...wait }]),
  [{ sign: [401, null] }, { error: "signIn", ...wait }], [{ sign: [200, { token_type: "Bearer" }] }, { error: "signIn" }], [{ sign: [302, null, { location: "https://evil.example/" }] }, { error: "signIn", ...wait }],
  [{ sign: [429, null, { "retry-after": "12" }] }, { error: "limited", retryAfterMs: 12_000 }], [{ sign: [503, null] }, { error: "server" }],
  [{ graph: [403, { error: { code: "ErrorAccessDenied", message: "x" } }] }, { error: "permission" }], [{ graph: [404, { error: { code: "ErrorInvalidUser" } }] }, { error: "mailbox", ...wait }],
  [{ graph: [400, { error: { code: "ErrorInvalidRecipients" } }] }, { error: "recipient" }], [{ graph: [400, { error: { code: "ErrorMimeContentInvalidBase64String" } }] }, { error: "rejected" }],
  [{ graph: [429, null, { "retry-after": "30" }] }, { error: "limited", retryAfterMs: 30_000 }], [{ graph: [429, null] }, { error: "limited", retryAfterMs: undefined }], [{ graph: [503, null] }, { error: "server" }]]) {
  microsoft(answers);
  assert.deepEqual(await sendMail(fresh(), readers, failed), { ok: false, ...wanted }, JSON.stringify(answers));
  assert.deepEqual(hosts(), answers.sign ? ["login"] : ["login", "graph"], "no mail without a token");
}
{
  // Neither a refused sign-in nor a refused token is kept.
  const account = fresh();
  microsoft({ sign: [400, { error_codes: [7000215] }] });
  await sendMail(account, readers, failed);
  microsoft({ graph: [401, { error: { code: "InvalidAuthenticationToken" } }] });
  assert.deepEqual(await sendMail(account, readers, failed), { ok: false, error: "signIn" });
  assert.deepEqual(hosts(), ["login", "graph"]);
  microsoft();
  assert.deepEqual(await sendMail(account, readers, failed), { ok: true });
  assert.deepEqual(hosts(), ["login", "graph"]);
  // Another secret is another sign-in.
  await sendMail({ ...account, clientSecret: "Other~1" }, readers, failed);
  assert.deepEqual(hosts().slice(2), ["login", "graph"]);
}
for (const [error, wanted] of [[new TypeError("fetch failed"), "microsoft"], [new DOMException("late", "TimeoutError"), "microsoft"], [Object.assign(new TypeError("fetch failed"), { cause: { code: "SELF_SIGNED_CERT_IN_CHAIN" } }), "certificate"]]) {
  globalThis.fetch = async () => { throw error; };
  assert.deepEqual(await sendMail(fresh(), readers, failed), { ok: false, error: wanted });
}
globalThis.fetch = real;
console.log("ok: outages over time, their words, Discord, Telegram, Slack, Teams, ntfy, mail, Microsoft 365 and webhooks");
