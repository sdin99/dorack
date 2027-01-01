// The languages of the app, with the name their readers use. A new one also needs
// locales/<code>/common.json and the messages that go out, in api/src/lib/languages.ts
// and api/src/notify/words/<code>.ts. See README.md.

export const languages = { de: { name: "Deutsch", beta: true }, en: { name: "English" }, ja: { name: "日本語", beta: true }, ko: { name: "한국어" }, "zh-CN": { name: "简体中文", beta: true } } as const;
export type Lang = keyof typeof languages;

export const langOf = (value: string | undefined): Lang => value !== undefined && Object.hasOwn(languages, value) ? value as Lang : "en";
/** Not yet read by somebody who grew up with it. It is used when it is chosen, and
 *  a browser in that language starts in English. */
export const isBeta = (lang: Lang) => "beta" in languages[lang];
/** For a Dropdown. */
export const languageOptions = (Object.keys(languages) as Lang[]).map(value => ({ value, lang: value, label: languages[value].name + (isBeta(value) ? " (Beta)" : "") }));

/** The guide has fewer languages than the app. The others get it in English. */
export const guideOf = (value: string | undefined) => langOf(value) === "ko" ? "ko" : "en";
