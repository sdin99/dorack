// The languages of the screens and of the messages that go out, with the name
// their readers use. A new one also needs web/src/i18n/locales/<code>/common.json
// and api/src/notify/words/<code>.ts. See web/src/i18n/README.md.

export const languages = { de: "Deutsch", en: "English", ja: "日本語", ko: "한국어", "zh-CN": "简体中文" } as const;
export type Lang = keyof typeof languages;

export const isLang = (value: unknown): value is Lang => typeof value === "string" && Object.hasOwn(languages, value);
/** A newer version may have saved a language that this one does not have yet. */
export const langOf = (value: string | undefined): Lang => isLang(value) ? value : "en";

/** Of a number that is written out already. German has a comma before the decimals. */
export const decimal = (lang: string, text: string) => lang === "de" ? text.replace(".", ",") : text;
