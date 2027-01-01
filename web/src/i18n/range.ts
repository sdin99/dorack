/** From one time to another, in the words of the language. The built-in ranges in
 *  Japanese mix two ways to write a time: "12/14 9:00～12/20 9:30", "0時00分～9時00分".
 *  In Chinese they look like no other date of the app: "12/14 – 12/20". */
export function rangeText(lang: string, options: Intl.DateTimeFormatOptions, from: number, to: number) {
  const format = new Intl.DateTimeFormat(lang, options);
  if (lang !== "ja" && lang !== "zh-CN") return format.formatRange(from, to);
  const [first, last] = [format.format(from), format.format(to)], { hour, minute, hourCycle } = options;
  if (first === last) return first;
  const oneDay = hour && new Date(from).toDateString() === new Date(to).toDateString();
  const until = lang === "ja" ? "〜" : oneDay ? "–" : hour ? " 至 " : "至";
  return first + until + (oneDay ? new Intl.DateTimeFormat(lang, { hour, minute, hourCycle }).format(to) : last.replace(/^\d+年/, year => first.startsWith(year) ? "" : year));
}
