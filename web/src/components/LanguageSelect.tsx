import { useTranslation } from "react-i18next";
import { SUPPORTED_LANGS } from "@/i18n";
import { Dropdown } from "./Dropdown";

export function LanguageSelect({ className }: { className?: string }) {
  const { t, i18n } = useTranslation();
  return (
    <Dropdown
      className={className}
      ariaLabel={t("lang.label")}
      value={i18n.resolvedLanguage ?? i18n.language}
      options={SUPPORTED_LANGS.map((lang) => ({ value: lang, lang, label: t(`lang.${lang}`) }))}
      onChange={(lang) => void i18n.changeLanguage(lang)}
    />
  );
}
