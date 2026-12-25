import { useTranslation } from "react-i18next";
import { langOf, languageOptions } from "@/i18n/languages";
import { Dropdown } from "./Dropdown";

export function LanguageSelect({ className }: { className?: string }) {
  const { t, i18n } = useTranslation();
  return (
    <Dropdown
      className={className}
      ariaLabel={t("lang.label")}
      value={langOf(i18n.resolvedLanguage)}
      options={languageOptions}
      onChange={(lang) => void i18n.changeLanguage(lang)}
    />
  );
}
