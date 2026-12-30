// The command that sends the signal of a job. Pure.
//
// A job must not wait long for Dorack before it begins, so only the signal at
// the end is sent again. It is the one that counts.

const AGAIN = "--retry 5 --retry-connrefused ";
const linux = (again: string) => `curl -fsS -m 10 ${again}-o /dev/null -d '' `;
// Windows PowerShell loses an empty text on the way to a program.
const windows = (again: string) => `curl.exe -fsS -m 10 ${again}-o NUL -d 0 `;

export const signalAddress = (origin: string, key: string) => `${origin}/api/agent/job/${key}`;

/** `own` stands for what is there already. Without it the command goes behind that. */
export function signalCommand(system: "linux" | "windows", address: string, own?: string) {
  if (system === "windows") {
    // Null where the script has started no program.
    const end = `${windows(AGAIN)}"${address}/$([int]$LASTEXITCODE)"`;
    // The code of the first signal is not one of the job.
    return own === undefined ? end : `${windows("")}"${address}/start"; $global:LASTEXITCODE = 0\n${own}\n${end}`;
  }
  const end = `${linux(AGAIN)}${address}/$?`;
  return own === undefined ? "; " + end : `${linux("")}${address}/start; ${own}; ${end}`;
}
