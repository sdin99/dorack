import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { DorackLogo } from "@/components/DorackLogo";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { GitInline } from "@/features/git/GitInline";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useDorack } from "@/lib/data-source/DorackData";
import type { ApiRunbook } from "@/lib/data-source/api";
import { CopyButton, Glyph, Modal, hasStatus } from "./RunbookControls";
import { renderMarkdown } from "./RunbookMarkdown";
import { RunbookList, relativeTime } from "./RunbookList";
import { RunbookEditor } from "./RunbookEditor";
import { RunbookCreate } from "./RunbookCreate";
import "@/styles/runbooks.css";
import { RunbookVersions } from "./RunbookVersions";

type Jump = (id: string) => void;
type ScreenProps = {
  runbookId: string | null; onClose: () => void; onJumpNode: Jump; settingsAction: ReactNode;
};

export function RunbookScreen({ runbookId, onClose, onJumpNode, settingsAction }: ScreenProps) {
  const { t } = useTranslation();
  const { canEdit } = useAuth();
  const ui = (key: string) => t("runbook.ui." + key);
  const { RUNBOOKS, NODES, archivedNodes, runbookError, runbookLoading, retryRunbooks } = useDorack();
  const navigate = useNavigate();
  const { state } = useLocation();
  const [recent, setRecent] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [width, setWidth] = useState(312);
  const [creating, setCreating] = useState(canEdit && state?.createFor !== undefined);
  const editing = Boolean(canEdit && runbookId && state?.editing);
  const row = runbookId ? RUNBOOKS[runbookId] : undefined;
  // A file removed during editing must not unmount the buffer on refetch.
  const last = useRef<ApiRunbook | undefined>(row);
  useEffect(() => {
    if (row || !editing) last.current = row;
  }, [row, editing]);
  const rb = row ?? (editing && last.current?.id === runbookId ? last.current : undefined);
  useEffect(() => {
    if (row) setRecent(prev => [row.id, ...prev.filter(id => id !== row.id)].slice(0, 50));
  }, [row?.id]);

  const archived = new Map(archivedNodes.map(n => [n.id, n.name + " · " + t("archive.archived")]));
  const nodeLabel = (id: string) => NODES[id]?.name ?? archived.get(id) ?? id;
  const nodes = Object.values(NODES).map(n => ({ id: n.id, label: n.name ?? n.id }));
  function open(id: string, edit = false, replace = false) {
    setCreating(false);
    navigate(id ? "/runbooks/" + encodeURIComponent(id) : "/runbooks", {
      state: { mapFrom: state?.mapFrom, editing: edit }, replace,
    });
  }
  const read: Jump = id => open(id);
  const list = () => open("", false, editing);
  const hideList = editing || (!!runbookId && collapsed);
  const sidebar = !!runbookId && !hideList;
  const [narrow, setNarrow] = useState(() => matchMedia("(max-width: 740px)").matches);
  useEffect(() => {
    const media = matchMedia("(max-width: 740px)");
    const sync = () => setNarrow(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  const compact = narrow && !!runbookId && !editing;
  const back = state?.mapFrom?.monitoring === undefined ? ui("map") : t("monitoring.backTo");
  const navigation = <>
    {!editing && <><GitInline />{settingsAction}</>}
    <button className="rw-btn rw-map" data-testid="runbook-close" onClick={onClose}><Glyph name="back" />{back}</button>
  </>;
  const copy = rb && <CopyButton link label={ui("link")} value={() => new URL("/runbooks/" + encodeURIComponent(rb.id), window.location.origin).href} />;
  const drag = useRef<{ x: number; width: number } | null>(null);

  return <div className="rb-fs rw" style={{ "--rw-width": width + "px" } as React.CSSProperties}>
    {!compact && <header className="rw-top">
      <button onClick={onClose} aria-label={back}><DorackLogo /></button>
      <button onClick={list}>{t("runbook.title")}</button>
      <div className="rw-space" />
      {navigation}
    </header>}
    {runbookError && !!Object.keys(RUNBOOKS).length && <div className="rw-notice" role="alert">
      {ui("refresh")}<button className="rw-btn" onClick={retryRunbooks}>{ui("retry")}</button>
    </div>}
    <div className="rw-layout">
      <RunbookList id={runbookId} hidden={hideList} recent={recent} nodeLabel={nodeLabel} onOpen={read} onCreate={() => setCreating(true)} />
      {sidebar && <div className="rw-splitter"
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, width }; }}
        onPointerMove={e => {
          if (drag.current) setWidth(Math.max(284, Math.min(440, drag.current.width + e.clientX - drag.current.x)));
        }} onLostPointerCapture={() => { drag.current = null; }} />}
      {runbookId && <main className={"rw-main" + (editing ? " rw-edit" : "")}>
        <div className="rw-toolbar">
          {!editing && <button className="rw-collapse" aria-label={t(collapsed ? "runbook.expandSidebar" : "runbook.collapseSidebar")}
            onClick={() => setCollapsed(!collapsed)}><Glyph name="panels" /></button>}
          <button className="rw-back" onClick={list} data-testid="runbook-back">
            <Glyph name="back" />{ui("library")}
          </button>
          {rb && <span className="rw-trail"><Glyph name="next" />{t("runbook.category." + rb.category)}</span>}
          <div className="rw-space" />
          {editing ? <button className="rw-btn" data-testid="runbook-read" onClick={() => open(runbookId, false, true)}>
            <Glyph name="back" />{ui("read")}</button>
          : <>
            {!compact && copy}
            {canEdit && rb && <button className="rw-btn rw-primary" data-testid="runbook-edit" onClick={() => open(rb.id, true)}>
              <Glyph name="edit" />{ui("edit")}</button>}
            {compact && <button className="rw-more" data-testid="runbook-more" popoverTarget="rw-actions"
              aria-label={t("action.more")}><svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                {[4, 10, 16].map(x => <circle key={x} cx={x} cy="10" r="1.6" />)}
              </svg></button>}
            <div className="rw-actions" id="rw-actions" popover={compact ? "auto" : undefined}>
              {compact && <>{copy}{navigation}</>}
              {canEdit && rb && <DeleteRunbook key={rb.id} row={rb} onDone={() => open("", false, true)} />}
            </div>
          </>}
        </div>
        {!rb ? <div className="rw-empty" role="status">{ui(runbookLoading ? "loading" : runbookError ? "loadError" : "missing")}
          {runbookError && <button className="rw-btn" onClick={retryRunbooks}>{ui("retry")}</button>}</div>
        : editing ? <RunbookEditor key={rb.id} row={rb} onJumpNode={onJumpNode} onJumpRunbook={read}
          previewRender={(md, toggle) => renderMarkdown(md, onJumpNode, read, NODES, RUNBOOKS, toggle, archived)}
          mentions={{ nodes, runbooks: Object.values(RUNBOOKS).filter(r => r.id !== rb.id).map(r => ({ id: r.id, label: r.title })) }} />
        : <Reader key={rb.id} rb={rb} nodeLabel={nodeLabel} onNode={onJumpNode} onOpen={read}>
          {renderMarkdown(rb.markdown, onJumpNode, read, NODES, RUNBOOKS, undefined, archived)}
        </Reader>}
      </main>}
    </div>
    {creating && !editing && <RunbookCreate node={state?.createFor} options={nodes}
      onClose={() => { setCreating(false); if (state?.createFor) onClose(); }} onCreated={id => open(id, true, !!state?.createFor)} />}
  </div>;
}

function DeleteRunbook({ row, onDone }: { row: ApiRunbook; onDone: () => void }) {
  const { t } = useTranslation();
  const { deleteRunbook } = useDorack();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const cancel = () => { if (!busy) setOpen(false); };
  return <>
    <button className="rw-btn rw-danger" aria-label={t("runbook.ui.delete")} onClick={() => { setError(false); setOpen(true); }}>
      <Glyph name="trash" /></button>
    {open && <Modal title={t("runbook.ui.deleteTitle")} onCancel={cancel}>
      <DismissOnBack dismiss={cancel} unsaved={busy} />
      <p>{t("runbook.ui.deleteBody", { title: row.title })}</p>
      {error && <p className="rw-error" role="alert">{t("runbook.ui.deleteError")}</p>}
      <footer>
        <button className="rw-btn" disabled={busy} onClick={cancel}>{t("runbook.ui.cancel")}</button>
        <button className="rw-btn rw-danger" disabled={busy} onClick={async () => {
          setBusy(true);
          try { await deleteRunbook(row.id); onDone(); }
          catch { setError(true); setBusy(false); }
        }}>{t("runbook.ui.delete")}</button>
      </footer>
    </Modal>}
  </>;
}

function Reader({ rb, children, onNode, onOpen, nodeLabel }: {
  rb: ApiRunbook; children: ReactNode; onNode: Jump; onOpen: Jump; nodeLabel: (id: string) => string;
}) {
  const { t, i18n } = useTranslation();
  const { canEdit } = useAuth();
  const { NODES, RUNBOOKS } = useDorack();
  const ui = (key: string) => t("runbook.ui." + key);
  const navigate = useNavigate(), { state } = useLocation();
  const body = useRef<HTMLDivElement>(null);
  const [titles, setTitles] = useState<string[]>([]);
  const [active, setActive] = useState(0);
  const [versions, setVersions] = useState(false);
  const [sheet, setSheet] = useState(false);
  const readingPosition = useRef<number | null>(null);
  // A blocked history traversal can reset nested scrolling in WebKit before
  // the dialog closes. Restore only on dismissal, never on an explicit jump.
  useLayoutEffect(() => {
    if (sheet || readingPosition.current === null) return;
    if (body.current) body.current.scrollTop = readingPosition.current;
    readingPosition.current = null;
  }, [sheet]);
  const headings = () => Array.from(body.current!.querySelectorAll<HTMLElement>(".md-h"));
  useLayoutEffect(() => {
    setTitles(headings().map(h => h.textContent ?? ""));
  }, [rb.markdown]);
  function track() {
    const top = body.current!.getBoundingClientRect().top;
    let index = 0;
    for (const [i, heading] of headings().entries()) {
      if (heading.getBoundingClientRect().top > top + 40) break;
      index = i;
    }
    const scroll = body.current!;
    if (scroll.scrollTop > 0 && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1) {
      index = Math.max(0, titles.length - 1);
    }
    setActive(index);
  }
  function jump(index: number) {
    readingPosition.current = null;
    setSheet(false);
    const target = headings()[index];
    if (!target) body.current?.scrollTo(0, 0);
    else {
      target.scrollIntoView({ block: "start" });
      setActive(index);
    }
  }
  const context = <div className="rw-context">
    {!!titles.length && <nav aria-label={ui("toc")}><h3>{ui("contents")}</h3>
      {titles.map((title, i) => <button key={i} aria-current={active === i ? "location" : undefined}
        onClick={() => jump(i)}>{String(i + 1).padStart(2, "0")}　{title}</button>)}</nav>}
    {!!rb.nodeRefs.length && <section><h3>{ui("nodes")} <small>{rb.nodeRefs.length}</small></h3>
      {rb.nodeRefs.map(id => <button key={id} disabled={!NODES[id]} onClick={() => onNode(id)}>
        {NODES[id] && <NodeIcon node={NODES[id]} size={22} />}
        <span>{nodeLabel(id)}</span>{NODES[id] && <span aria-hidden="true">↗</span>}
      </button>)}</section>}
    {!!rb.meta?.runbookRefs?.length && <section><h3>{ui("related")}</h3>
      {rb.meta.runbookRefs.map(id => <button key={id} disabled={!RUNBOOKS[id]} onClick={() => onOpen(id)}>
        {RUNBOOKS[id]?.title ?? id}</button>)}</section>}
    {(["event", "report"] as const).filter(from => /^[0-9a-f-]{36}$/.test(String(rb.meta?.[from] ?? ""))).map(from => <section key={from}><h3>{t("monitoring.title")}</h3>
      <button data-testid={"runbook-" + from} onClick={() => navigate((from === "event" ? "/monitoring/history?event=" : "/monitoring/reports?report=") + rb.meta[from], { state: { mapFrom: state?.mapFrom && { ...state.mapFrom, page: undefined } } })}>
        <span>{t(from === "event" ? "monitoring.record.toEvent" : "monitoring.record.toReport")}</span><span aria-hidden="true">↗</span></button></section>)}
    <section><h3>{ui("updated")}</h3><time dateTime={rb.updatedAt}>{new Date(rb.updatedAt).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" })}</time>
      {!!rb.meta?.tags?.length && <p>{rb.meta.tags.map(tag => "#" + tag).join("　")}</p>}</section>
  </div>;
  return <>
    <div className="rw-reader" data-testid="runbook-reader">
      <div className="rw-scroll" ref={body} onScroll={track}>
        <article>
          <header>
            <div className="rv-meta">
              <span className={"rw-category cat-" + rb.category}>{t("runbook.category." + rb.category)}</span>
              {rb.meta?.severity && <span data-severity={rb.meta.severity}>{rb.meta.severity}</span>}
              {hasStatus(rb.category) && <span className={"rw-" + rb.status}>{t("runbook.state." + rb.status)}</span>}
              <time dateTime={rb.updatedAt}>{t("runbook.ui.modified", { time: relativeTime(rb.updatedAt, i18n.language) })}</time>
              {canEdit && <button className="rw-btn rv-open" data-testid="runbook-versions" onClick={() => setVersions(true)}>
                <Glyph name="copy" />{t("runbook.versions.open")}
              </button>}
            </div>
            <h1>{rb.title}</h1>{rb.summary && <p>{rb.summary}</p>}
          </header>
          <div className="rb-content">{rb.markdown.trim() ? children : <p>{ui("noText")}</p>}</div>
        </article>
      </div>
      <aside>{context}</aside>
    </div>
    <footer className="rw-mobile">
      <button onClick={event => {
        readingPosition.current = body.current?.scrollTop ?? null;
        event.currentTarget.focus();
        setSheet(true);
      }}><Glyph name="list" />{titles.length ? ui("toc") + " · " + titles.length : ui("info")}</button>
      <button onClick={() => jump(active + 1)}>{ui(active + 1 < titles.length ? "next" : "top")}<Glyph name="next" /></button>
    </footer>
    {versions && <RunbookVersions id={rb.id} onClose={() => setVersions(false)} />}
    {sheet && <Modal sheet title={ui(titles.length ? "toc" : "info")} onCancel={() => setSheet(false)}>
      <DismissOnBack dismiss={() => setSheet(false)} />
      {context}
    </Modal>}
  </>;
}
