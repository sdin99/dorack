// Disposable reader child. Only generated server material, the read login
// and a per-run digest secret arrive on IPC. Never load the product entrypoint.
import {once} from "node:events";
import {channel} from "node:diagnostics_channel";
import {randomBytes} from "node:crypto";

if (!process.send || process.env.MCP_FIRST_READ_TEST!=="1") throw Error("First-read lab only");
const [{identity,password,secret}]=await once(process,"message");
Object.assign(process.env,{
  POSTGRES_HOST:"postgres",POSTGRES_DB:"summary_c1_test",POSTGRES_USERNAME:"mcp_reader",
  POSTGRES_PASSWORD:password,SORACK_AUTH_SECRET:secret,
  SORACK_GIT_TOKEN_KEY:randomBytes(32).toString("base64"),SORACK_HEALTH_ENABLED:"true",
  SORACK_SUMMARY_API_ENABLED:"false"
});
const {db}=await import("./dist/db/index.js");
const {sql}=await import("drizzle-orm");
const {listenMcp}=await import("./dist/lib/mcp-transport.js");
const [login]=await db.execute(sql`SELECT current_user AS role`);
if(login.role!=="mcp_reader") process.exit(1);
let drop=false;
// Observe only the method and status. For one fault fixture discard a
// committed response before a single byte is sent, without copying its body.
channel("http.server.request.start").subscribe(({request:req,response:res})=>{
  const method=req.method;
  res.once("close",()=>process.send({method,status:res.writableFinished?res.statusCode:0}));
  if(drop && method==="GET"){
    drop=false;
    const end=res.end;
    res.end=function(...args){
      if(this.statusCode!==200) return end.apply(this,args);
      this.destroy();
      return this;
    };
  }
});
const server=await listenMcp(identity);
process.on("message",msg=>{
  if(msg==="drop"){
    drop=true;
    process.send("armed");
  }
});
process.on("disconnect",async()=>{await server.close();process.exit(0);});
process.send({port:server.port});
