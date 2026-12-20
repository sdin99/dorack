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
  if (process.env.MCP_WINDOWS_TEST==="1") {
    try {
      const {windowsPeer}=await import("/test-input/mcp-lab/windows-peer.mjs");
      return await windowsPeer({port:server.address().port,ca,installation,issuer:[...pickup.issuer],
        completion:pickup.ports,reads:[pickup.reads[0]]},onReceipt,pickup);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
  const cwd = mkdtempSync("/tmp/device-");
  const read=pickup?.reads;
  if (read) assert.equal(process.env.MCP_FIRST_READ_TEST,"1");
  const ready=read && createServer(socket=>socket.end());
  let reply = "", output = 0, failure;
  const bootstrap = createServer({ allowHalfOpen: true }, socket => {
    socket.on("data", chunk => reply += chunk);
    socket.on("error", () => {});
    const setup = Buffer.from(JSON.stringify({ port: server.address().port, ca, installation,
      ...(pickup && {issuer:[...pickup.issuer],completion:pickup.ports,reads:read}) }));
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
    if (ready) {
      ready.listen(cwd + "/ready.sock");
      await once(ready,"listening");
    }
    const mode=read ? "first-read" : pickup ? "pickup" : "device";
    const child = spawn("/usr/local/bin/dorack-proof", [mode], { cwd, env: {},
      stdio: [read?"pipe":"ignore","pipe","pipe"], timeout: read ? 63000 : pickup ? 21000 : 11000 });
    const exited=once(child,"close");
    child.stderr.on("data",b=>output+=b.length);
    let started=false;
    child.stdout.on("data",b=>{if(!started) output+=b.length;});
    if(ready){
      started=await Promise.race([once(ready,"connection").then(()=>true),exited.then(()=>false)]);
      if(started){
        try { await pickup.onReady(child); }
        catch(err){ failure??=err; child.kill(); }
        finally { if(!child.stdin.writableEnded) child.stdin.end(); }
      }
    }
    const [code] = await exited;
    await new Promise(resolve => bootstrap.close(resolve));
    if (failure) throw failure;
    assert.equal(output, 0);
    if(read) assert.equal(started,code===0);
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
    if(ready?.listening) ready.close();
    if (bootstrap.listening) bootstrap.close();
    server.closeAllConnections();
    server.close();
    rmdirSync(cwd);
  }
}
