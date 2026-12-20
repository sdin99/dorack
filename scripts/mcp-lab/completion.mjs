// Separate, disposable HTTPS child. The coordinator passes only the temporary
// listener identity, pinned issuer, restricted login and fixed fault selector.
import {createServer} from "node:https";
import {createHash,X509Certificate} from "node:crypto";
import {once} from "node:events";
import postgres from "postgres";

if (!process.send || process.env.MCP_COMPLETION_TEST!=="1") throw Error("Completion lab only");
const host="mcp.example.com";
const hash=value=>createHash("sha256").update(value).digest("hex");
const live=x=>x.validFromDate.getTime()<=Date.now() && Date.now()<x.validToDate.getTime();
const purpose=(x,n)=>!x.ca && x.keyUsage?.length===1 && x.keyUsage[0]==="1.3.6.1.5.5.7.3."+n;
const headers=new Set(["host","connection","content-length"]);
const [setup]=await once(process,"message");
const {server,ca,password,fault}=setup;
const db=postgres({host:"postgres",database:"summary_c1_test",username:"completion_app",password,
  onnotice(){},max:2,connection:{statement_timeout:5000,lock_timeout:4500}});
const issuer=new X509Certificate(ca), identity=new X509Certificate(server.cert);
if (!issuer.ca || !identity.checkHost(host,{subject:"never",wildcards:false}) ||
    !purpose(identity,1) || !live(identity) || !live(issuer)) process.exit(1);
const [{actor}]=await db`SELECT current_user AS actor`;
if(actor!=="completion_app") process.exit(1);

let posts=0, gets=0;
const listener=createServer({...server,ca,requestCert:true,rejectUnauthorized:true,
  minVersion:"TLSv1.3",maxVersion:"TLSv1.3",maxHeaderSize:2048,handshakeTimeout:3000,
  headersTimeout:3000,requestTimeout:5000},(req,res)=>{
  const s=req.socket;
  const reply=code=>{
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(code,{"Cache-Control":"no-store",Connection:"close",
      ...(code===204 ? {} : {"Content-Length":0})});
    res.end();
  };
  if (!s.authorized || s.isSessionReused() || s.servername!==host ||
      req.url!=="/complete" || !["POST","GET"].includes(req.method) || req.httpVersion!=="1.1" ||
      req.headers.host!==host+":"+listener.address().port ||
      (req.headers["content-length"]??"0")!=="0" ||
      !Object.entries(req.headersDistinct).every(([k,v])=>headers.has(k) && v.length===1))
    return reply(403);
  const cert=s.getPeerX509Certificate();
  if (!cert || !purpose(cert,2) || !cert.checkIssued(issuer) || !cert.verify(issuer.publicKey))
    return reply(403);
  const valid=()=>!s.destroyed && !res.destroyed && live(cert) && live(identity) && live(issuer);
  if(!valid()) return reply(403);
  const peer=hash(cert.publicKey.export({format:"der",type:"spki"}));
  const leaf=hash(cert.raw);
  const write=req.method==="POST";
  async function run(){
    if(write) posts++; else gets++;
    const inject=write && posts===1;
    const retry=write && posts===2 && fault==="retry-lost";
    let status;
    try {
      if (!write && (fault==="unknown" || (fault==="transient" && gets===1))) throw Error("fixture unavailable");
      if (inject && fault==="before") {
        // The device has proved possession of the leaf on this connection.
        const resume=once(process,"message");
        process.send("before");
        await resume;
      }
      const state=await db.begin(async tx=>{
        const [row]=write
          ? await tx`SELECT completion.confirm(${peer},${leaf}) AS state`
          : await tx`SELECT completion.status(${peer},${leaf}) AS state`;
        if(!valid()) throw Error("connection closed");
        if(inject && ["rollback","hold-rollback","retry-lost"].includes(fault) && row.state==="complete")
          throw Error("cancelled");
        return row.state;
      });
      status=state==="complete" ? 204 : !write && state==="pending" ? 202 : 403;
    } catch(e) {
      status=e.code==="P0502" ? 403 : 503;
      if (/^[0-9A-Z]{5}$/.test(e.code)) process.send({sqlCode:e.code});
    }
    // Report only the method and decision to the fixture harness.
    process.send({verb:req.method,status});
    // The coordinator checks committed state over an independent connection
    // before terminating the creator. Never send an HTTP reply here.
    if(inject && ["hold-commit","hold-rollback"].includes(fault)){
      res.once("close",()=>process.send?.("held-closed"));
      process.send("held");
      return;
    }
    if(status===204 && (retry || (inject && ["lost","unknown","transient"].includes(fault)))){
      const resume=once(process,"message");
      process.send("committed");
      await resume;
      return res.destroy();
    }
    if(!valid()) return res.destroy();
    reply(status);
  }
  void run().catch(()=>res.destroy());
});
listener.maxRequestsPerSocket=1;
listener.maxConnections=16;
listener.on("tlsClientError",()=>process.send("tlsDenied"));
listener.setTimeout(10000,s=>s.destroy());
listener.on("clientError",(_err,s)=>s.destroy());
for(const event of ["upgrade","connect"]) listener.on(event,(_req,s)=>s.destroy());
for(const event of ["checkContinue","checkExpectation"]) listener.on(event,(_req,res)=>res.destroy());
process.on("disconnect",()=>process.exit(0));
listener.listen(0,"127.0.0.1");
await once(listener,"listening");
process.send({port:listener.address().port});
