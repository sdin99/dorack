import { rmSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

export function proxyAdapter(product, compose, allow) {
  const run = (...args) => compose("exec", "-T", "proxy", ...args);
  const shell = command => run("sh", "-ec", command);
  if (product === "nginx") {
    if (!run("nginx", "-v").endsWith("nginx/1.30.9")) throw Error("version");
    return {
      parseLogs: nginxLogs,
      edge404: r => r.status === 404 && !r.headers.location && r.data.includes("<title>404 Not Found</title>"),
      route(open) {
        // Only the host runner writes this file. Confirm what the worker sees.
        if (open) writeFileSync(allow, "", { flag: "wx" });
        else rmSync(allow);
        shell(open ? "test -f /tls/allow" : "test ! -e /tls/allow");
      },
      async reload() {
        // Observe graceful reload separately from emergency closure.
        const children = () => run("cat", "/proc/1/task/1/children").split(/\s+/);
        const old = children();
        shell("kill -HUP 1");
        for (let i = 0; i < 30; i++) {
          await wait(100);
          if (children().some(pid => pid && !old.includes(pid))) return;
        }
        throw Error("reload");
      },
    };
  }
  if (run("traefik", "version").match(/Version:\s+([\d.]+)/)?.[1] !== "3.8.2") throw Error("version");
  return {
    parseLogs: traefikLogs,
    edge404: r => r.status === 404 && !r.headers.location && r.data.trim() === "404 page not found",
    async route(open) {
      shell(open ? "cp /config/summary.yml /tmp/routes/summary.yml"
        : "mv /tmp/routes/summary.yml /tmp/closed.yml");
      await wait(1200); // Traefik watches a dynamic configuration directory.
    },
  };
}

// Only access records participate in routing evidence. All raw output,
// including native errors, is independently scanned for fixture markers.
export function nginxLogs(content) {
  const records = [], errors = [];
  for (const line of content.split(/\r?\n/).filter(Boolean)) {
    const match = /^\{"status":"(\d{3})","upstream":"(-|\d{3})"\}$/.exec(line);
    if (!match) {
      if (!/^\d{4}\/\d\d\/\d\d .*\[(error|crit|alert|emerg)\]/.test(line)) throw Error("unknown log");
      errors.push(line);
    } else {
      records.push({ status: Number(match[1]), origin: match[2] === "-" ? 0 : Number(match[2]) });
    }
  }
  return { records, errors };
}

export function traefikLogs(content) {
  const fields = new Set(["level", "time", "msg", "DownstreamStatus", "OriginStatus"]);
  const records = content.split(/\r?\n/).filter(Boolean).map(line => {
    const row = JSON.parse(line);
    if (Object.keys(row).some(k => !fields.has(k)) || !Number.isInteger(row.DownstreamStatus) ||
        (row.OriginStatus != null && !Number.isInteger(row.OriginStatus))) throw Error("unknown log");
    return { status: row.DownstreamStatus, origin: row.OriginStatus ?? 0 };
  });
  return { records };
}
