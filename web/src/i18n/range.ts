/** From one time to another, in the words of the language. The built-in ranges in
 *  Japanese mix two ways to write a time: "12/14 9:00～12/20 9:30", "0時00分～9時00分". */
export function rangeText(lang: string, options: Intl.DateTimeFormatOptions, from: number, to: number) {
  const format = new Intl.DateTimeFormat(lang, options);
  if (lang !== "ja") return format.formatRange(from, to);
  const [first, last] = [format.format(from), format.format(to)], { hour, minute, hourCycle } = options;
  if (first === last) return first;
  const oneDay = hour && new Date(from).toDateString() === new Date(to).toDateString();
  return first + "〜" + (oneDay ? new Intl.DateTimeFormat(lang, { hour, minute, hourCycle }).format(to) : last.replace(/^\d+年/, year => first.startsWith(year) ? "" : year));
}
