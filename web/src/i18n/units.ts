/** In the texts of the app, Japanese has no space between a number and its unit, and
 *  Chinese has one. The built-in formats do it the other way round. */
const spaced = (lang: string, text: string) => lang === "ja" ? text.replace(/(\d)\s(?=[^\x00-\x7f])/g, "$1") : lang === "zh-CN" ? text.replace(/(\d)(?=[^\x00-\x7f])/g, "$1 ") : text;

/** Between two sentences. */
export const gap = (lang: string) => lang === "ja" || lang === "zh-CN" ? "" : " ";
/** Between two units of time: "1 day 2 hours". */
export const unitGap = (lang: string) => lang === "ja" ? "" : " ";

type Unit = "second" | "minute" | "hour" | "day";
/** "9 minutes" */
export const inUnits = (lang: string, value: number, unit: Unit) => spaced(lang, new Intl.NumberFormat(lang, { style: "unit", unit, unitDisplay: "long" }).format(value));
/** "today 04:30" at the start of a line: "Today 04:30" */
export const capital = (lang: string, text: string) => text && text[0].toLocaleUpperCase(lang) + text.slice(1);
/** "9 minutes ago", "yesterday" */
export const fromNow = (lang: string, value: number, unit: Unit, options: Intl.RelativeTimeFormatOptions = { numeric: "auto" }) => spaced(lang, new Intl.RelativeTimeFormat(lang, options).format(value, unit));
