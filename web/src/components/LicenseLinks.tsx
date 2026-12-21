import { useTranslation } from "react-i18next";
import license from "../../../LICENSE?url";
import distribution from "../../../api/src/distribution.json";

export function LicenseLinks() {
  const { t } = useTranslation();
  return (
    <div className="dorack-legal">
      <a href={license} download="AGPL-3.0-only.txt" title={t("legal.notice")} aria-label={t("legal.notice")}>
        AGPL-3.0-only
      </a>
      {distribution.publicSource && (
        <a href={distribution.publicSource} target="_blank" rel="noopener noreferrer">
          {t("legal.source")}
        </a>
      )}
    </div>
  );
}
