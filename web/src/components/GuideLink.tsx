import { useTranslation } from "react-i18next";

/** A page of the guide, in the language of the app. */
export const guideUrl = (language?: string, page = "") => "https://dorack.dev/" + (language === "ko" ? "ko/docs/" : "docs/") + page;

export function GuideLink({ page = "" }: { page?: "" | "adapters/" | "ai/" | "ai-servers/" | "git-sync/" | "monitoring/" | "notifications/" }) {
  const { t, i18n } = useTranslation();
  return <a className="guide-link" href={guideUrl(i18n.resolvedLanguage, page)} target="_blank" rel="noopener noreferrer">{t("action.guide")}</a>;
}
