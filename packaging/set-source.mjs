// The image build embeds the same link in the UI and MCP server.
// Never infer it from a request, a local git remote or a management address.
import { writeFileSync } from "node:fs";

const publicSource = process.env.DORACK_PUBLIC_SOURCE ?? "";
if (publicSource) {
  const url = new URL(publicSource);
  if (url.protocol !== "https:" || url.username || url.password ||
      url.search || url.hash || url.href !== publicSource || url.pathname === "/") {
    throw new Error("Provide a public HTTPS source link without credentials, query or fragment.");
  }
}
writeFileSync(new URL("../api/src/distribution.json", import.meta.url),
  JSON.stringify({ publicSource }, null, 2) + "\n");
