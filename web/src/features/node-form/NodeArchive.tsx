import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  applyArchive, changeArchive, fetchArchives, previewArchive,
  type ArchivePlan, type ArchiveEntry,
} from "@/lib/data-source/api";
import { useAuth } from "@/lib/auth/AuthProvider";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { history } from "@/lib/history";
import "./NodeArchive.css";

interface Props {
  ids: string[];
  // Return to this archived node after reading one of its runbooks.
  focusUid?: string;
  onClose: () => void;
  onArchived: (ids: string[]) => void;
  onOpenRunbook: (id: string, uid: string) => void;
}

export function NodeArchive({ ids, focusUid, onClose, onArchived, onOpenRunbook }: Props) {
  const { t, i18n } = useTranslation();
  const { isAdmin } = useAuth();
  const qc = useQueryClient();
  const ref = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<ArchivePlan>();
  const [rows, setRows] = useState<ArchiveEntry[]>();
  const [purge, setPurge] = useState<ArchiveEntry>();
  const [move, setMove] = useState<"parent" | "root">("parent");
  const [detach, setDetach] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const review = ids.length > 0;
  const startedOutside = useRef(false);
  function outside(e: React.MouseEvent<HTMLDialogElement>) {
    if (e.currentTarget !== e.target) return false;
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom;
  }
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    let active = true;
    setPlan(undefined);
    setRows(undefined);
    setDetach(false);
    setPurge(undefined);
    setFailed(false);
    const loading = ids.length
      ? previewArchive(ids).then(value => { if (active) setPlan(value); })
      : fetchArchives().then(value => { if (active) setRows(value); });
    loading.catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [ids, revision]);

  const target = useRef<HTMLDivElement>(null);
  const returned = useRef(false);
  useEffect(() => {
    if (!rows || returned.current) return;
    returned.current = true;
    target.current?.focus({ preventScroll: true });
    target.current?.scrollIntoView({ block: "center" });
  }, [rows]);

  async function submit(entry?: ArchiveEntry) {
    if (busy || failed) return;
    setBusy(true);
    try {
      if (entry) await changeArchive(purge ? "purge" : "restore", entry);
      else if (plan) await applyArchive(plan, move, detach);
      else return;
      // Until relationship-aware undo exists, never replay old ID-based
      // commands across an explicit archive, restore or purge.
      history.clear();
      await Promise.all(["inventory", "alerts"].map(key => qc.invalidateQueries({ queryKey: [key] })));
      if (plan) onArchived(ids);
      else setRevision(r => r + 1);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const canMove = plan?.children.some(child => child.destination);
  const title = t(purge ? "archive.purge" : review ? "archive.action" : "archive.title");
  function close() {
    if (busy) return;
    if (purge && !failed) setPurge(undefined);
    else onClose();
  }

  return <dialog ref={ref} className="node-archive" aria-labelledby="archive-title"
    onCancel={event => { event.preventDefault(); close(); }}
    onPointerDown={e => { startedOutside.current = !busy && e.button === 0 && outside(e); }}
    onPointerCancel={() => { startedOutside.current = false; }}
    onClick={e => {
      if (startedOutside.current && outside(e)) close();
      startedOutside.current = false;
    }}
    onKeyDown={e => e.stopPropagation()}>
    <DismissOnBack dismiss={close} />
    <header><strong id="archive-title">{title}</strong>
      <button disabled={busy} type="button" aria-label={t("action.close")} onClick={close}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M3 13 13 3" stroke="currentColor" strokeWidth="1.5" /></svg>
      </button>
    </header>
    <section>
      {failed ? <p role="alert">{t("archive.changed")}</p> : purge ? <>
        <h2>{t("archive.sure", { name: purge.name })}</h2><p>{t("archive.irreversible")}</p>
      </> : plan ? <>
        <h2>{t("archive.question", { name: plan.targets.map(n => n.name).join(", ") })}</h2>
        <p>{t("archive.note")}</p>
        {!!plan.affectedKeys && <p role="alert" className="settings-err">
          {t("restricted.archive", { count: plan.affectedKeys })}
        </p>}
        {!!plan.children.length && <div className="na-group">
          <strong>{t("archive.children", { count: plan.children.length })}</strong>
          {canMove && <div className="na-options">
            <button disabled={busy} aria-pressed={move === "parent"} onClick={() => setMove("parent")}>{t("archive.parent")}</button>
            <button disabled={busy} aria-pressed={move === "root"} onClick={() => setMove("root")}>{t("archive.root")}</button>
          </div>}
          {plan.children.map(n => <div className="na-pair" key={n.id}><span>{n.name}</span><span>→</span>
            <span>{move === "parent" && n.destination ? n.destination.name : t("archive.top")}</span></div>)}
        </div>}
        {!!plan.links.length && <div className="na-group">
          <strong>{t("archive.links", { count: plan.links.length })}</strong>
          {plan.links.map(e => <p key={e.id}>{e.sourceId} → {e.targetId} · {t("edgeActions.relation." + e.type, { defaultValue: e.type })}</p>)}
          <label><input type="checkbox" disabled={busy} checked={detach} onChange={e => setDetach(e.target.checked)} />{t("archive.detach")}</label>
        </div>}
        {!!plan.books.length && <div className="na-group">
          <strong>{t("archive.books", { count: plan.books.length })}</strong>
          <p>{plan.books.map(b => b.title).join(", ")}</p>
        </div>}
      </> : rows ? <>
        <p>{t(rows.length ? "archive.restoreNote" : "archive.empty")}</p>
        {rows.map(n => <div key={n.uid} className="na-group" role="group" aria-label={n.name}
          ref={n.uid === focusUid ? target : undefined} tabIndex={n.uid === focusUid ? -1 : undefined}>
          <strong>{n.name}</strong>
          <p>{n.id} · {new Date(n.archivedAt).toLocaleDateString(i18n.language)}</p>
          {n.references.length > 0 && <>
            <p id={"refs-" + n.uid}>{t("archive.referenced", { count: n.references.length })}</p>
            <ul className="na-books" aria-labelledby={"refs-" + n.uid}>
              {n.references.map(b => <li key={b.id}>
                <button disabled={busy} data-testid="archive-book" onClick={() => onOpenRunbook(b.id, n.uid)}>
                  <span>{b.title}<small>{[b.id, b.listed && t("archive.inInfo"), b.mentioned && t("archive.inBody")]
                    .filter(Boolean).join(" · ")}</small></span>
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
                </button>
              </li>)}
            </ul>
          </>}
          {n.managed && <p>{t("archive.managed")}</p>}
          <div className="na-options">
            <button disabled={busy} onClick={() => submit(n)}>{t("archive.restore")}</button>
            {isAdmin && <button disabled={busy || !!n.references.length || n.managed} onClick={() => setPurge(n)}>{t("archive.purge")}</button>}
          </div>
        </div>)}
      </> : <p role="status">{t("archive.loading")}</p>}
    </section>
    <footer>
      <button className="nf-btn" disabled={busy} onClick={close}>{t(review || purge ? "action.cancel" : "action.close")}</button>
      {failed ? <button className="nf-btn" onClick={() => setRevision(r => r + 1)}>{t("archive.reload")}</button>
        : (review || purge) && <button className={purge ? "nf-btn nf-btn--danger" : "nf-btn nf-btn--primary"}
          disabled={busy || (review && (!plan || (!!plan.links.length && !detach)))} onClick={() => submit(purge)}>{title}</button>}
    </footer>
  </dialog>;
}
