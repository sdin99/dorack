// How this Dorack was installed, as far as it can tell from within. The way to
// update depends on it, and the page has a link for whoever did it differently.

import { release } from "node:os";
import type { Installation } from "../agents/release.js";

export function installationOf(vars: Record<string, string | undefined> = process.env, kernel = release()): Installation {
  if (vars.KUBERNETES_SERVICE_HOST) return "kubernetes";
  if (vars.DORACK_ENV_FILE === "stack.env") return "portainer";
  // Docker Desktop. Its containers share the kernel of the machine it runs.
  return /microsoft/i.test(kernel) ? "windows" : /linuxkit/i.test(kernel) ? "mac" : "compose";
}
