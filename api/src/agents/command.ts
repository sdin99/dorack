// The command that installs an agent. Pure, and shared with the web app.
//
// It runs as root or administrator. Everything in it is from here, from the
// code and from what a person chose, never from anybody else.
import { AGENT_VERSION } from "./release.js";

/** How long a code that connects an agent works. */
export const CODE_MINUTES = 15;
const RELEASE = `https://github.com/sdin99/dorack/releases/download/agent-v${AGENT_VERSION}/`;

// The address goes into the command, so only a plain host and port get through.
export function agentAddress(value: string) {
  try {
    const url = new URL(value.trim());
    const ok = /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash &&
      url.pathname === "/" && /^([a-z0-9._-]+|\[[0-9a-f:.]+\])$/i.test(url.hostname);
    return ok ? { url: url.origin, plain: url.protocol === "http:",
      local: /^(localhost|.*\.localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname) } : null;
  } catch { return null; }
}

// PowerShell cannot pass options to a script it reads from a pipe.
const windowsScript = `& ([scriptblock]::Create((irm ${RELEASE}install.ps1)))`;
const linuxScript = `curl -fsSL ${RELEASE}install.sh | sudo sh`;
/** What is allowed there. Dorack can neither turn these on nor off. */
export interface Allowed { docker?: boolean; processes?: boolean; updates?: boolean }
const options = (windows: boolean, { docker, processes, updates }: Allowed) => (windows
  ? [processes && "-Processes", updates && "-Updates"]
  : [docker && "--docker", processes && "--processes", updates && "--updates"]).filter(Boolean).map(option => " " + option).join("");
export const installCommand = (windows: boolean, url: string, code: string, allowed: Allowed) => (windows
  ? `${windowsScript} -Url '${url}' -Code ${code}` : `${linuxScript} -s -- --url '${url}' --code ${code}`) + options(windows, allowed);
/** Without an address and a code the connection stays as it is. */
export function updateCommand(windows: boolean, allowed: Allowed) {
  const chosen = options(windows, allowed);
  return windows ? windowsScript + chosen : linuxScript + (chosen && " -s --" + chosen);
}
/** Something of the installed agent itself, such as "updates on". */
export const agentCommand = (windows: boolean, words: string) =>
  (windows ? '& "$env:ProgramFiles\\dorack-agent\\dorack-agent.exe" ' : "sudo dorack-agent ") + words;
export const removeCommand = (windows: boolean) =>
  windows ? windowsScript + " -Uninstall" : "sudo dorack-agent uninstall";
