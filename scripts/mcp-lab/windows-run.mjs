// Host-side coordinator. The fixture PKI and database environment stay
// with Compose. Rust receives only public trust data and test configuration.
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import assert from "node:assert/strict";

import {trial} from "./windows-cases.mjs";
const [exe,mode,name,...compose]=process.argv.slice(2);
const scenario=trial(name);
assert(process.platform==="win32" && ["live","probe"].includes(mode));
assert(compose[0]==="-p" && /^dorack-grants-[a-f0-9]{12}$/.test(compose[1]));
const container=compose[1]+"-windows";
const docker=(...args)=>execFileSync("docker",args,{encoding:"utf8",windowsHide:true,timeout:10000,stdio:["ignore","pipe","pipe"]}).trim();
const endpoint=docker("context","inspect","--format","{{.Endpoints.docker.Host}}");
assert(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT && endpoint.startsWith("npipe://"));
const server=spawn("docker",["compose",...compose,"run","--rm","--name",container,"-T",
  "-e","MCP_WINDOWS_TEST=1","-e","MCP_WINDOWS_CASE="+name,"tests","issuer"],{windowsHide:true,timeout:160000});
const closed=once(server,"close");
const lines=createInterface({input:server.stdout});
const seen=[];
let unsafe=false;
function check(line){
  if(/C3_PRIVATE_|dorack_mcp_|BEGIN |Bearer |password=|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i.test(line)) unsafe=true;
}
createInterface({input:server.stderr}).on("line",check);
const ready=new Promise(resolve=>lines.on("line",line=>{
  check(line);
  if(line==="ok: Windows lab ready")resolve(true);
  if(line.startsWith("ok: Windows "))seen.push(line);
}));
process.stdin.pipe(server.stdin);
let failed=true;
try{
  if(!await Promise.race([ready,closed.then(()=>false)]))throw Error("server setup");
  assert.equal(docker("inspect","--format","{{len .HostConfig.PortBindings}}",container),"0");
  const env={DORACK_BRIDGE:container,DORACK_CASE:name};
  for(const key of ["PATH","USERPROFILE","SystemRoot","LOCALAPPDATA","TEMP","TMP","DORACK_PROFILE_LAB","DORACK_RECEIPT_LAB"]){
    if(process.env[key])env[key]=process.env[key];
  }
  const client=spawn(exe,[mode==="live"?"--live":"--check-bridge"],{env,windowsHide:true,stdio:["ignore","inherit","inherit"]});
  const [status]=await once(client,"close");
  if(status!==0)throw Error("Windows client");
  if((await closed)[0]!==0 || unsafe)throw Error("DB checks or unexpected server output");
  const expected=mode==="live"?scenario.summary:"ok: Windows bridge control only";
  assert.deepEqual(seen,["ok: Windows lab ready",expected]);
  console.log(expected);
  failed=false;
}catch{
  console.error("Windows integration check failed");
  process.exitCode=1;
}finally{
  if(failed && server.exitCode===null){
    try{docker("stop","--time","2",container);}catch{}
    await closed;
  }
}
