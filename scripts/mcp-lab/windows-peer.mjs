// Inside the disposable tests container. The relay sees TLS records, never
// terminates TLS and does not accept a host, port or command from the device.
import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdirSync} from "node:fs";
import {connect,createServer} from "node:net";

export async function windowsPeer(setup,onReceipt,pickup) {
  assert.equal(process.env.MCP_WINDOWS_TEST,"1");
  assert.equal(process.env.SUMMARY_TEST,"disposable");
  const directory="/tmp/dorack-win";
  mkdirSync(directory,{mode:0o700});
  const servers=[];
  const {promise,resolve,reject}=Promise.withResolvers();
  const deadline=setTimeout(()=>reject(Error("Windows lab deadline")),120000);
  let phase="start", receipt;
  async function control(data) {
    if(phase==="start" && data==="setup"){
      phase="configured";
      return setup;
    }
    if(phase==="configured" && data==="probe"){
      phase="probe";
      return true;
    }
    if(phase==="configured" && data && typeof data==="object"){
      assert.deepEqual(Object.keys(data).sort(),["code","digest","id","peer"]);
      phase="approving";
      await onReceipt(data);
      receipt=data;
      phase="issued";
      return true;
    }
    if(phase==="issued" && data==="barrier" && pickup.trial.hold){
      phase="checking";
      await pickup.monitor.onBarrier();
      phase="held";
      return true;
    }
    if(phase==="issued" && data==="spent" && pickup.trial.stopAt==="spent"){
      phase="checking";
      await pickup.monitor.onSpent();
      phase="spent";
      return true;
    }
    const beforeRestart=pickup.trial.hold?"held":pickup.trial.stopAt==="spent"?"spent":"issued";
    if(phase===beforeRestart && data==="restart"){
      phase="checking";
      await pickup.monitor.onRestart();
      phase="restarting";
      return true;
    }
    if(phase==="restarting" && data==="ready" && !pickup.trial.blocked){
      phase="checking";
      await pickup.onReady();
      await pickup.monitor.onReady();
      await pickup.calls?.ready();
      phase="reading";
      return true;
    }
    const resume=pickup.trial.name==="resume";
    if(phase==="reading" && resume && data==="review"){
      phase="checking";
      await pickup.calls.review();
      phase="reviewed";
      return true;
    }
    const retry=resume || pickup.trial.name==="lost-read";
    if(retry && data==="retry" && phase===(resume?"reviewed":"reading")){
      phase="checking";
      await pickup.calls.retry();
      phase="retrying";
      return true;
    }
    const done=retry?"retrying":pickup.trial.blocked?"restarting":"reading";
    if(phase===done && data==="finish"){
      phase="finished";
      return true;
    }
    throw Error("unexpected lab message");
  }
  async function listen(role,accept) {
    const server=createServer(socket=>{
      socket.on("error",()=>socket.destroy());
      socket.setTimeout(13000,()=>socket.destroy());
      accept(socket);
    });
    servers.push(server);
    server.listen(directory+"/"+role);
    await once(server,"listening");
  }
  try{
    for(const [role,port] of [["register",setup.port],["complete",setup.completion[0]],["read",setup.reads[0]]]){
      await listen(role,peer=>{
        const upstream=connect({host:"127.0.0.1",port});
        upstream.on("error",()=>peer.destroy());
        peer.on("close",()=>upstream.destroy());
        for(const stream of [peer,upstream]){
          let bytes=0;
          stream.on("data",chunk=>{if((bytes+=chunk.length)>65536){peer.destroy();upstream.destroy();}});
        }
        peer.pipe(upstream).pipe(peer);
      });
    }
    await listen("control",socket=>{
      let body="";
      socket.on("data",function frame(chunk){
        body+=chunk.toString("ascii");
        if(body.length>2048) return socket.destroy();
        if(!body.includes("\n")) return;
        socket.off("data",frame);
        Promise.resolve().then(()=>control(JSON.parse(body))).then(answer=>{
          const final=phase;
          socket.end(JSON.stringify(answer),()=>{
            if(final==="probe") resolve({probe:true});
            if(final==="finished") resolve({...receipt,completion:pickup.trial.blocked?"blocked":"complete"});
          });
        }).catch(()=>{socket.destroy();reject(Error("private control failed"));});
      });
    });
    console.log("ok: Windows lab ready");
    return await promise;
  } finally {
    clearTimeout(deadline);
    for(const server of servers)server.close();
  }
}
