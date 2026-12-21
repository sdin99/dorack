#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 the Sorack authors (Dorack)
// Updated 2026-12-21 to accept per-request MCP metadata on stdio.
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
const current = "2026-07-28";
const legacy = ["2025-11-25","2025-06-18","2025-03-26"];
const supportedVersions = [current,...legacy];
const serverInfo = {name:"dorack-pc",version:"1.0.0"};
const capabilities = {tools:{}};
const cache = {ttlMs:0,cacheScope:"private"};
const object = value => value !== null && typeof value==="object" && !Array.isArray(value);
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
      const error = (code,message,data) => ({...reply,error:{code,message,...(data?{data}:{})}});
      const meta = msg.params?._meta;
      const requested = meta?.["io.modelcontextprotocol/protocolVersion"];
      const modern = requested === current;
      if (requested !== undefined && !modern) {
        if (typeof requested!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(requested)) return error(-32602,"Invalid params");
        return error(-32022,"Unsupported protocol version",{requested,supported:supportedVersions});
      }
      const caps = meta?.["io.modelcontextprotocol/clientCapabilities"];
      if (modern ? !object(caps) : caps !== undefined) return error(-32602,"Invalid params");
      const ok = result => ({...reply,result:modern
        ? {resultType:"complete",_meta:{"io.modelcontextprotocol/serverInfo":serverInfo},...result}
        : result});
      const fail = text => ok({isError:true,content:[{type:"text",text}]});
      if (msg.method === "server/discover") {
        if (!modern) return error(-32602,"Invalid params");
        return ok({supportedVersions,capabilities,...cache});
      }
      if (!modern && msg.method === "initialize") {
        const v = msg.params?.protocolVersion;
        return ok({protocolVersion:legacy.includes(v)?v:legacy[0],capabilities,serverInfo});
      }
      if (msg.method === "tools/list") return ok({tools:[tool],...(modern?cache:{})});
      if (msg.method === "ping") return ok({});
      if (msg.method !== "tools/call") return error(-32601,"Method not found");
      const args = msg.params?.arguments;
      if (msg.params?.name !== name || (args !== undefined && (!object(args) || Object.keys(args).length))) {
        return error(-32602,"Invalid params");
      }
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

/*
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
*/
