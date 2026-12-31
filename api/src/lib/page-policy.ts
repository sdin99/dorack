// What a page of the app may load and run. The second lock behind the cleaning
// of runbooks: script that gets into a page in some other way does not run.
import { createHash } from "node:crypto";

/** The two scripts in index.html are known by what they say. All others are files of the app. */
export function pagePolicy(html: string) {
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(([, text]) => ` 'sha256-${createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("base64")}'`);
  return ["default-src 'self'", "script-src 'self'" + inline.join(""), "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
    // Runbooks show pictures from anywhere.
    "img-src * data: blob:", "media-src *", "connect-src 'self'", "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"].join("; ");
}

/** A file that somebody attached, opened by itself. An SVG may hold script. The viewer for PDF does not work in a sandbox, and runs nothing of the app. */
export const filePolicy = (type: string) => type === "application/pdf" ? "frame-ancestors 'none'"
  : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'";
