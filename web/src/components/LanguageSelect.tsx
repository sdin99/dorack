import { useTranslation } from "react-i18next";
import { SUPPORTED_LANGS } from "@/i18n";

export function LanguageSelect({ className }: { className: string }) {
  const { t, i18n } = useTranslation();
  return (
    <select
      className={className}
      aria-label={t("lang.label")}
      value={i18n.resolvedLanguage ?? i18n.language}
      onChange={(e) => void i18n.changeLanguage(e.target.value)}
    >
      {SUPPORTED_LANGS.map((lng) => (
        <option key={lng} lang={lng} value={lng}>{t(`lang.${lng}`)}</option>
      ))}
    </select>
  );
}
