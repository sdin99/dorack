import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync } from "node:fs";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { listen } from "./proof.mjs";

// Bootstrap trust before registration. Only public CA material goes in.
// The code comes back on the private UI socket, never the pickup ticket.
export async function device(identity, ca, installation, onReceipt, pickup) {
  const server = await listen(identity,pickup);
  const cwd = mkdtempSync("/tmp/device-");
  let reply = "", output = 0, failure;
  const bootstrap = createServer({ allowHalfOpen: true }, socket => {
    socket.on("data", chunk => reply += chunk);
    socket.on("error", () => {});
    const setup = Buffer.from(JSON.stringify({ port: server.address().port, ca, installation,
      ...(pickup && {issuer:[...pickup.issuer],completion:pickup.ports}) }));
    const size = Buffer.alloc(2);
    size.writeUInt16BE(setup.length);
    socket.write(Buffer.concat([size, setup]));
    socket.on("end", async () => {
      try {
        if (reply) await onReceipt(JSON.parse(reply));
      } catch (err) { failure = err; }
      finally { socket.end(Buffer.of(failure ? 1 : 0)); }
    });
  });
  try {
    bootstrap.listen(cwd + "/device.sock");
    await once(bootstrap, "listening");
    const child = spawn("/usr/local/bin/dorack-proof", [pickup ? "pickup" : "device"], { cwd, env: {},
      stdio: ["ignore","pipe","pipe"], timeout: pickup ? 21000 : 11000 });
    for (const stream of [child.stdout,child.stderr]) stream.on("data", b => output += b.length);
    const [code] = await once(child, "close");
    await new Promise(resolve => bootstrap.close(resolve));
    if (failure) throw failure;
    assert.equal(output, 0);
    assert([0,1].includes(code) || (pickup?.ports && code===2));
    if (pickup) {
      assert(reply);
      const receipt = JSON.parse(reply);
      assert.deepEqual(Object.keys(receipt).sort(),["code","digest","id","peer"]);
      if (pickup.ports) return {...receipt,completion:["complete","denied","pending"][code]};
      return {...receipt,received:code===0};
    }
    if (code) { assert(!reply); return null; }
    return JSON.parse(reply);
  } finally {
    if (bootstrap.listening) bootstrap.close();
    server.closeAllConnections();
    server.close();
    rmdirSync(cwd);
  }
}
