/** Japanese has no space between a number and its unit, but the built-in formats put one there. */
const close = (lang: string, text: string) => lang === "ja" ? text.replace(/(\d)\s(?=[^\x00-\x7f])/g, "$1") : text;

/** Between two sentences. */
export const gap = (lang: string) => lang === "ja" ? "" : " ";

type Unit = "second" | "minute" | "hour" | "day";
/** "9 minutes" */
export const inUnits = (lang: string, value: number, unit: Unit) => close(lang, new Intl.NumberFormat(lang, { style: "unit", unit, unitDisplay: "long" }).format(value));
/** "9 minutes ago", "yesterday" */
export const fromNow = (lang: string, value: number, unit: Unit, options: Intl.RelativeTimeFormatOptions = { numeric: "auto" }) => close(lang, new Intl.RelativeTimeFormat(lang, options).format(value, unit));
