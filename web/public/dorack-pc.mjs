#!/usr/bin/env node
// Local stdio adapter for Dorack. Node 22+. No persistent token files.
// The account running this process is the trust boundary. This does NOT
// attest device identity. Do not pass keys or tokens on the command line.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

function openBrowser(url) {
  const [program, args] = process.platform === "win32" ?
    [join(process.env.SystemRoot, "System32", "rundll32.exe"), ["url.dll,FileProtocolHandler", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  const child = spawn(program, args, { shell:false, windowsHide:true, stdio:"ignore" });
  child.on("error", () => console.error("Cannot open the sign-in browser."));
  child.unref();
}

const random = () => randomBytes(32).toString("base64url");
const name = "get_status_summary";
const fields = ["ok","warn","err","unknown","unmonitored","maintenance"];
const tool = { name, description:"Get the approved Dorack status counts. First use opens a local browser for approval.",
  inputSchema:{ type:"object",properties:{},additionalProperties:false },annotations:{readOnlyHint:true} };

export function adapter(resource, open = openBrowser, send = fetch) {
  const url = new URL(resource);
  if (url.protocol !== "https:" || url.origin + "/mcp" !== resource) throw Error("Expected the Dorack HTTPS MCP URL");
  let credentials, pending, client, listener;
  async function post(path, body, bearer) {
    const form = body instanceof URLSearchParams;
    const response = await send(url.origin + path, {
      method:"POST", redirect:"error", credentials:"omit", signal:AbortSignal.timeout(15000),
      headers:{ "Content-Type":form ? "application/x-www-form-urlencoded" : "application/json",
        Accept:"application/json, text/event-stream", ...(bearer ? {Authorization:"Bearer "+bearer} : {}) },
      body:form ? body : JSON.stringify(body),
    });
    if (!response.ok) {
      if (response.status === 401 || path === "/oauth/token") credentials = undefined;
      throw Error("Request failed");
    }
    return response.json();
  }
  async function token(fields) {
    const data = await post("/oauth/token",new URLSearchParams({ ...fields,client_id:client,resource }));
    if (!/^dorack_ai_[\w-]{43}$/.test(data.access_token) || !/^[\w-]{43}$/.test(data.refresh_token) ||
        !Number.isSafeInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 300) throw Error();
    credentials = { access:data.access_token,refresh:data.refresh_token,until:Date.now()+data.expires_in*1000 };
  }
  function close() {
    if (pending) clearTimeout(pending);
    pending = undefined;
    listener?.close();
    listener?.closeAllConnections();
    listener = undefined;
  }
  async function start() {
    if (pending) return;
    const state = random(), verifier = random();
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    let callback, inFlight = false;
    listener = createServer(async (req,res) => {
      res.setHeader("Cache-Control","no-store");
      res.setHeader("Content-Security-Policy","default-src 'none'; frame-ancestors 'none'");
      res.setHeader("Referrer-Policy","no-referrer");
      res.setHeader("Content-Type","text/plain;charset=utf-8");
      if (!callback || inFlight || req.method !== "GET" || req.headers.host !== new URL(callback).host ||
          !req.url?.startsWith("/dorack-pc?")) return res.writeHead(404).end();
      const q = new URL(req.url,callback).searchParams;
      if (q.get("state") !== state) return res.writeHead(400).end();
      inFlight = true;
      try {
        const code = q.get("code");
        if (!code) throw Error();
        await token({grant_type:"authorization_code",code,code_verifier:verifier,redirect_uri:callback});
        res.end("Dorack connected. Return to your AI app and ask again. You may close this tab.");
      } catch { res.end("Connection not approved. You may close this tab."); }
      finally { res.on("finish",close); if (res.writableFinished) close(); }
    });
    pending = setTimeout(close, 600000);
    try {
      await new Promise((resolve,reject) => listener.once("error",reject).listen(0,"127.0.0.1",resolve));
      callback = "http://127.0.0.1:"+listener.address().port+"/dorack-pc";
      const data = await post("/oauth/register",{redirect_uris:[callback],token_endpoint_auth_method:"none"});
      if (typeof data.client_id !== "string" || !data.client_id) throw Error();
      client = data.client_id;
      open(url.origin+"/oauth/authorize?"+new URLSearchParams({client_id:client,response_type:"code",state,
        resource,scope:"status.summary.read",redirect_uri:callback,code_challenge_method:"S256",code_challenge:challenge}));
    } catch { close(); throw Error(); }
  }
  return {
    close,
    async handle(msg) {
      if (!msg || msg.jsonrpc !== "2.0" || msg.id === undefined) return;
      const reply = { jsonrpc:"2.0",id:msg.id };
      const ok = result => ({...reply,result});
      const fail = text => ok({isError:true,content:[{type:"text",text}]});
      if (msg.method === "initialize") {
        const v = msg.params?.protocolVersion;
        return ok({ protocolVersion:["2025-03-26","2025-06-18","2025-11-25"].includes(v)?v:"2025-11-25",
          capabilities:{tools:{}}, serverInfo:{name:"dorack-pc",version:"1.0.0"} });
      }
      if (msg.method === "tools/list") return ok({tools:[tool]});
      if (msg.method === "ping") return ok({});
      if (msg.method !== "tools/call") return {...reply,error:{code:-32601,message:"Method not found"}};
      const args = msg.params?.arguments;
      if (msg.params?.name !== name || (args !== undefined && (!args || typeof args !== "object" ||
          Array.isArray(args) || Object.keys(args).length))) return {...reply,error:{code:-32602,message:"Invalid params"}};
      try {
        if (!credentials) {
          await start();
          return fail("Approve in the local browser. No data queried. Wait for the user to request another call.");
        }
        if (Date.now()+2000 >= credentials.until) {
          await token({grant_type:"refresh_token",refresh_token:credentials.refresh});
        }
        const data = await post("/mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:{}}},credentials.access);
        const counts = data.result?.structuredContent;
        if (!counts || Object.keys(counts).length !== fields.length ||
            !fields.every(k => Number.isSafeInteger(counts[k]) && counts[k]>=0 && counts[k]<=10000)) throw Error();
        return ok({content:[{type:"text",text:JSON.stringify(counts)}], structuredContent:counts});
      } catch { return fail("Dorack unavailable. Check authorization. Do not retry automatically."); }
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const app = adapter(process.argv[2]);
    for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
      if (line.length>65536) break;
      const reply = await app.handle(JSON.parse(line));
      if (reply) process.stdout.write(JSON.stringify(reply)+"\n");
    }
    app.close();
  } catch { process.exit(1); }
}
