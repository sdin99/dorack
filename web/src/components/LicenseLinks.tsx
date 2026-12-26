import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import license from "../../../LICENSE?url";
import distribution from "../../../api/src/distribution.json";
import { FooterDialog } from "./FooterDialog";

export function LicenseLinks({ guide, feedback }: { guide?: ReactNode; feedback?: ReactNode }) {
  const { t } = useTranslation();
  const source = distribution.publicSource && (
    <a href={distribution.publicSource} target="_blank" rel="noopener noreferrer">
      {t("legal.source")}
    </a>
  );
  return (
    <div className="dorack-legal">
      {guide}
      {source}
      <FooterDialog title={t("legal.title")}>
        <strong>{["Dorack", distribution.version].join(" ").trim()}</strong>
        <p>{t("legal.copyright")}</p>
        <hr />
        <strong>GNU AGPL v3</strong>
        <p>AGPL-3.0-only</p>
        <p>{t("legal.terms")}</p>
        <a href={license} download="AGPL-3.0-only.txt">{t("legal.download")}</a>
        {source}
        <hr />
        <p>{t("legal.adapter")}</p>
      </FooterDialog>
      {feedback}
    </div>
  );
}
