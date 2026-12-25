// The languages of the app, with the name their readers use. A new one also needs
// locales/<code>/common.json and the messages that go out, in api/src/lib/languages.ts
// and api/src/notify/words/<code>.ts. See README.md.

export const languages = { en: { name: "English" }, ko: { name: "한국어" } } as const;
export type Lang = keyof typeof languages;

export const langOf = (value: string | undefined): Lang => value !== undefined && Object.hasOwn(languages, value) ? value as Lang : "en";
/** For a Dropdown. */
export const languageOptions = Object.entries(languages).map(([value, { name }]) => ({ value, lang: value, label: name }));

/** The guide has fewer languages than the app. The others get it in English. */
export const guideOf = (value: string | undefined) => langOf(value) === "ko" ? "ko" : "en";
