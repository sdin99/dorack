import { useTranslation } from "react-i18next";

// Opens a page of the guide, in the language of the app.
export function GuideLink({ page = "" }: { page?: "" | "adapters/" | "ai/" | "ai-servers/" | "git-sync/" | "monitoring/" | "notifications/" }) {
  const { t, i18n } = useTranslation();
  const home = "https://dorack.dev/" + (i18n.resolvedLanguage === "ko" ? "ko/docs/" : "docs/");
  return <a className="guide-link" href={home + page} target="_blank" rel="noopener noreferrer">{t("action.guide")}</a>;
}
