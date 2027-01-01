import i18n, { type BackendModule } from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import { isBeta, languages, type Lang } from "./languages";

const files = import.meta.glob<Record<string, unknown>>("./locales/*/common.json", { import: "default" });

// A language is loaded when it is chosen, so that others cost nothing.
let started = false;
const backend: BackendModule = {
  type: "backend",
  init() {},
  read(lang, _namespace, done) {
    files[`./locales/${lang}/common.json`]().then(texts => done(null, texts), error => {
      // After an update the server no longer has the files of this older page.
      // The choice is already saved, so the new page opens with it.
      if (started) location.reload();
      else done(error, true);
    });
  },
};

// Match pronunciation and native font fallback to the active UI language.
i18n.on("languageChanged", (language) => {
  document.documentElement.lang = i18n.resolvedLanguage ?? language;
});

// By the first part, because zh-TW would get the texts of zh-CN.
const mainOf = (code: string) => code.split("-")[0], beta = (Object.keys(languages) as Lang[]).filter(isBeta).map(mainOf);
const detector = new LanguageDetector();
detector.addDetector({ name: "browser", lookup: () => navigator.languages.find(code => !beta.includes(mainOf(code))) ?? "en" });

/** Done when the texts of the chosen language are there. */
export const ready = i18n
  .use(backend)
  .use(detector)
  .use(initReactI18next)
  .init({
    // For browsers in a language that the app does not have. The others are
    // complete, which scripts/check-locales.mjs makes sure of.
    fallbackLng: code => code && Object.hasOwn(languages, code) ? [] : ["en"],
    supportedLngs: Object.keys(languages),
    defaultNS: "common",
    ns: ["common"],
    interpolation: { escapeValue: false },
    detection: {
      order: ["localStorage", "browser"],
      lookupLocalStorage: "dorack-lang",
      caches: ["localStorage"],
    },
  })
  .then(() => { started = true; });

export default i18n;
