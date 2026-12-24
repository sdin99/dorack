import { rmSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

export function proxyAdapter(product, compose, allow) {
  const run = (...args) => compose("exec", "-T", "proxy", ...args);
  const shell = command => run("sh", "-ec", command);
  const gate = {
    initiallyClosed: true,
    route(open) {
      // Only the host runner writes this file. Confirm what the worker sees.
      if (open) writeFileSync(allow, "", { flag: "wx" });
      else rmSync(allow);
      shell(open ? "test -f /tls/allow" : "test ! -e /tls/allow");
    },
  };
  if (product === "caddy") {
    if (run("caddy", "version").split(" ")[0] !== "v2.11.9") throw Error("version");
    return {
      ...gate,
      parseLogs: caddyLogs,
      errorMessage: line => JSON.parse(line).msg,
      edge404: r => r.status === 404 && !r.headers.location && r.data === "closed",
      isOutage: (line, status) => {
        const event = JSON.parse(line);
        return event.logger === "http.log.error.contract" && event.status === status &&
          typeof event.msg === "string" && event.msg.length > 0;
      },
    };
  }
  if (product === "nginx") {
    if (!run("nginx", "-v").endsWith("nginx/1.30.9")) throw Error("version");
    return {
      parseLogs: nginxLogs,
      edge404: r => r.status === 404 && !r.headers.location && r.data.includes("<title>404 Not Found</title>"),
      ...gate,
      isOutage: line => line.includes("upstream"),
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

export function caddyLogs(content) {
  const records = [], errors = [];
  const fields = new Set(["ts", "level", "logger", "msg", "status", "source", "origin"]);
  for (const line of content.split(/\r?\n/).filter(Boolean)) {
    const row = JSON.parse(line);
    if (row.logger !== "http.log.access.contract") {
      if (!["info", "warn", "error"].includes(row.level) || typeof row.msg !== "string" ||
          row.logger?.startsWith("http.log.access") || "source" in row || "origin" in row) throw Error("unknown log");
      if (row.level === "error") errors.push(line);
      continue;
    }
    const { status, source, origin } = row;
    if (Object.keys(row).some(k => !fields.has(k)) || !Number.isInteger(status)) throw Error("unknown fields");
    if (source === "edge" && status === 404 && origin === undefined) {
      records.push({ status, origin: 0 });
    } else if (source === "proxy" && ["number", "string"].includes(typeof origin) &&
        /^[1-5]\d\d$/.test(String(origin))) {
      records.push({ status, origin: Number(origin) });
    } else if (source === "proxy" && origin === undefined && [502, 503, 504].includes(status)) {
      records.push({ status, origin: null });
    } else {
      throw Error("missing routing evidence");
    }
  }
  return { records, errors };
}
