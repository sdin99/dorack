// The image build embeds the version and the same source link in the UI and MCP
// server. Never infer the link from a request, a local git remote or a management address.
import { writeFileSync } from "node:fs";

const publicSource = process.env.DORACK_PUBLIC_SOURCE ?? "";
if (publicSource) {
  const url = new URL(publicSource);
  if (url.protocol !== "https:" || url.username || url.password ||
      url.search || url.hash || url.href !== publicSource || url.pathname === "/") {
    throw new Error("Provide a public HTTPS source link without credentials, query or fragment.");
  }
}
const version = process.env.DORACK_VERSION ?? "";
if (!/^[\w.-]{0,64}$/.test(version)) throw new Error("Provide a version such as 0.13.0.");
writeFileSync(new URL("../api/src/distribution.json", import.meta.url),
  JSON.stringify({ version, publicSource }, null, 2) + "\n");
