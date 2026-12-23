// Split-view runbook editor. Left = CodeMirror with markdown syntax; right
// = caller-rendered preview (so the existing inline [[id]] mention
// handling is shared with the reader).
//
// Save model: debounced auto-save (1.5s after typing pauses) plus a Cmd+S
// flush for impatient hands. The mutation runs via the SorackData hook so
// react-query cache stays in sync.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { diffLines } from "diff";
import { useSorack } from "@/lib/data-source/SorackData";
import { RunbookGitDiffModal } from "@/features/git/RunbookGitDiffModal";
import { uploadRunbookAttachment } from "@/lib/data-source/api";
import CodeMirror, { EditorView } from "@uiw/react-codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { autocompletion, completionKeymap, acceptCompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { keymap, type EditorView as CMEditorView } from "@codemirror/view";
import { Prec } from "@codemirror/state";
import { useIsDesktop } from "@/lib/use-is-desktop";

import { Dropdown } from "@/components/Dropdown";
import type { ApiRunbook } from "@/lib/data-source/api";
import { LineInput } from "@/components/LineInput";
import { categories, statuses, hasStatus, RefsRow } from "./RunbookControls";
import { useRunbookDraft } from "./RunbookDraft";

const PCT_LS_KEY = "sorack-rb-editor-pct";
const VIEW_LS_KEY = "sorack-rb-editor-view";
type ViewMode = "split" | "edit" | "preview";

export interface MentionItem { id: string; label: string; }
export interface MentionSources {
  nodes: MentionItem[];
  runbooks: MentionItem[];
}

export interface RunbookEditorProps {
  row: ApiRunbook;
  onJumpNode: (id: string) => void;
  onJumpRunbook: (id: string) => void;
  previewRender: (md: string, onToggleTask?: (line: number, next: boolean) => void) => ReactNode;
  mentions: MentionSources;
}

// Rewrite the checkbox marker at a 1-indexed source line so a click in
// the preview produces a normal markdown edit (and therefore a normal
// dirty + auto-save). No-ops when the target line isn't a task item.
function toggleTaskAtLine(md: string, lineNumber: number, next: boolean): string {
  const lines = md.split("\n");
  const i = lineNumber - 1;
  if (i < 0 || i >= lines.length) return md;
  const m = lines[i].match(/^(\s*[-*+]\s+\[)([ xX])(\].*)$/);
  if (!m) return md;
  lines[i] = m[1] + (next ? "x" : " ") + m[3];
  return lines.join("\n");
}

// Builds the autocomplete source consumed by @codemirror/autocomplete. The
// regex captures everything from `[[` to the cursor; we re-parse to know
// whether the user picked a kind yet, then suggest from the matching list.
function makeMentionSource(mentionsRef: { current: MentionSources }) {
  return (context: CompletionContext): CompletionResult | null => {
    const m = context.matchBefore(/\[\[[\w:-]*/);
    if (!m) return null;
    const text = m.text; // includes leading "[["
    const inner = text.slice(2); // after "[["
    const colonAt = inner.indexOf(":");
    const kind = colonAt >= 0 ? inner.slice(0, colonAt) : "";
    const prefix = colonAt >= 0 ? inner.slice(colonAt + 1) : inner;

    const { nodes, runbooks } = mentionsRef.current;
    const candidates: Array<{ kind: "node" | "runbook"; item: MentionItem }> = [];
    if (!kind || kind === "node") {
      for (const it of nodes) candidates.push({ kind: "node", item: it });
    }
    if (!kind || kind === "runbook") {
      for (const it of runbooks) candidates.push({ kind: "runbook", item: it });
    }
    const lower = prefix.toLowerCase();
    const filtered = candidates
      .filter(({ item }) => item.id.toLowerCase().includes(lower) || item.label.toLowerCase().includes(lower))
      .slice(0, 40);
    if (filtered.length === 0 && !context.explicit) return null;

    return {
      from: m.from,
      to: m.to,
      // We already filtered by id AND label above; CodeMirror's built-in
      // re-filter would then match the user's prefix against `label`
      // (= `[[node:id]]`) and miss anything found via the human name.
      filter: false,
      options: filtered.map(({ kind: k, item }) => {
        const insert = `[[${k}:${item.id}]]`;
        return {
          label: insert,
          displayLabel: item.id,
          detail: `${k} · ${item.label}`,
          // Skip a trailing `]]` if the user already typed one; without this
          // accepting after `[[node:k|]]` left `[[node:k8s-cluster]]]]`.
          apply: (view: CMEditorView, _c: unknown, from: number, to: number) => {
            const after = view.state.doc.sliceString(to, to + 2);
            const finalTo = after === "]]" ? to + 2 : to;
            view.dispatch({
              changes: { from, to: finalTo, insert },
              selection: { anchor: from + insert.length },
            });
          },
        };
      }),
    };
  };
}


// Unified diff modal. Defined OUTSIDE RunbookEditor so each render doesn't
// build a fresh component type (which would remount the modal and lose
// internal scroll position). Direction: base = external (disk), head =
// draft (mine) — standard git-diff orientation so `+` reads as "lines I
// added vs disk", `-` as "lines disk has that I'd discard if I keep mine".
interface DiffModalProps {
  draft: string;
  external: string;
  title: string;
  closeLabel: string;
  emptyLabel: string;
  onClose: () => void;
}
function DiffModal({ draft, external, title, closeLabel, emptyLabel, onClose }: DiffModalProps) {
  // Esc closes. Capture-phase + stopImmediatePropagation so the underlying
  // Sheet / panel doesn't also dismiss on the same keystroke (the gallery
  // had the same trap — `1d16008`).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true } as any);
  }, [onClose]);

  // diff once per (draft, external) pair. Modal usually opens, user reads,
  // closes — recomputation only matters if a typing session reopens it.
  const lines = useMemo(() => {
    const parts = diffLines(external, draft);
    const out: Array<{ kind: "add" | "del" | "ctx"; text: string; key: string }> = [];
    parts.forEach((part, pi) => {
      const kind: "add" | "del" | "ctx" = part.added ? "add" : part.removed ? "del" : "ctx";
      // `diffLines` returns groups whose value ends in a trailing "\n" for
      // each terminated line; splitting then drops the resulting empty
      // sentinel without touching genuine blank lines inside the group.
      const rawLines = part.value.split("\n");
      if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();
      rawLines.forEach((line, li) => {
        out.push({ kind, text: line, key: `${pi}-${li}` });
      });
    });
    return out;
  }, [draft, external]);

  const hasChanges = lines.some((l) => l.kind !== "ctx");

  return createPortal(
    <div className="rb-diff-overlay" onClick={onClose}>
      <div
        className="rb-diff-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="rb-diff-head">
          <span className="rb-diff-title">{title}</span>
          <button className="rb-diff-close" onClick={onClose} aria-label={closeLabel} title={closeLabel}>✕</button>
        </div>
        <div className="rb-diff-body">
          {!hasChanges ? (
            <div className="rb-diff-empty">{emptyLabel}</div>
          ) : (
            lines.map((l) => (
              <div key={l.key} className={`rb-diff-line rb-diff-line--${l.kind}`}>
                <span className="rb-diff-prefix">
                  {l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}
                </span>
                <span className="rb-diff-text">{l.text || " "}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function RunbookEditor({ row, previewRender, onJumpNode, onJumpRunbook, mentions }: RunbookEditorProps) {
  const runbookId = row.id;
  const { t } = useTranslation("common");
  const { gitStatus } = useSorack();
  const gitDirty = Boolean(
    gitStatus?.configured && gitStatus?.repo && gitStatus.dirtyFiles?.includes(`${runbookId}.md`),
  );
  const [gitDiffOpen, setGitDiffOpen] = useState(false);

  // Keep mention sources in a ref so the completion source (built once) reads
  // the latest list each invocation without us recreating the extension.
  const mentionsRef = useRef(mentions);
  mentionsRef.current = mentions;

  const [uploads, setUploads] = useState(0);
  const uploading = uploads > 0;
  const { draft, mine, incoming, change, conflict: hasConflict, reload, save, valid, saving, state, notice, guard } = useRunbookDraft(row, uploading);
  const [diffOpen, setDiffOpen] = useState(false);
  const diffText = ({ markdown, ...meta }: typeof draft) =>
    JSON.stringify(meta, null, 2) + "\n\n" + markdown;
  const isDesktop = useIsDesktop();
  const [expanded, setExpanded] = useState(isDesktop);
  const ui = (key: string) => t("runbook.ui." + key);
  const previewRenderRef = useRef(previewRender);
  previewRenderRef.current = previewRender;
  const content = draft.markdown;
  const contentRef = useRef(content);
  contentRef.current = content;
  const handleChange = (markdown: string) => {
    if (markdown !== contentRef.current) change({ markdown });
  };
  const handleChangeRef = useRef(handleChange);
  handleChangeRef.current = handleChange;

  // Cache the rendered preview against `content` (+ runbookId) so
  // external rerenders — the 5s inventory poll, 10s git-status poll,
  // SSE pings, any unrelated SorackData context churn — don't drop into
  // the markdown layer and rebuild every `<img>`, which is what caused
  // the visible flicker. Typing still invalidates because content
  // changes; everything else gets the same memoized element back.
  const renderedPreview = useMemo(() => {
    return previewRenderRef.current(content, (line, next) => {
      const updated = toggleTaskAtLine(contentRef.current, line, next);
      if (updated !== contentRef.current) handleChangeRef.current?.(updated);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, runbookId]);

  // View mode + split ratio. Persisted so the user's layout sticks across
  // sessions. On mobile, `split` collapses to `edit` (Preview takes the full
  // pane in its own mode); the desktop 3-state toggle is hidden.
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const v = localStorage.getItem(VIEW_LS_KEY);
    return v === "edit" || v === "preview" || v === "split" ? v : "split";
  });
  const [editPct, setEditPct] = useState<number>(() => {
    const v = Number(localStorage.getItem(PCT_LS_KEY));
    return Number.isFinite(v) && v >= 20 && v <= 80 ? v : 50;
  });
  useEffect(() => { localStorage.setItem(VIEW_LS_KEY, viewMode); }, [viewMode]);
  useEffect(() => { localStorage.setItem(PCT_LS_KEY, String(editPct)); }, [editPct]);

  // Drag the splitter to resize. Capture pointer + compute ratio against the
  // split element's bounding rect each move.
  const splitRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startPct: number; rectW: number } | null>(null);
  const onSplitterDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!splitRef.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.classList.add("rb-editor-divider--dragging");
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    dragRef.current = { startX: e.clientX, startPct: editPct, rectW: splitRef.current.getBoundingClientRect().width };
  };
  const onSplitterMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const pct = dragRef.current.startPct + (dx / dragRef.current.rectW) * 100;
    setEditPct(Math.max(20, Math.min(80, pct)));
  };
  const onSplitterUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    e.currentTarget.classList.remove("rb-editor-divider--dragging");
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    dragRef.current = null;
  };

  // Mobile uses Edit / Preview tabs only. Force a non-split mode and coerce
  // any persisted `split` to `edit` so the layout makes sense in one column.
  const effectiveMode: ViewMode = !isDesktop && viewMode === "split" ? "edit" : viewMode;
  const showEdit = effectiveMode === "edit" || effectiveMode === "split";
  const showPreview = effectiveMode === "preview" || effectiveMode === "split";
  const gridCols = effectiveMode === "split"
    ? `minmax(0, ${editPct}fr) 6px minmax(0, ${100 - editPct}fr)`
    : showEdit ? "1fr 0 0" : "0 0 1fr";

  // Attachment upload. We keep the editor view + the upload state in refs
  // so the CodeMirror extensions (built once on mount, see useMemo below)
  // read the current values instead of the ones captured at mount time.
  // (runbookIdRef is declared with the save chain near the top.)
  const viewRef = useRef<CMEditorView | null>(null);
  const [uploadErr, setUploadErr] = useState<string>("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const insertAtCursor = (text: string) => {
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: text },
      selection: { anchor: sel.from + text.length },
    });
    // The transaction routes back through onChange → handleChange, so
    // dirty / debounce / auto-save all behave as if the user typed.
  };

  const handleUpload = async (file: File) => {
    if (!file) return;
    setUploads(n => n + 1); setUploadErr("");
    try {
      const result = await uploadRunbookAttachment(runbookId, file);
      const isImage = (file.type || result.contentType || "").startsWith("image/");
      const label = result.filename;
      const url = `./${runbookId}/${encodeURIComponent(result.filename)}`;
      insertAtCursor(isImage ? `![${label}](${url})` : `[${label}](${url})`);
    } catch (e: any) {
      setUploadErr(String(e?.message ?? e));
      setTimeout(() => setUploadErr(""), 4000);
    } finally {
      setUploads(n => n - 1);
    }
  };
  const handleUploadRef = useRef(handleUpload);
  handleUploadRef.current = handleUpload;

  const extensions = useMemo(() => [
    markdown(),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": t("runbook.ui.editor") }),
    autocompletion({
      override: [makeMentionSource(mentionsRef)],
      activateOnTyping: true,
      closeOnBlur: true,
    }),
    // Tab also accepts a completion (default is Enter only). High precedence
    // so it wins over markdown's Tab indent binding (otherwise Tab would just
    // shift text right while the completion popup stays open).
    Prec.high(keymap.of([{ key: "Tab", run: acceptCompletion }])),
    keymap.of(completionKeymap),
    // Paste & drop file uploads. Both surface as the same upload-and-
    // insert flow as the toolbar button, so the user has three ways
    // (paste/drop/click) without three code paths.
    EditorView.domEventHandlers({
      paste: (event) => {
        const files = event.clipboardData?.files;
        if (!files || files.length === 0) return false;
        event.preventDefault();
        for (const f of Array.from(files)) void handleUploadRef.current(f);
        return true;
      },
      drop: (event, view) => {
        const files = event.dataTransfer?.files;
        if (!files || files.length === 0) return false;
        event.preventDefault();
        // Move the cursor to the drop location before inserting so the
        // attachment lands where the user pointed, not at the previous
        // caret. posAtCoords returns null for clicks outside the doc
        // (header padding etc.) — in that case keep the existing
        // selection rather than crash.
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos !== null) view.dispatch({ selection: { anchor: pos } });
        for (const f of Array.from(files)) void handleUploadRef.current(f);
        return true;
      },
    }),
  ], [t]);

  return (
    <div className="rb-editor">
      <div className="rw-edit-head">
        <div className="rw-edit-title">
          {expanded ? <LineInput aria-label={ui("title")} value={draft.title} onValue={title => change({ title })} />
            : <strong title={draft.title}>{draft.title}</strong>}
          <button className="rw-btn" data-testid="runbook-info" aria-expanded={expanded} aria-label={ui("details")} onClick={() => setExpanded(!expanded)}>
            {ui("info")} {expanded ? "⌃" : "⌄"}
          </button>
        </div>
        {!valid && <span role="alert" className="rw-error">{ui("required")}</span>}
        {expanded && <>
          <div className="rw-edit-fields">
            <Dropdown value={draft.category} ariaLabel={ui("type")} onChange={value => change({ category: value as ApiRunbook["category"] })}
              options={categories.map(value => ({ value, label: t("runbook.category." + value) }))} />
            {hasStatus(draft.category) && <Dropdown value={draft.status} ariaLabel={ui("state")}
              onChange={value => change({ status: value as ApiRunbook["status"] })}
              options={statuses.map(value => ({ value, label: t("runbook.state." + value) }))} />}
            <input aria-label={ui("summary")} placeholder={ui("summary")} value={draft.summary} onChange={e => change({ summary: e.target.value })} />
          </div>
          <div className="rw-relations">
            <RefsRow label={ui("nodes")} options={mentions.nodes} ids={draft.nodeRefs}
              onChange={nodeRefs => change({ nodeRefs })} onJump={onJumpNode} />
            <RefsRow label={ui("related")} options={mentions.runbooks} ids={draft.runbookRefs}
              onChange={runbookRefs => change({ runbookRefs })} onJump={onJumpRunbook} />
          </div>
        </>}
      </div>
      {guard}
      {notice}
      <div className="rb-editor-statusbar">
        <span className={`rb-editor-status rb-editor-status--${state}`} role="status" data-testid="runbook-save-status">
          {ui(uploading ? "upload" : state)}
        </span>
        <div className="rb-editor-viewbtns" role="group" aria-label={ui("actions")}>
          <button
            type="button"
            className="rb-editor-viewbtn rb-editor-viewbtn--icon"
            onClick={() => void save()} data-testid="runbook-save"
            disabled={saving || !valid || hasConflict}
            title={t("runbook.save", { defaultValue: "save now (⌘S)" })}
            aria-label={t("runbook.save", { defaultValue: "save" })}
          >
            {/* floppy — outer rect + small inset (label area). Two
                shapes, no fussy details. */}
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
              <rect x="5" y="9" width="6" height="4.5" />
            </svg>
          </button>
          <button
            type="button"
            className="rb-editor-viewbtn rb-editor-viewbtn--icon"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            title={t("runbook.attach", { defaultValue: "attach file" })}
            aria-label={t("runbook.attach", { defaultValue: "attach file" })}
          >
            {uploading ? (
              <span aria-hidden="true">…</span>
            ) : (
              // paperclip — single continuous path, no fussy curves
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M11.5 4.5l-6 6a2 2 0 1 0 2.8 2.8l5.7-5.7a3 3 0 1 0-4.2-4.2L4 9" />
              </svg>
            )}
          </button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          hidden
          onChange={(e) => {
            const files = e.target.files;
            if (files) for (const f of Array.from(files)) void handleUpload(f);
            e.target.value = "";
          }}
        />
        {gitDirty && (
          <button
            type="button"
            className="rb-editor-gitdiff"
            onClick={() => setGitDiffOpen(true)}
            title={t("git.viewDiff", { defaultValue: "view git diff" })}
          >git diff</button>
        )}
        {uploadErr && <span className="rb-editor-upload-err">{uploadErr}</span>}
        <div className="rb-editor-viewbtns rb-editor-viewbtns--right" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={effectiveMode === "edit"}
            className={`rb-editor-viewbtn ${effectiveMode === "edit" ? "rb-editor-viewbtn--on" : ""}`}
            onClick={() => setViewMode("edit")}
            >{ui("edit")}</button>
          {isDesktop && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveMode === "split"}
              className={`rb-editor-viewbtn ${effectiveMode === "split" ? "rb-editor-viewbtn--on" : ""}`}
              onClick={() => setViewMode("split")}
              >{ui("split")}</button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={effectiveMode === "preview"}
            className={`rb-editor-viewbtn ${effectiveMode === "preview" ? "rb-editor-viewbtn--on" : ""}`}
            onClick={() => setViewMode("preview")}
            >{ui("preview")}</button>
        </div>
      </div>
      {gitDiffOpen && (
        <RunbookGitDiffModal
          runbookId={runbookId}
          title={t("git.diffTitle", { id: runbookId, defaultValue: `diff — ${runbookId}.md` })}
          onClose={() => setGitDiffOpen(false)}
        />
      )}
      {hasConflict && (
        <div className="rb-editor-conflict" role="status">
          <span className="rb-editor-conflict-msg">{t("runbook.conflict.message")}</span>
          <button
            type="button"
            className="rb-editor-conflict-btn"
            onClick={() => setDiffOpen(true)}
          >{t("runbook.conflict.viewDiff")}</button>
          <button
            type="button"
            className="rb-editor-conflict-btn rb-editor-conflict-btn--accept"
            onClick={() => { setDiffOpen(false); reload(); }}
          >{t("runbook.conflict.reload")}</button>
          <button
            type="button"
            className="rb-editor-conflict-btn"
            onClick={() => { setDiffOpen(false); void save(true); }}
          >{ui("keep")}</button>
        </div>
      )}
      {hasConflict && diffOpen && (
        <DiffModal
          draft={diffText(mine)}
          external={diffText(incoming)}
          title={t("runbook.conflict.diffTitle")}
          closeLabel={t("runbook.conflict.dismiss")}
          emptyLabel={t("runbook.conflict.diffEmpty")}
          onClose={() => setDiffOpen(false)}
        />
      )}
      <div className="rb-editor-split" ref={splitRef} style={{ gridTemplateColumns: gridCols }}>
        <div
          className="rb-editor-pane rb-editor-pane--edit"
          style={{ gridColumn: 1, display: showEdit ? undefined : "none" }}
        >
          <CodeMirror
            value={content}
            onChange={handleChange}
            extensions={extensions}
            onCreateEditor={(view) => { viewRef.current = view; }}
            theme="none"
            basicSetup={{
              lineNumbers: false,
              foldGutter: false,
              highlightActiveLineGutter: false,
            }}
            style={{ height: "100%", fontSize: 13 }}
          />
        </div>
        <div
          className="rb-editor-divider"
          style={{ gridColumn: 2, display: effectiveMode === "split" ? undefined : "none" }}
          onPointerDown={onSplitterDown}
          onPointerMove={onSplitterMove}
          onPointerUp={onSplitterUp}
          onPointerCancel={onSplitterUp}
          role="separator"
          aria-orientation="vertical"
        />
        <div
          className="rb-editor-pane rb-editor-pane--preview"
          style={{ gridColumn: 3, display: showPreview ? undefined : "none" }}
        >
          <div className="rb-content">{renderedPreview}</div>
        </div>
      </div>
    </div>
  );
}
