const MINUTE = 60_000, HOUR = 60 * MINUTE;
export const NOW = 5 * MINUTE;
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
export const daysBetween = (from: number, to: number) => Math.round((midnight(to) - midnight(from)) / (24 * HOUR));

/** "12 minutes ago", "yesterday", and the date after a week. */
export function sinceWhen(at: number, now: number, lang: string) {
  const past = Math.max(0, now - at), days = daysBetween(at, now), ago = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  if (past < HOUR) return ago.format(-Math.max(1, Math.floor(past / MINUTE)), "minute");
  if (days < 1) return ago.format(-Math.floor(past / HOUR), "hour");
  return days < 7 ? ago.format(-days, "day") : dateOf(at, now, lang);
}
export const dateOf = (at: number, now: number, lang: string) => new Date(at).toLocaleDateString(lang, { month: "long", day: "numeric",
  ...(new Date(at).getFullYear() !== new Date(now).getFullYear() && { year: "numeric" }) });
/** What is left, rounded up, as nobody plans with the minutes. */
export function untilWhen(at: number, now: number, lang: string) {
  const left = Math.max(0, at - now), many = left > 24 * HOUR;
  return new Intl.NumberFormat(lang, { style: "unit", unit: many ? "day" : "hour", unitDisplay: "long" }).format(Math.max(1, Math.ceil(left / (many ? 24 * HOUR : HOUR))));
}
