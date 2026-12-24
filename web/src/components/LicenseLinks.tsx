import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import license from "../../../LICENSE?url";
import distribution from "../../../api/src/distribution.json";

export function LicenseLinks({ guide }: { guide?: ReactNode }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const outside = useRef(false);
  const source = distribution.publicSource && (
    <a href={distribution.publicSource} target="_blank" rel="noopener noreferrer">
      {t("legal.source")}
    </a>
  );
  return (
    <div className="dorack-legal">
      {guide}
      {source}
      <button type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        {t("legal.title")}
      </button>
      <dialog className="legal-dialog" ref={dialog} aria-label={t("legal.title")}
        onPointerDown={e => { outside.current = e.target === e.currentTarget; }}
        onClick={e => {
          if (outside.current && e.target === e.currentTarget) dialog.current?.close();
          outside.current = false;
        }}>
        <article>
          <div className="legal-heading">
            <h2>{t("legal.title")}</h2>
            <button type="button" aria-label={t("action.close")} onClick={() => dialog.current?.close()}>×</button>
          </div>
          <strong>Dorack</strong>
          <p>{t("legal.copyright")}</p>
          <hr />
          <strong>GNU AGPL v3</strong>
          <p>AGPL-3.0-only</p>
          <p>{t("legal.terms")}</p>
          <a href={license} download="AGPL-3.0-only.txt">{t("legal.download")}</a>
          {source}
          <hr />
          <p>{t("legal.adapter")}</p>
        </article>
      </dialog>
    </div>
  );
}
