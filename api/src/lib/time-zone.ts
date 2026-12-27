/** The name of a time zone as a browser gives it, or null if there is none like it. */
export function zoneOf(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 64) return null;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
  } catch { return null; }
}
