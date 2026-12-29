// Pipe into a disposable Compose API container with the collector disabled.
// What an AI connection reads of the monitoring: only what was allowed for it, and nothing of the rest by any request.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
assert.equal(process.env.POSTGRES_DB, "node_retry_test");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
const { db } = await import("./dist/db/index.js"), { sql, eq, inArray } = await import("drizzle-orm"), { env } = await import("./dist/lib/env.js");
const { diskUsage, disks, events, marks, mcpConnections, monitoringSettings, nodes, processes, reports, usage, users } = await import("./dist/db/schema.js");
const { callMonitoring, isMonitoringTool, MONITORING_TOOLS, monitoringTools } = await import("./dist/usage/mcp.js"), { startUsage, stopUsage, record } = await import("./dist/usage/runtime.js");
const { reportOf } = await import("./dist/usage/reports.js"), { before, dayAt, periodOf } = await import("./dist/usage/report-rules.js");
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, zone = "Asia/Seoul", now = Math.floor(Date.now() / HOUR) * HOUR, week = before(periodOf("week", dayAt(now, zone), zone), 1, zone)[0], key = randomUUID().slice(0, 8);
const probe = { type: "system", transport: "agent" }, mine = [];
const add = async (name, more = {}) => {
  const [row] = await db.insert(nodes).values({ id: name.slice(0, 20) + "-" + mine.length + key, name, type: "vm", status: "ok", meta: { probe }, ...more }).returning();
  mine.push(row.uid);
  return row;
};
const hours = (node, from, to, busy, step = 60) => db.insert(usage).values(Array.from({ length: (to - from) / MINUTE / step }, (_, i) => ({ step, nodeUid: node.uid, at: new Date(from + i * step * MINUTE), gpu: 0, busy: busy(i), busyMax: 90, memory: 40, memoryMax: 50, memoryTotal: 16, disk: 30, diskTotal: 100, netIn: 2048, netInMax: 9000, netOut: 1024, netOutMax: 1024 })));
const event = (node, kind, start, minutes, facts = {}, more = {}) => db.insert(events).values({ nodeUid: node.uid, kind, startedAt: new Date(start), endedAt: minutes === null ? null : new Date(start + minutes * MINUTE), facts: { name: node.name, ...facts }, also: (facts.others ?? []).map(other => other.uid).filter(uid => uid !== node.uid), ...more });
const made = [];
try {
  await db.delete(monitoringSettings);
  await db.insert(monitoringSettings).values({ id: 1, reportZone: zone });
  await db.insert(marks).values({ kind: "run", startedAt: new Date(now - 60 * DAY), endedAt: new Date() });
  const host = await add("hidden-host", { type: "host" }), media = await add("media-01", { parentId: host.id, meta: { probe, ip: "192.0.2.20" } }), nas = await add("nas-01\u202e 192.0.2.30"), twin = await add("Media-01"), other = await add("hidden-other"), late = await add("hidden-new"), gone = await add("hidden-archived", { archivedAt: new Date() }),
    quiet = await add("quiet-01"), app = await add("proxy", { type: "container", meta: { probe: { type: "http", url: "http://192.0.2.44/hidden-path" }, observed: { health: { status: "err", message: "hidden message" } } } });
  await hours(media, now - 20 * DAY, now, i => i % 24 < 12 ? 10 : 30);
  for (const node of [host, other, late, nas]) await hours(node, now - 20 * DAY, now, () => 77);
  for (const node of [media, nas]) await hours(node, now - 2 * DAY, now, () => 20, 10);
  const [data] = await db.insert(disks).values({ nodeUid: nas.uid, path: "/mnt/data", system: false, seenAt: new Date(now) }).returning();
  await db.insert(diskUsage).values(Array.from({ length: 288 }, (_, i) => ({ diskId: data.id, step: 10, at: new Date(now - (i + 1) * 10 * MINUTE), used: 88, total: 400 })));
  await db.insert(processes).values([media, host, other].map(node => ({ nodeUid: node.uid, at: new Date(now - 3 * HOUR), list: [{ name: node === media ? "proc-ffmpeg" : "hidden-process", count: 1, cpu: 80, memory: 1e9 }, { name: "proc-postgres\n192.0.2.5", count: 1, cpu: 5, memory: 8e9 }] })));
  await db.insert(marks).values({ nodeUid: quiet.uid, kind: "silent", startedAt: new Date(now - 5 * HOUR), endedAt: null });
  await db.insert(processes).values({ nodeUid: media.uid, at: new Date(now - 4 * HOUR), list: [{ name: "proc-ffmpeg", count: 1, cpu: 10, memory: 1e9 }] });
  const inWeek = week.from + 2 * DAY, all = [host, other].map(({ uid, name }) => ({ uid, name }));
  await event(media, "failed", now - 4 * HOUR, 30, { program: "Immich", reason: { name: "http", value: "502" }, others: [...all, { uid: nas.uid, name: "nas" }] },
    { checkKey: "infra", label: "planned", causes: [{ key: "above", sure: true, why: [{ key: "holds" }], node: { uid: host.uid, name: "hidden-host", kind: "lost" } }], kept: { servers: [], spans: [], processes: [{ uid: media.uid, at: now - 9 * DAY, list: [{ name: "hidden-process" }] }] } });
  await event(host, "lost", now - 8 * HOUR, 60, { others: [{ uid: media.uid, name: "media" }, ...all] });
  await event(other, "lost", now - 9 * HOUR, 60, { others: all });
  await event(media, "lost", inWeek, 90, { others: all });
  await event(other, "lost", inWeek + HOUR, 90);
  await db.insert(events).values(Array.from({ length: 25 }, (_, i) => ({ nodeUid: twin.uid, kind: "boot", startedAt: new Date(now - 30 * DAY - i * HOUR), endedAt: new Date(now - 30 * DAY - i * HOUR), facts: { name: "x" } })));
  await db.insert(reports).values({ kind: "week", day: week.day, zone, content: await reportOf(week, zone, now), madeAt: new Date() });

  // A connection for everything but the newest server.
  const [owner] = await db.insert(users).values({ username: "ai-" + key, passwordHash: "x" }).returning();
  const [{ generation }] = await db.execute(sql`SELECT stop_generation AS generation FROM auth.summary_control WHERE id = 1`), uids = [host, media, nas, twin, other, quiet, app, gone].map(node => node.uid);
  const connect = async token => {
  const [connection] = await db.insert(mcpConnections).values({ issuerId: owner.id, peerHash: randomBytes(32).toString("hex"), scope: "status.summary.read", policyVersion: 1, nodeUids: uids, expiresAt: new Date(Date.now() + DAY), approvedGeneration: generation }).returning();
  await db.execute(sql`INSERT INTO auth.ai_links (connection_id, client_id, redirect_uri, challenge, deadline, revision, generation, books, access_hash, access_until)
    VALUES (${connection.id}, 'c', 'http://127.0.0.1:4000/', 'c', now(), 1, ${generation}, true, ${token}, now() + interval '1 hour')`);
  made.push(connection.id);
  return connection;
  };
  const token = "t-" + key, connection = await connect(token);
  const allow = async (policy, { id } = connection) => { await db.execute(sql`UPDATE auth.ai_links SET watch_policy = ${policy && JSON.stringify({ usage: false, events: false, processes: false, uids: [media, nas, twin, quiet, app, late].map(node => node.uid).sort(), ...policy })}::jsonb, watch_revision = gen_random_uuid(), watch_times = '{}' WHERE connection_id = ${id}`); };
  const ask = (name, args, open = () => true) => callMonitoring(token, name, args, open), names = async (who = token) => (await monitoringTools(who)).map(tool => tool.name);
  const read = async (name, args) => { const answer = await ask(name, args); assert.ok(answer.data, `${name} ${JSON.stringify(args)}: ${answer.error}`); return answer.data; };

  // Nothing at first, and only what belongs to each permission.
  assert.deepEqual(await names(), []);
  for (const name of MONITORING_TOOLS) assert.match((await ask(name, { server: "media-01", report: "week" })).error, /permissions/);
  await allow({ usage: true });
  assert.deepEqual(await names(), ["list_servers", "get_usage_history"]);
  for (const [name, args] of [["list_events", {}], ["get_report", { report: "week" }]]) assert.match((await ask(name, args)).error, /permissions/);
  await allow({ events: true });
  assert.deepEqual(await names(), ["list_servers", "list_events", "get_report"]);
  assert.match((await ask("get_usage_history", { server: "media-01" })).error, /permissions/);
  assert.ok(!isMonitoringTool("search_runbooks") && !isMonitoringTool("constructor") && isMonitoringTool("get_report"));

  env.HEALTH_ENABLED = true;
  await startUsage();
  for (const node of [media, host, other]) record(node.uid, { busy: 12.4, memory: 61, memoryTotal: 16, disk: 40, diskTotal: 100, netIn: 20480, netOut: 1024, disks: [{ path: "/", system: true, used: 40, total: 100 }, { path: "/srv/192.0.2.9", used: 91, total: 200 }] });

  // The names are enough to ask with. One that was archived or came later is not there.
  const bare = await read("list_servers");
  assert.deepEqual(bare.servers.map(one => [one.name, one.type]), [["media-01", "vm"], ["Media-01 (2)", "vm"], ["nas-01 (address)", "vm"], ["proxy", "container"], ["quiet-01", "vm"]].map(([name, type]) => [name.toLowerCase() === "media-01" && media.uid > twin.uid ? "Media-01" : name === "Media-01 (2)" && media.uid > twin.uid ? "media-01 (2)" : name, type]));
  assert.ok(bare.servers.every(one => !("cpu_percent" in one)), "no values without the permission for them");
  assert.deepEqual([bare.total, bare.next_offset, bare.time_zone], [5, null, zone]);
  assert.match(bare.servers.find(one => one.name === "quiet-01").no_data_since, /\+09:00$/);
  await allow({ usage: true, events: true });
  const name = media.uid > twin.uid ? "media-01 (2)" : "media-01", now1 = (await read("list_servers")).servers.find(one => one.name === name);
  assert.deepEqual([now1.cpu_percent, now1.memory_percent, now1.disk_percent, now1.disk, now1.network_in_kb_s, now1.network_out_kb_s], [12, 61, 91, "/srv/(address)", 20, 1]);

  // Usage: one day by default, sixty points at most, and as many days as somebody asks for.
  const day = await read("get_usage_history", { server: name.toUpperCase() });
  assert.deepEqual([day.server, day.minutes_per_point, day.cpu_percent.highest, day.memory_percent.average, day.network_in_kb_s.average], [name, 30, 90, 40, 2]);
  assert.ok(day.cpu_percent.points.length <= 60 && !("busiest_processes_by_cpu" in day));
  const long = await read("get_usage_history", { server: name, from: dayAt(now - 14 * DAY, zone), to: dayAt(now - DAY, zone) });
  assert.deepEqual([long.minutes_per_point, long.cpu_percent.average, long.from.slice(11), long.to.slice(11)], [360, 20, "00:00+09:00", "00:00+09:00"]);
  assert.ok(long.cpu_percent.points.length <= 60 && JSON.stringify(long).length < 2500, String(JSON.stringify(long).length));
  assert.equal((await read("get_usage_history", { server: "nas-01 (address)" })).disk_percent.highest, 88, "the fullest disk counts");
  assert.match((await read("get_usage_history", { server: "proxy" })).note, /no values/);

  // Events: of the shared ones, with the others only as a number.
  const week7 = await read("list_events"), [first, second] = week7.events;
  assert.deepEqual([first.server, first.check, first.reason, first.others_not_shared, first.also_failed, first.marked_by_a_person_as, first.possible_causes], [name, "Immich", "HTTP 502", 2, ["nas-01 (address)"], "planned", [{ cause: "A node that is not shared: Disconnected", certain: true, signs: ["It runs on that node"] }]]);
  assert.deepEqual([second.server, second.affected, second.began_at, second.others_not_shared], [undefined, [name], "a node that is not shared", 1]);
  const twins = await read("list_events", { server: name === "media-01" ? "Media-01 (2)" : "Media-01", from: "2020-01-01" }), rest = await read("list_events", { server: name === "media-01" ? "Media-01 (2)" : "Media-01", from: "2020-01-01", offset: twins.next_offset });
  assert.deepEqual([twins.events.length, twins.next_offset, rest.events.length, rest.next_offset], [20, 20, 5, null]);

  // The report, only of the shared ones.
  const report = await read("get_report", { report: "week" }), same = await read("get_report", { report: "week", day: dayAt(week.from + 3 * DAY, zone) });
  assert.deepEqual(report, same);
  assert.deepEqual([report.first_day, report.event_count, report.other_reports_begin_on], [week.day, 1, []]);
  assert.match((await ask("get_report", { report: "week", day: "2001-01-01" })).error, new RegExp("begin on " + week.day));
  assert.match((await ask("get_report", { report: "month" })).error, /no monthly report yet/);

  // Whatever is asked for, nothing of the rest comes out, and an unknown name says no more than a hidden one.
  const tries = [["list_servers", {}], ["list_servers", { offset: 50 }], ...["hidden-host", "hidden-other", "hidden-new", "hidden-archived", "no-such-server", host.uid, other.id, "%", "' OR 1=1 --", "media-01\u0000"].flatMap(server => [["get_usage_history", { server }], ["list_events", { server, from: "2020-01-01" }]]),
    ["get_usage_history", { server: name, from: "2026-01-01" }], ["list_events", { from: "2020-01-01" }], ["list_events", { from: "2020-01-01", offset: 20 }], ["get_report", { report: "week" }]], unknown = new Set();
  for (const processes of [false, true]) {
    await allow({ usage: true, events: true, processes });
    for (const [tool, args] of tries) {
      const answer = await ask(tool, args), text = JSON.stringify(answer);
      assert.doesNotMatch(text.replace(/"(what|note)":"[^"]*"/g, part => part.includes("hidden-") ? part : ""), /hidden|192\.0\.2/, tool + JSON.stringify(args));
      assert.ok(!text.includes("\\u202e") && !uids.some(uid => text.includes(uid)), "no identifiers");
      if (!processes) assert.doesNotMatch(text, /proc-/, tool);
      if (/hidden|no-such/.test(args.server ?? "")) unknown.add(answer.error);
      await db.execute(sql`UPDATE auth.ai_links SET watch_times = '{}' WHERE connection_id = ${connection.id}`);
    }
  }
  assert.equal(unknown.size, 1);
  const busy = await read("get_usage_history", { server: name });
  assert.deepEqual([busy.busiest_processes_by_cpu, busy.busiest_processes_by_memory], [["proc-ffmpeg", "proc-postgres (address)"], ["proc-postgres (address)", "proc-ffmpeg"]]);
  assert.deepEqual((await read("list_events")).events[0].busiest_processes, ["proc-ffmpeg"]);

  // Even with permission, neither a stale event copy nor a sample awaiting cleanup can be read.
  const past = now - 9 * DAY, stale = [{ name: "expired-task", cpu: 99, memory: 8e10, count: 1 }];
  await db.insert(processes).values({ nodeUid: media.uid, at: new Date(past), list: stale });
  await event(media, "boot", past, 0, {}, { kept: { servers: [], spans: [], processes: [{ uid: media.uid, at: past, list: stale }] } });
  const old = await read("list_events", { server: name, from: dayAt(past, zone), to: dayAt(past, zone) });
  assert.ok(old.events.length > 0);
  assert.doesNotMatch(JSON.stringify(old), /expired-task/);
  assert.doesNotMatch(JSON.stringify(await read("get_usage_history", { server: name, from: dayAt(past, zone) })), /expired-task/);

  // What is wrong with a question is said in words that an assistant can use.
  for (const [tool, args, wanted] of [["get_usage_history", {}, /"server" is missing/], ["get_usage_history", { server: 7 }, /"server" is not valid/], ["get_usage_history", { server: "x".repeat(81) }, /not valid/], ["list_events", { from: "yesterday" }, /2026-01-31/], ["list_events", { from: "2026-02-02", to: "2026-02-01" }, /before/],
    ["list_events", { from: "2999-01-01" }, /future/], ["get_usage_history", { server: name, from: "2020-01-01" }, /2 years/], ["get_report", { report: "day" }, /week or month/], ["get_report", { report: "week", day: "soon" }, /2026-01-31/], ["list_events", { offset: -1 }, /not valid/], ["list_events", { offset: "20" }, /not valid/], ["list_events", { node: "a" }, /Allowed: server/], ["list_servers", [], /object/]])
    assert.match((await ask(tool, args)).error, wanted, tool + JSON.stringify(args));

  // Two names with the same visible prefix must select their own measurements and events.
  const pair = [media, twin].sort((a, b) => a.uid.localeCompare(b.uid)), at = now - 5 * MINUTE;
  for (const [i, node] of pair.entries()) {
    await db.update(nodes).set({ name: "replica-".repeat(9) + i }).where(eq(nodes.uid, node.uid));
    await hours(node, at, at + MINUTE, () => i ? 83 : 12, 1);
    await event(node, "boot", at, 0);
  }
  await allow({ usage: true, events: true, uids: pair.map(node => node.uid) });
  const listed = (await read("list_servers")).servers, from = new Date(at - MINUTE).toISOString();
  assert.equal(listed.length, 2);
  for (const { name: server } of listed) {
    const result = await read("get_usage_history", { server, from });
    assert.deepEqual([result.server, result.cpu_percent.average], [server, server.endsWith(" (2)") ? 83 : 12]);
    assert.deepEqual((await read("list_events", { server, from })).events.map(one => one.server), [server]);
  }
  assert.equal((await ask("get_usage_history", { server: "replica-".repeat(9) + "missing" })).error, [...unknown][0]);
  const wide = "😀".repeat(64);
  await db.update(nodes).set({ name: wide }).where(eq(nodes.uid, pair[1].uid));
  assert.ok((await read("list_servers")).servers.some(one => one.name === wide));
  assert.equal((await read("get_usage_history", { server: wide, from })).cpu_percent.average, 83);

  // Thirty a minute, also when they arrive at once. The reads of the runbooks are counted apart.
  await allow({ usage: true });
  const [{ count: earlier }] = await db.execute(sql`SELECT count(*)::int AS count FROM auth.ai_book_calls WHERE connection_id = ${connection.id}`), many = await Promise.all(Array.from({ length: 36 }, () => ask("list_servers")));
  assert.deepEqual([many.filter(one => one.data).length, many.filter(one => /30 of these a minute/.test(one.error)).length], [30, 6]);
  assert.equal((await db.execute(sql`SELECT count(*)::int AS count FROM auth.ai_book_calls WHERE connection_id = ${connection.id}`))[0].count, earlier + 30, "each read is on record");
  const [after] = await db.select().from(mcpConnections).where(eq(mcpConnections.id, connection.id));
  assert.deepEqual([after.attemptTimes, !!after.lastUsedAt], [[], true]);

  // Turned off, stopped or changed while it was reading: nothing comes out.
  await allow({ usage: true });
  assert.match((await ask("list_servers", {}, () => false)).error, /permissions/);
  const cut = async change => { await allow({ usage: true }); const answer = ask("list_servers", {}, () => true); await change(); return answer; };
  for (let i = 0; i < 5; i++) { const answer = await cut(() => allow(null)); assert.ok(answer.data || /permissions/.test(answer.error)); assert.match((await ask("list_servers")).error, /permissions/); }
  for (const [state, set] of [["revoked", sql`revoked_at = clock_timestamp()`], ["suspended", sql`suspended_at = clock_timestamp()`], ["paused", sql`approved_generation = NULL`]]) {
    const who = state + key, one = await connect(who);
    await allow({ usage: true, events: true, processes: true }, one);
    assert.equal((await names(who)).length, 4);
    await db.execute(sql`UPDATE auth.mcp_connections SET ${set} WHERE id = ${one.id}`);
    assert.deepEqual(await names(who), [], state);
    assert.match((await callMonitoring(who, "list_servers", {}, () => true)).error, /permissions/);
  }
  // Its own token is over after a while, whatever else is still valid.
  await db.execute(sql`UPDATE auth.ai_links SET access_until = now() WHERE connection_id = ${connection.id}`);
  assert.deepEqual([await names(), (await ask("list_servers")).data], [[], undefined]);
  console.log("ok: permissions, names, limits, wording and the record of what an AI reads, with nothing of what is not shared");
} finally {
  await stopUsage();
  for (const id of made) {
    for (const table of ["ai_book_calls", "ai_links"]) await db.execute(sql`DELETE FROM ${sql.raw("auth." + table)} WHERE connection_id = ${id}`);
    await db.delete(mcpConnections).where(eq(mcpConnections.id, id));
  }
  await db.delete(users).where(eq(users.username, "ai-" + key));
  await db.delete(reports);
  await db.delete(marks);
  await db.delete(monitoringSettings);
  if (mine.length) await db.delete(nodes).where(inArray(nodes.uid, mine));
}
process.exit(0);
