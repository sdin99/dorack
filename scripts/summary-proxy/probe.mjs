// Executed only over a private "compose exec -T" pipe. No HTTP listener.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Agent, request } from "node:https";
import { request as plain } from "node:http";
import { checkServerIdentity } from "node:tls";
import { connect } from "node:net";

const ca = readFileSync("/cert.pem");
const pool = new Agent({ keepAlive: true, maxSockets: 1 });
let heldSocket;
const role = process.argv[2];
const direct = role === "peer";
const management = role === "admin";
const address = direct ? "198.51.100.3" : management ? "203.0.113.2" : "192.0.2.2";

function reach(host, port) {
  return new Promise(resolve => {
    const socket = connect({ host, port });
    const done = ok => { socket.destroy(); resolve(ok); };
    socket.setTimeout(800, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function send({ path = "/api/v1/status-summary", method = "GET", headers, body, keep, untrusted, name, wrongName, plain: clear }) {
  const servername = name ?? (management ? "admin.example.com" : "summary.example.com");
  return new Promise(resolve => {
    const req = (direct || clear ? plain : request)({
      hostname: address, port: direct ? 3001 : 8443, method, path,
      ...(wrongName && { checkServerIdentity: (_, cert) => checkServerIdentity("other.example.com", cert) }),
      ca: untrusted ? [] : ca, servername, ALPNProtocols: ["http/1.1"],
      agent: keep ? pool : false, headers: { host: servername + ":8443", ...headers },
    }, res => {
      const reused = req.reusedSocket && res.socket === heldSocket;
      if (keep) heldSocket = res.socket;
      const tls = res.socket.encrypted === true;
      let data = "";
      res.on("data", b => { data += b; });
      res.on("error", () => resolve({ error: "response" }));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, data,
        reused, protocol: res.httpVersion, tls }));
    });
    req.setTimeout(9000, () => req.destroy());
    req.on("error", err => resolve({ error: err.code ?? "transport" }));
    req.end(body);
  });
}

for await (const line of createInterface({ input: process.stdin })) {
  const input = JSON.parse(line);
  const result = input.isolation
    ? await Promise.all([reach("198.51.100.3", 3001), reach(management ? "192.0.2.2" : "203.0.113.2", 8443), reach(address, 80)])
    : input.batch ? await Promise.all(input.batch.map(send)) : await send(input);
  process.stdout.write(JSON.stringify(result) + "\n");
}
pool.destroy();
