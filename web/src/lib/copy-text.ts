export async function copyText(text: string, button: HTMLElement) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  // Clipboard API is unavailable on HTTP LAN installations.
  const input = document.createElement("textarea");
  input.style.position = "fixed";
  input.style.opacity = "0";
  input.value = text;
  (button.closest("dialog") ?? document.body).append(input);
  input.select();
  try { if (!document.execCommand("copy")) throw new Error(); }
  finally { input.remove(); button.focus(); }
}
