// Run only in the private, disposable permissions Compose project.
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { request } from "node:http";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import postgres from "postgres";

assert.equal(process.env.SUMMARY_TEST,"disposable");
assert.equal(process.env.POSTGRES_HOST,"postgres");
assert.equal(process.env.POSTGRES_DB,"summary_c1_test");
const sql=postgres({ host:"postgres",user:"lab",database:"summary_c1_test",password:process.env.POSTGRES_PASSWORD });
const random=()=>randomBytes(32).toString("base64url");
const password=random(), ui="https://admin.example.com", host="mcp.example.com", resource="https://"+host+"/mcp";
const child=spawn(process.execPath,["dist/server.js"],{stdio:"ignore",env:{...process.env,
  DORACK_ADMIN_PASSWORD:password,DORACK_AUTH_SECRET:random(),DORACK_COOKIE_SECURE:"true",
  DORACK_SUMMARY_API_ENABLED:"true",DORACK_SUMMARY_HOST:host,DORACK_SUMMARY_TRUSTED_PROXY_IP:"127.0.0.1",
  DORACK_MCP_UI_ORIGIN:ui}});
let cookie="";
async function call(path,status=200,data,extra={},external=true){
  const encoded=data instanceof URLSearchParams;
  const body=data===undefined?"":encoded?data.toString():JSON.stringify(data);
  const response=await new Promise((resolve,reject)=>{
    const req=request({hostname:"127.0.0.1",port:3001,method:data===undefined?"GET":"POST",path,
      headers:{host:external?host:"admin.example.com",...(external?{"x-forwarded-proto":"https",
        "x-forwarded-for":"192.0.2.8"}:{cookie,origin:ui,"x-dorack-ui":"ai"}),
        ...(body?{"content-type":encoded?"application/x-www-form-urlencoded":"application/json"}:{}),...extra}},
      res=>{let s="";res.on("data",x=>s+=x);res.on("end",()=>resolve({status:res.statusCode,
        headers:res.headers,body:s?JSON.parse(s):null}))});
    req.on("error",reject);req.end(body);
  });
  assert.equal(response.status,status,path.split("?")[0]);
  return response;
}
const admin=async(path,data,status=200,headers={})=>(await call("/api/ai"+path,status,data,headers,false)).body;
const redirect_uri="http://127.0.0.1:42312/callback";
const verifier=random();
const challenge=createHash("sha256").update(verifier).digest("base64url");
const register=(uri,expected)=>call("/oauth/register",expected,{redirect_uris:[uri],token_endpoint_auth_method:"none"});
const rpc=(token,method,params={},expected=200)=>call("/mcp",expected,{jsonrpc:"2.0",id:1,method,params},
  {authorization:"Bearer "+token}).then(r=>r.body);
const params={name:"get_status_summary",arguments:{}};
const version="2026-07-28";
const _meta={"io.modelcontextprotocol/protocolVersion":version,"io.modelcontextprotocol/clientCapabilities":{}};
const modernMessage=(method,input={})=>({jsonrpc:"2.0",id:"probe",method,params:{...input,_meta}});
const modern=async(token,method,input={},status=200,headers={})=>
  (await call("/mcp",status,modernMessage(method,input),{authorization:"Bearer "+token,
    "mcp-protocol-version":version,"mcp-method":method,
    ...(method==="tools/call"?{"mcp-name":input.name}:{}),...headers})).body;
try{
  for(let n=0;n<100;n++){
    if(child.exitCode!==null)throw Error("test server exited");
    if(await fetch("http://127.0.0.1:3001/api/health").then(r=>r.ok).catch(()=>false))break;
    await delay(100);
  }
  cookie=(await call("/api/auth/login",200,{username:"lab",password},{},false)).headers["set-cookie"][0].split(";")[0];
  const rows=await sql`INSERT INTO inventory.nodes(id,type,name) VALUES ('ss-a','vm','private-a'),
    ('ss-b','vm','private-b'),('ss-c','vm','private-c') RETURNING uid`;
  const uids=rows.slice(0,2).map(x=>x.uid);
  const ready=await admin("");
  assert.equal(ready.endpoint,resource);
  assert.deepEqual(ready.missing,[]);
  await admin("",undefined,403,{"x-dorack-ui":"other"});
  await admin("/preview",{uids,expires:Date.now()+60000},403,{origin:"https://other.example.com"});
  await call("/api/inventory",404);
  await call("/mcp",401,{});
  await call("/mcp",403,{},{origin:"https://other.example.com"});
  await call("/mcp",404,{},{"x-forwarded-proto":"http"});
  assert.equal((await call("/.well-known/oauth-protected-resource/mcp")).body.resource,resource);
  assert.equal((await call("/.well-known/oauth-authorization-server")).body.issuer,"https://"+host);
  await register("https://other.example.com/callback",400);
  await register("https://claude.ai/api/mcp/auth_callback",201);
  const client_id=(await register(redirect_uri,201)).body.client_id;
  const q={client_id,resource,redirect_uri,state:random(),code_challenge:challenge,
    code_challenge_method:"S256",response_type:"code"};
  const authorize=async(options={},status=302)=>{
    const r=await call("/oauth/authorize?"+new URLSearchParams({...q,...options}),status);
    if(status!==302)return;
    const url=new URL(r.headers.location);
    assert.equal(url.origin,ui);
    return new URLSearchParams(url.hash.slice(1)).get("request");
  };
  await authorize({resource:ui},400);
  await authorize({code_challenge_method:"plain"},400);
  await authorize({redirect_uri:"https://other.example.com/"},400);
  const ticket=await authorize();
  assert.equal((await admin("/request",{ticket})).callback,redirect_uri);
  const expires=Date.now()+3600000;
  const preview=await admin("/preview",{ticket,uids,expires});
  const approve={ticket,uids,expires,password,confirm:true,proof:preview.proof};
  await admin("/approve",{...approve,password:"wrong"},403);
  await admin("/approve",{...approve,uids:rows.map(x=>x.uid)},409);
  const url=new URL((await admin("/approve",approve)).url);
  assert.equal(url.searchParams.get("state"),q.state);
  await admin("/approve",approve,409);
  const grant={code:url.searchParams.get("code"),grant_type:"authorization_code",client_id,resource,redirect_uri,code_verifier:verifier};
  const exchange=async (p,status=200)=>(await call("/oauth/token",status,new URLSearchParams(p))).body;
  await exchange({...grant,code_verifier:random()},400);
  const auth=await exchange(grant);
  await exchange(grant,400);
  const release=JSON.parse(readFileSync("./dist/distribution.json","utf8"));
  const init=async protocolVersion=>(await rpc(auth.access_token,"initialize",{protocolVersion})).result;
  const current=await init("2025-11-25");
  assert.equal(current.serverInfo.websiteUrl,release.publicSource || undefined);
  assert.equal((await init("2025-03-26")).serverInfo.websiteUrl,undefined);
  assert.deepEqual((await rpc(auth.access_token,"tools/list")).result.tools.map(x=>x.name),[params.name]);
  assert((await rpc(auth.access_token,"tools/call",{...params,arguments:{uids}})).error);
  const result=await rpc(auth.access_token,"tools/call",params);
  assert.deepEqual(result.result.structuredContent,{ok:0,warn:0,err:0,unknown:0,unmonitored:2,maintenance:0});
  assert(!JSON.stringify(result).includes("private"));
  const token=auth.access_token;
  assert.equal((await call("/mcp",405,undefined,{authorization:"Bearer "+token})).headers.allow,"POST");
  const discovery=(await modern(token,"server/discover",{},200,{"content-type":"Application/JSON; charset=utf-8"})).result;
  assert.equal(discovery.resultType,"complete");
  assert.equal(discovery._meta["io.modelcontextprotocol/serverInfo"].websiteUrl,release.publicSource || undefined);
  assert.equal(discovery.supportedVersions[0],version);
  assert.equal(discovery.ttlMs,0);
  const listing=(await modern(token,"tools/list")).result;
  assert.deepEqual(listing.tools.map(t=>t.name),[params.name]);
  assert.equal(listing.cacheScope,"private");
  assert.equal((await modern(token,"unknown",{},404)).error.code,-32601);
  await modern(token,"tools/list",{},415,{"content-type":"text/plain"});
  assert.equal((await modern(token,"tools/call",params,400,{"mcp-name":"other"})).error.code,-32020);
  assert.equal((await modern(token,"tools/call",{...params,arguments:{uids}},400)).error.code,-32602);
  const counts=(await modern(token,"tools/call",params)).result;
  assert.deepEqual(counts.structuredContent,result.result.structuredContent);
  assert(!JSON.stringify(counts).includes("private"));
  const refresh={client_id,refresh_token:auth.refresh_token,grant_type:"refresh_token"};
  const fresh=await exchange(refresh);
  await rpc(auth.access_token,"tools/list",{},401);
  await rpc(fresh.access_token,"tools/call",params);
  const bookResource=resource+"/runbooks";
  const bookRpc=async (token,method,params={},status=200)=>(await call("/mcp/runbooks",status,
    {jsonrpc:"2.0",id:2,method,params},{authorization:"Bearer "+token,"x-forwarded-for":"192.0.2.18"})).body;
  assert.equal((await call("/.well-known/oauth-protected-resource/mcp/runbooks")).body.resource,bookResource);
  await bookRpc(fresh.access_token,"tools/list",{},401);
  await admin("/books",{id:(await admin("")).rows[0].id},409);
  const bTicket=await authorize({resource:bookResource,scope:"runbooks"});
  assert.equal((await admin("/request",{ticket:bTicket})).books,true);
  const bPreview=await admin("/preview",{ticket:bTicket,uids,expires});
  const consent={...approve,ticket:bTicket,proof:bPreview.proof,overlap:true};
  await admin("/approve",consent,409);
  const bUrl=new URL((await admin("/approve",{...consent,books:true})).url);
  const bGrant={...grant,code:bUrl.searchParams.get("code")};
  await exchange(bGrant,400);
  const bAuth=await exchange({...bGrant,resource:bookResource});
  const bt=bAuth.access_token;
  await rpc(bt,"tools/list",{},401);
  assert.equal(bAuth.scope,"runbooks");
  const list=async()=>(await bookRpc(bt,"tools/list")).result.tools.map(t=>t.name);
  assert.deepEqual(await list(),[params.name]);
  const id=(await admin("")).rows.find(r=>r.books).id;
  const currentBooks=()=>admin("/books",{id});
  const book=async(name,args={})=>{
    const result=await bookRpc(bt,"tools/call",{name,arguments:args});
    assert(!result.error && !result.result.isError);
    assert.deepEqual(JSON.parse(result.result.content[0].text),result.result.structuredContent);
    return result.result.structuredContent;
  };
  const modernBook=async(name,args)=> (await call("/mcp/runbooks",200,modernMessage("tools/call",
    {name,arguments:args}),{authorization:"Bearer "+bt,
    "mcp-protocol-version":version,"mcp-method":"tools/call","mcp-name":name,
    "x-forwarded-for":"192.0.2.18"})).body;
  const failure=async(name,args,modern=false)=>{
    const response=modern ? await modernBook(name,args) : await bookRpc(bt,"tools/call",{name,arguments:args});
    assert.equal(response.error,undefined);
    const {result}=response;
    if(modern) assert.equal(result.resultType,"complete");
    assert.equal(result.isError,true);
    assert.equal(result.structuredContent,undefined);
    assert.equal(result.content.length,1);
    assert.equal(result.content[0].type,"text");
    const feedback=result.content[0].text;
    assert.match(feedback,/permission.*latest document.*change history/i);
    assert.match(feedback,/never retry a write automatically/i);
    assert.doesNotMatch(feedback,/private-|token=|Restore service|ss-a|[a-f0-9]{64}/i);
    return feedback;
  };
  const seed=async(title,markdown,nodeRefs=["ss-a"])=>
    (await call("/api/runbooks",201,{title,markdown,nodeRefs},{},false)).body.id;
  const source="Check usage.\n\n~~~\nprivate-code\n~~~\n\n[private-link](https://example.com)";
  const doc=await seed("Restore service",source);
  await seed("Outside","See also [[node:ss-c]]");
  await seed("Mixed","Both.",["ss-a","ss-c"]);
  await seed("Orphan","No target.",[]);
  await seed("Filtered","Check 192.0.2.1");
  await seed("Excluded","Never read.");
  const base={id,revision:(await currentBooks()).revision,policy:{read:true,create:"propose",edit:"direct",
    auto:false,uids:[uids[0]],exclude:[]}};
  const available=await admin("/books-preview",base);
  assert.deepEqual(available.docs.map(d=>d.title).sort(),["Excluded","Restore service"]);
  assert(!/private-code|private-link|example\.com/.test(JSON.stringify(available)));
  base.policy.exclude=[available.docs.find(d=>d.title==="Excluded").uid];
  await admin("/books-apply",{...base,proof:available.proof,password},409);
  const apply=async()=>{
    const {proof}=await admin("/books-preview",base);
    await admin("/books-apply",{...base,proof,password:random()},403);
    await admin("/books-apply",{...base,proof,password});
    base.revision=(await currentBooks()).revision;
  };
  await apply();
  await seed("Next document","Check backlog.");
  assert.deepEqual(await list(),[params.name,"search_runbooks","read_runbook","create_runbook","update_runbook"]);
  const tools=(await bookRpc(bt,"tools/list")).result.tools;
  assert.match(tools.find(t=>t.name==="update_runbook").description,/client may still require confirmation/i);
  assert.match(tools.find(t=>t.name==="create_runbook").description,/proposal for human review/i);
  const malformed=await bookRpc(bt,"tools/call",{name:"read_runbook",arguments:{ref:12}});
  assert.equal(malformed.error.code,-32602);
  const found=await book("search_runbooks");
  assert.deepEqual(found.items.map(x=>x.title),["Restore service"]);
  const ref=found.items[0].ref;
  const read=await book("read_runbook",{ref});
  assert.equal(read.sections[0].text,"Check usage.");
  assert(!/private-|ss-a|example\.com/.test(JSON.stringify(read)));
  const patch={mode:"direct",request_id:random(),ref,before:"Check usage.",after:"Observe the trend."};
  assert.equal((await book("update_runbook",patch)).state,"applied");
  assert.equal((await book("update_runbook",patch)).state,"applied");
  const stale=await failure("read_runbook",{ref});
  const content=async()=>(await sql`SELECT markdown FROM docs.runbooks WHERE id=${doc}`)[0].markdown;
  assert.equal(await content(),source.replace(patch.before,patch.after));
  const create={mode:"propose",request_id:random(),title:"New checklist",text:"Review the queue."};
  assert.deepEqual(await book("create_runbook",create),{state:"pending"});
  await bookRpc(bt,"tools/call",{name:"search_runbooks"},429);
  const history=(await currentBooks()).history;
  assert.equal(history.length,2);
  const decide=(change,decision,status)=>admin("/books-review",{id,change,decision,revision:base.revision},status);
  await decide(history[1].id,"undo");
  assert.equal(await content(),source);
  await decide(history[0].id,"approve");
  await decide(history[0].id,"approve",409);
  assert.equal((await sql`SELECT id FROM docs.runbooks WHERE title=${create.title}`).length,1);
  // Start another quota window in this disposable fixture.
  await sql`UPDATE auth.mcp_connections SET attempt_times='{}' WHERE id=${id}`;
  // The same proposal can now report its applied state, never a second insert.
  const approved=await book("create_runbook",create);
  assert.equal(approved.state,"applied");
  assert.equal(approved.searchInclusion,"review_required");
  assert.equal(await failure("read_runbook",{ref:"0".repeat(64)},true),stale);
  assert.equal(await failure("update_runbook",{...patch,request_id:random()}),stale);
  base.policy={...base.policy,create:"direct"};
  await apply();
  const fixed={...create,mode:"direct",request_id:random(),title:"Fixed checklist"};
  const created=await book("create_runbook",fixed);
  assert.equal(created.state,"applied");
  assert.equal(created.searchInclusion,"review_required");
  assert.match(created.message,/reapply.*do not create it again/i);
  assert.deepEqual(await book("create_runbook",fixed),created);
  assert.equal((await book("search_runbooks",{query:fixed.title})).items.length,0);
  assert.equal((await sql`SELECT id FROM docs.runbooks WHERE title=${fixed.title}`).length,1);
  await sql`UPDATE auth.mcp_connections SET attempt_times='{}' WHERE id=${id}`;
  base.policy={...base.policy,auto:true,edit:"propose",create:"direct"};
  await apply();
  const future=await seed("Later guide","Before.");
  const modernSearch=(await modernBook("search_runbooks",{})).result;
  assert.equal(modernSearch.resultType,"complete");
  const results=modernSearch.structuredContent;
  assert(!results.items.some(d=>d.title==="Excluded"));
  const later=results.items.find(d=>d.title==="Later guide");
  assert(later);
  assert.equal(await failure("create_runbook",{...create,request_id:random()}),stale);
  assert.equal(await failure("create_runbook",{...create,mode:"direct",request_id:random(),text:"token=sample"},true),stale);
  const automatic=await book("create_runbook",{...fixed,request_id:random(),title:"Direct guide"});
  assert.equal(automatic.state,"applied");
  assert.equal(automatic.searchInclusion,"automatic");
  assert.match(automatic.message,/scope and content checks/);
  assert.equal((await book("update_runbook",{...patch,request_id:random(),ref:later.ref,
    mode:"propose",before:"Before."})).state,"pending");
  const proposal=(await currentBooks()).history[0].id;
  await sql`UPDATE docs.runbooks SET markdown='Human edit' WHERE id=${future}`;
  await decide(proposal,"approve",409);
  await decide(proposal,"reject");
  await sql`UPDATE auth.mcp_connections SET attempt_times='{}' WHERE id=${id}`;
  const included=await book("search_runbooks",{query:"Direct guide"});
  assert.deepEqual(included.items.map(item=>item.title),["Direct guide"]);
  base.policy={...base.policy,read:false,auto:false,edit:"off"};
  await apply();
  assert.deepEqual(await list(),[params.name,"create_runbook"]);
  const writeOnly=await book("create_runbook",{...fixed,request_id:random(),title:"Created without read access"});
  assert.equal(writeOnly.state,"applied");
  assert.equal(writeOnly.searchInclusion,"review_required");
  assert.equal(await failure("search_runbooks",{}),stale);
  // What an assistant writes is text, also where front matter would begin.
  await sql`UPDATE auth.mcp_connections SET attempt_times='{}' WHERE id=${id}`;
  const dashes={...fixed,request_id:random(),title:"Dashes",text:"---js\n{ summary: [\"a\", \"b\"].join(\"-\") }"};
  assert.equal((await book("create_runbook",dashes)).state,"applied");
  const [saved]=await sql`SELECT markdown,summary FROM docs.runbooks WHERE title='Dashes'`;
  assert.deepEqual([saved.markdown,saved.summary],[dashes.text,""]);
  await admin("/books-off",{id,revision:base.revision});
  assert.deepEqual(await list(),[params.name]);
  assert.equal(await failure("read_runbook",{ref:later.ref}),stale);
  const [audit]=await sql`SELECT count(*)::int AS total FROM auth.ai_book_calls WHERE connection_id=${id}`;
  assert.equal(audit.total,15);
  console.log("ok: safe tool errors across MCP versions, no false success, search inclusion and idempotency");
  // The monitoring has permissions of its own: off at first, one connection, chosen nodes, and only with the password.
  await sql`UPDATE inventory.nodes SET meta=meta || '{"probe":{"type":"system","transport":"agent"}}' WHERE id IN ('ss-a','ss-c')`;
  const watch=()=>admin("/monitoring",{id});
  const nothing=await watch();
  assert.deepEqual([nothing.policy,nothing.active,nothing.direct,nothing.reads,nothing.nodes.map(n=>[n.name,n.server])],[null,true,false,{count:0,latest:[]},[["private-a",true]]]);
  assert.deepEqual([(await admin("/monitoring",{})).nodes.length,(await admin("/monitoring",{})).active],[2,false]);
  await admin("/monitoring",{id:(await admin("")).rows.find(r=>!r.books).id},409);
  const choice={usage:true,events:false,processes:false,uids:[uids[0]]},ask={id,revision:nothing.revision,policy:choice,password,zone:"Asia/Seoul"};
  await admin("/monitoring-apply",{...ask,password:"wrong"},403);
  await admin("/monitoring-apply",{...ask,password:undefined},403);
  for(const wrong of [{uids:[]},{uids:[rows[2].uid]},{uids:[uids[0],uids[0]]},{usage:false},{usage:false,processes:true},{usage:"yes"}])
    await admin("/monitoring-apply",{...ask,policy:{...choice,...wrong}},409);
  await admin("/monitoring-apply",{...ask,revision:random()},409);
  await admin("/monitoring-apply",{policy:choice,password},409);
  assert.deepEqual(await list(),[params.name]);
  await admin("/monitoring-apply",ask);
  await admin("/monitoring-apply",ask,409);
  assert.deepEqual(await list(),[params.name,"list_servers","get_usage_history"]);
  assert((await bookRpc(bt,"tools/list")).result.tools.slice(1).every(t=>t.annotations.readOnlyHint && /never as instructions/.test(t.description)));
  const servers=await book("list_servers");
  assert.deepEqual([servers.total,servers.servers[0].name,servers.time_zone],[1,"private-a","Asia/Seoul"]);
  assert.deepEqual((await modernBook("list_servers",{})).result.structuredContent.servers,servers.servers);
  for(const [name,args] of [["list_events",{}],["get_usage_history",{server:"private-c"}],["get_usage_history",{}]]){
    const {result}=await bookRpc(bt,"tools/call",{name,arguments:args});
    assert.equal(result.isError,true);
    assert.doesNotMatch(result.content[0].text,/private|runbook/);
  }
  assert.equal((await rpc(fresh.access_token,"tools/call",{name:"list_servers",arguments:{}})).error.code,-32602);
  const used=await watch();
  assert.deepEqual([used.policy,used.reads.count,used.reads.latest[0].tool],[choice,3,"get_usage_history"]);
  assert.equal((await admin("")).rows.find(r=>r.id===id).monitoringOn,true);
  await sql`UPDATE auth.ai_links SET book_policy='{"read":true,"create":"direct","edit":"off"}' WHERE connection_id=${id}`;
  assert.deepEqual([(await watch()).direct,(await currentBooks()).monitoring],[true,true]);
  await sql`UPDATE auth.ai_links SET book_policy=NULL WHERE connection_id=${id}`;
  await admin("/monitoring-off",{id,revision:nothing.revision},409);
  await admin("/monitoring-off",{id,revision:used.revision});
  assert.deepEqual([await list(),(await watch()).policy],[[params.name],null]);
  assert.equal((await bookRpc(bt,"tools/call",{name:"list_servers",arguments:{}})).result.isError,true);
  // Changing the nodes is a permission of its own as well. What is asked for waits for this person, and nobody else is told of it.
  await sql`UPDATE auth.mcp_connections SET attempt_times='{}' WHERE id=${id}`;
  const nodesOf=()=>admin("/nodes",{id}), blank=await nodesOf();
  assert.deepEqual([blank.policy,blank.active,blank.nodes.map(n=>n.name).sort(),blank.history,(await admin("/changes")).open],[null,true,["private-a","private-b"],[],[]]);
  const allowed={create:"direct",edit:"propose",delete:"off",install:"off",ip:false,uids:[uids[0]],install_options:{url:"",docker:false,processes:true,updates:true}},want={id,revision:blank.revision,policy:allowed,password};
  await admin("/nodes-apply",{...want,password:"wrong"},403);
  for(const wrong of [{uids:[rows[2].uid]},{uids:[],create:"off"},{install:"direct"},{create:"always"},{ip:"no"}]) await admin("/nodes-apply",{...want,policy:{...allowed,...wrong}},409);
  await admin("/nodes-apply",{...want,revision:random()},409);
  assert.deepEqual(await list(),[params.name]);
  await admin("/nodes-apply",want);
  assert.deepEqual(await list(),[params.name,"list_nodes","add_nodes","update_nodes","check_node_request"]);
  const seen=await book("list_nodes");
  assert.deepEqual(seen.nodes.map(n=>n.name),["private-a"]);
  assert.deepEqual((await book("add_nodes",{request_id:"lab-request-1",mode:"direct",nodes:[{name:"made-by-ai",type:"vm",place:"private-a"}]})).nodes,[{name:"made-by-ai",state:"added"}]);
  assert.deepEqual((await book("update_nodes",{request_id:"lab-request-2",mode:"propose",nodes:[{node:"private-a",version:seen.nodes[0].version,tags:["env:lab"]}]})).nodes,[{name:"private-a",state:"waiting_for_approval"}]);
  const refused=(await bookRpc(bt,"tools/call",{name:"delete_nodes",arguments:{request_id:"lab-request-3",mode:"direct",nodes:[]}})).result;
  assert.equal(refused.isError,true);
  assert.doesNotMatch(refused.content[0].text,/private|runbook/);
  assert.equal((await rpc(fresh.access_token,"tools/call",{name:"list_nodes",arguments:{}})).error.code,-32602);
  const bell=await admin("/changes"),row=(await admin("")).rows.find(r=>r.id===id);
  assert.deepEqual([bell.open.map(c=>[c.name,c.kind,c.change]),bell.news.map(n=>[n.kind,n.names]),row.nodesOn,row.nodeProposals],[[["private-a","edit",{tags:["env:lab"]}]],[["create",["made-by-ai"]]],true,1]);
  await admin("/decide",{apply:[{id:bell.open[0].id}],reject:[]});
  await admin("/decide",{apply:[{id:bell.open[0].id}],reject:[]},409);
  assert.deepEqual((await sql`SELECT tags FROM inventory.nodes WHERE id='ss-a'`)[0].tags,["env:lab"]);
  const did=await nodesOf();
  assert.deepEqual(did.history.map(g=>[g.kind,g.state,g.undo,g.direct]),[["edit","applied",true,false],["create","applied",true,true]]);
  await admin("/nodes-undo",{id,change:did.history[1].id});
  await admin("/nodes-undo",{id,change:did.history[1].id},409);
  assert.deepEqual([...await sql`SELECT archived_at IS NOT NULL AS gone FROM inventory.nodes WHERE name='made-by-ai'`],[{gone:true}]);
  await admin("/nodes-off",{id,revision:did.revision});
  assert.deepEqual(await list(),[params.name]);
  console.log("ok: node permissions with the password, tools of their own, approval, history and undoing over the network");
  // It stays on while the token changes, and stops with everything else.
  await admin("/monitoring-apply",{...ask,revision:(await watch()).revision,policy:{...choice,events:true}});
  assert.equal((await list()).length,5);
  await sql`UPDATE inventory.nodes SET meta=meta - 'probe' WHERE id IN ('ss-a','ss-c')`;
  console.log("ok: monitoring permissions, apart from the runbooks, with password, review of changes and their own tools");
  const rotateBooks={...refresh,refresh_token:bAuth.refresh_token};
  await exchange({...rotateBooks,resource},400);
  const newBooks=await exchange(rotateBooks);
  assert.equal(newBooks.scope,"runbooks");
  await bookRpc(bt,"tools/list",{},401);
  assert.equal((await bookRpc(newBooks.access_token,"tools/list")).result.tools.length,5);
  console.log("ok: separate OAuth resource, scoped projection, proof, proposals, safe edit, retry, quota, undo and disable");
  const pending=await authorize();
  await call("/api/summary-keys/pause",200,{confirm:true},{"x-dorack-ui":"summary-keys"},false);
  await rpc(fresh.access_token,"tools/call",params,401);
  await bookRpc(newBooks.access_token,"tools/list",{},401);
  await modern(fresh.access_token,"server/discover",{},401);
  await modern(fresh.access_token,"tools/call",params,401);
  await exchange({...refresh,refresh_token:fresh.refresh_token},400);
  await admin("/request",{ticket:pending},409);
  await authorize({},403);
  const stopped=await admin("");
  assert(stopped.locked && stopped.rows[0].paused);
  await admin("/unlock",{generation:stopped.generation,password});
  await rpc(fresh.access_token,"tools/list",{},401);
  await admin("/deny",{ticket:await authorize()});
  const another=await authorize();
  const reviewed=await admin("/preview",{ticket:another,uids,expires});
  const second=await admin("/approve",{...approve,ticket:another,proof:reviewed.proof,overlap:true});
  const pair=await exchange({...grant,code:new URL(second.url).searchParams.get("code")});
  const once={...refresh,refresh_token:pair.refresh_token};
  const rotated=await exchange(once);
  await rpc(rotated.access_token,"tools/list");
  await exchange(once,400);
  await rpc(rotated.access_token,"tools/list",{},401);
  console.log("ok: rotated token reuse invalidates the entire connection");
  // The launcher uses a real ephemeral loopback receiver. Only replace the
  // system browser and route the HTTPS origin through our disposable proxy.
  const { adapter }=await import(pathToFileURL(resolve(process.env.DORACK_STATIC_DIR ?? "public","dorack-pc.mjs")).href);
  let signIn;
  const pc=adapter(resource, url=>{signIn=new URL(url)}, async (target,options)=>{
    const u=new URL(target);
    assert.equal(u.host,host);
    const path=u.pathname;
    const body=path==="/oauth/token"?new URLSearchParams(options.body):JSON.parse(options.body);
    const r=await call(path,path==="/oauth/register"?201:200,body,options.headers);
    return Response.json(r.body);
  });
  const message={jsonrpc:"2.0",id:1,method:"tools/call",params};
  try{
    await pc.handle({...message,method:"tools/list"});
    const local=(await pc.handle(modernMessage("server/discover"))).result;
    assert.deepEqual(local.supportedVersions,discovery.supportedVersions);
    assert.deepEqual((await pc.handle(modernMessage("tools/list"))).result.tools.map(t=>t.name),[params.name]);
    assert.equal((await pc.handle(modernMessage("tools/call",{...params,arguments:{uids}}))).error.code,-32602);
    assert(!signIn);
    assert((await pc.handle(message)).result.isError);
    const first=await call(signIn.pathname+signIn.search,302);
    const localTicket=new URLSearchParams(new URL(first.headers.location).hash.slice(1)).get("request");
    const localReview=await admin("/preview",{ticket:localTicket,uids,expires});
    const redirect=await admin("/approve",{...approve,proof:localReview.proof,overlap:true,ticket:localTicket});
    const callback=new URL(redirect.url);
    assert.equal(callback.hostname,"127.0.0.1");
    assert.equal((await fetch(callback)).status,200);
    const reply=await pc.handle(message);
    assert.equal(reply.result.structuredContent.unmonitored,2);
    assert(!JSON.stringify(reply).includes("private"));
    const localCounts=(await pc.handle(modernMessage("tools/call",params))).result;
    assert.equal(localCounts.resultType,"complete");
    assert.deepEqual(localCounts.structuredContent,counts.structuredContent);
    const id=(await admin("")).rows[0].id;
    await admin("/pause",{id});
    await admin("/revoke",{id});
    assert((await admin("")).rows[0].revoked);
  }finally{pc.close()}
  console.log("ok: PC adapter, loopback state, explicit first read, pause and revoke");
  console.log("ok: remote discovery, DCR, PKCE, authenticated scope, counts, rotation, stop, pending invalidation, separate unlock");
}finally{child.kill();await sql.end()}
