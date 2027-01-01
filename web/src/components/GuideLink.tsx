import { useTranslation } from "react-i18next";
import { guideOf, langOf } from "@/i18n/languages";

type Page = "adapters/" | "agent/" | "ai/" | "ai-servers/" | "backup/" | "git-sync/" | "jobs/" | "kubernetes/" | "monitoring/" | "notifications/";
/** The guide, or a page of it, in the language of the app or else in English. A
 *  heading has another address in each language. */
export function GuideLink({ page = "", text }: { page?: "" | Page | { en: `${Page}#${string}`; ko: `${Page}#${string}` }; text?: string }) {
  const { t, i18n } = useTranslation(), lang = langOf(i18n.resolvedLanguage), guide = guideOf(lang);
  const other = guide === lang ? "" : ` (${t("action.inEnglish")})`;
  return <a className={text ? "nc-link" : "guide-link"} target="_blank" rel="noopener noreferrer"
    href={"https://dorack.dev/" + (guide === "ko" ? "ko/docs/" : "docs/") + (typeof page === "string" ? page : page[guide])}>
    {text ? `${text}${other} ↗` : t("action.guide") + other}</a>;
}
