import { useTranslation } from "react-i18next";
import { guideOf } from "@/i18n/languages";
import distribution from "../../../api/src/distribution.json";
import { FooterDialog } from "./FooterDialog";

const REPO = "https://github.com/sdin99/dorack/";

/** A form on GitHub, in the language of the guide. Only the version of Dorack goes
 *  along: nothing about the installation or what is in it. */
export const issueForm = (name: "bug" | "idea", lang: string | undefined) => REPO + "issues/new?" + new URLSearchParams({
  template: name + (guideOf(lang) === "ko" ? "-ko" : "") + ".yml", ...(distribution.version && { version: distribution.version }) });

export function Feedback() {
  const { t, i18n } = useTranslation(), lang = i18n.resolvedLanguage;
  const links = [["bug", issueForm("bug", lang)], ["idea", issueForm("idea", lang)], ["talk", REPO + "discussions"], ["security", REPO + "security/advisories/new"]] as const;
  return <FooterDialog title={t("feedback.title")}>
    <p>{t("feedback.intro")}</p>
    <ul className="feedback-links">
      {links.map(([key, href]) => <li key={key}>
        <a href={href} target="_blank" rel="noopener noreferrer">{t("feedback." + key)} ↗</a>
        <span>{t("feedback." + key + "Hint")}</span>
      </li>)}
    </ul>
    <hr />
    <p>{t("feedback.careful")}</p>
    {distribution.version && <p>Dorack {distribution.version}</p>}
  </FooterDialog>;
}
