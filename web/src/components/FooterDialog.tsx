import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

/** A link in the footer that opens a small window. */
export function FooterDialog({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const outside = useRef(false);
  return <>
    <button type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>{title}</button>
    <dialog className="legal-dialog" ref={dialog} aria-label={title}
      onPointerDown={e => { outside.current = e.target === e.currentTarget; }}
      onClick={e => {
        if (outside.current && e.target === e.currentTarget) dialog.current?.close();
        outside.current = false;
      }}>
      <article>
        <div className="legal-heading">
          <h2>{title}</h2>
          <button type="button" aria-label={t("action.close")} onClick={() => dialog.current?.close()}>×</button>
        </div>
        {children}
      </article>
    </dialog>
  </>;
}
