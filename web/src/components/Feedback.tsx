import { useTranslation } from "react-i18next";
import { guideOf, langOf } from "@/i18n/languages";
import distribution from "../../../api/src/distribution.json";
import { FooterDialog } from "./FooterDialog";

const REPO = "https://github.com/sdin99/dorack/";

/** Links to GitHub, in the language of the guide. Only the version of Dorack goes
 *  along: nothing about the installation or what is in it. */
export function Feedback() {
  const { t, i18n } = useTranslation();
  const ko = guideOf(langOf(i18n.resolvedLanguage)) === "ko" ? "-ko" : "";
  const form = (name: string) => REPO + "issues/new?" + new URLSearchParams({
    template: name + ko + ".yml", ...(distribution.version && { version: distribution.version }) });
  const links = [["bug", form("bug")], ["idea", form("idea")], ["talk", REPO + "discussions"], ["security", REPO + "security/advisories/new"]] as const;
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
