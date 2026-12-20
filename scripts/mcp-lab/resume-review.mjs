// One ephemeral management session over private IPC. No network listener,
// registration password, reader token or external API route.
import assert from "node:assert/strict";
import {once} from "node:events";
import {randomBytes} from "node:crypto";

if(!process.send || process.env.MCP_REVIEW_TEST!=="1")throw Error("review fixture only");
// No stack, SQL text or parameters on the parent channel, even on failure.
let stage=10;
process.on("uncaughtException",err=>{
  process.exit(err.cause?.code==="42501"?stage+10:stage);
});
const [{password,secret,cookie,id}]=await once(process,"message");
Object.assign(process.env,{
  POSTGRES_HOST:"postgres",POSTGRES_DB:"summary_c1_test",POSTGRES_USERNAME:"mcp_reviewer",
  POSTGRES_PASSWORD:password,SORACK_AUTH_SECRET:secret,SORACK_SUMMARY_API_ENABLED:"false",
  SORACK_GIT_TOKEN_KEY:randomBytes(32).toString("base64")
});
const {previewMcpResume,resumeMcpConnection}=await import("./dist/lib/mcp-control.js");
stage=11;
const stale=await previewMcpResume(cookie,id);
assert(stale);
const next=once(process,"message");
process.send("previewed");
const [signal]=await next;
assert.equal(signal,"stopped");
stage=12;
assert.equal(await resumeMcpConnection(cookie,id,stale),false);
const fresh=await previewMcpResume(cookie,id);
stage=13;
assert(fresh && fresh.count===stale.count);
assert.equal(await resumeMcpConnection(cookie,id,fresh),true);
assert.equal(await resumeMcpConnection(cookie,id,fresh),false);
process.exit(0);
