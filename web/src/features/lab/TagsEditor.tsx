import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { TagChip } from "@/components/TagChip";
import { useAuth } from "@/lib/auth/AuthProvider";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { useDorack } from "@/lib/data-source/DorackData";
import type { ApiNode } from "@/lib/data-source/api";
import "./TagsEditor.css";

type Props = {
  node: Pick<ApiNode, "id" | "name" | "tags">;
  activeTags: string[];
  onToggleFilter: (tag: string) => void;
};

export function TagsEditor(props: Props) {
  const { node, activeTags, onToggleFilter } = props;
  const { t } = useTranslation();
  const { canEdit } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  // Selecting a card replaces the map entry. Give the editor its own entry
  // so Back also works when a node was opened directly from a bookmark.
  const open = canEdit && location.state?.tagEditor === node.id;
  function edit() {
    navigate(location.pathname + location.search + location.hash, {
      state: { ...location.state, tagEditor: node.id },
    });
  }
  const tags = Array.from(new Set(node.tags ?? []));
  // The rest is in the editor. Without that all of them are here.
  const shown = canEdit ? 2 : tags.length;
  if (!canEdit && !tags.length) return null;
  return (
    <div className="nd-tags">
      <div className="nd-tag-strip">
        {tags.length === 0 && <span>{t("nd.emptyTags")}</span>}
        {tags.slice(0, shown).map(tag => (
          <button key={tag} type="button" aria-pressed={activeTags.includes(tag)}
            title={t("nd.toggleTagFilter", { tag })} aria-label={t("nd.toggleTagFilter", { tag })}
            onClick={() => onToggleFilter(tag)}>
            <TagChip value={tag} active={activeTags.includes(tag)} />
          </button>
        ))}
        {tags.length > shown && <button type="button" className="nd-tag-more" aria-haspopup="dialog"
          aria-label={t("nd.moreTags", { count: tags.length - 2 })} onClick={edit}>
          +{tags.length - 2}
        </button>}
      </div>
      {canEdit && <button type="button" className="nd-tags-add" aria-haspopup="dialog" onClick={edit}>
        {t(tags.length ? "nd.editTags" : "nd.addTag")}
      </button>}
      {open && <TagDialog {...props} />}
    </div>
  );
}

function TagDialog({ node, activeTags, onToggleFilter }: Props) {
  const { t } = useTranslation();
  const { NODES, updateNode } = useDorack();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const outside = useRef(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(-1);
  const [preview, setPreview] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  const onClose = () => setLeaving(true);
  // Remove the dirty guard before popping the entry on explicit save/discard.
  useEffect(() => { if (leaving) navigate(-1); }, [leaving, navigate]);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const busy = state === "busy";

  // Store only the user's additions/removals. Reapply them to the latest
  // inventory after a refresh, rollback or version conflict.
  const [changes, setChanges] = useState(new Map<string, boolean>());
  const saved = new Set(node.tags ?? []);
  const selected = new Set(saved);
  const pending = [...changes].filter(([tag, include]) => saved.has(tag) !== include);
  const count = pending.length;
  for (const [tag, include] of pending) {
    if (include) selected.add(tag);
    else selected.delete(tag);
  }

  const usage = useMemo(() => {
    const index = new Map<string, { id: string; name: string }[]>();
    for (const item of Object.values(NODES)) {
      for (const tag of new Set<string>(item.tags ?? [])) {
        const rows = index.get(tag) ?? [];
        rows.push(item);
        index.set(tag, rows);
      }
    }
    return index;
  }, [NODES]);
  const term = query.trim();
  const matches = useMemo(() => {
    const q = term.toLowerCase();
    return [...usage.keys()].filter(tag => tag.toLowerCase().includes(q))
      .sort((a, b) => Number(b === term) - Number(a === term) || a.localeCompare(b));
  }, [term, usage]);
  const additions = [...new Set(term.split(/[,，、]/).map(s => s.trim()).filter(s => s && !selected.has(s)))];

  useLayoutEffect(() => {
    const box = dialog.current!;
    box.showModal();
    return () => box.close();
  }, []);
  useLayoutEffect(() => {
    const box = dialog.current!;
    box.querySelector(".nt-scroll")?.scrollTo(0, 0);
    if (confirm || preview !== null || matchMedia("(pointer: coarse)").matches) box.querySelector<HTMLElement>(".nt-back")?.focus();
    else input.current?.focus({ preventScroll: true });
  }, [confirm, preview]);
  useLayoutEffect(() => {
    if (cursor >= 0) dialog.current?.querySelector(".nt-current")?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  function change(tags: string[], include: boolean) {
    if (busy) return;
    const next = new Map(changes);
    for (const tag of tags) {
      if (include === saved.has(tag)) next.delete(tag);
      else next.set(tag, include);
    }
    setChanges(next);
    setState("idle");
  }

  function addTyped() {
    if (!additions.length || busy) return;
    change(additions, true);
    setQuery("");
    setCursor(-1);
    input.current?.focus();
  }

  function back() {
    if (busy) return;
    if (confirm) setConfirm(false);
    else if (preview !== null) setPreview(null);
    else if (count) setConfirm(true);
    else onClose();
  }

  async function save() {
    if (!count || busy) return;
    setState("busy");
    try {
      await updateNode(node.id, { tags: [...selected] });
      onClose();
    } catch {
      setState("failed");
    }
  }

  const previewing = preview !== null;
  const rows = previewing ? usage.get(preview) ?? [] : [];
  const title = confirm ? "nd.discardTagTitle" : previewing ? "nd.usingTag" : "nd.editTags";
  return (
    <dialog ref={dialog} role="dialog" aria-modal="true" aria-labelledby={id} className="nt-editor"
      aria-busy={busy}
      onCancel={event => { event.preventDefault(); back(); }}
      onPointerDown={event => { outside.current = event.target === event.currentTarget; }}
      onPointerCancel={() => { outside.current = false; }}
      onClick={event => {
        if (outside.current && event.target === event.currentTarget) back();
        outside.current = false;
      }}>
      {!leaving && (previewing || confirm || !!count || busy) &&
        <DismissOnBack dismiss={back} unsaved={!!count || busy} />}
      <div className="nt-panel">
        <header className="nt-heading">
          <button type="button" className="nt-back" onClick={back} disabled={busy}
            aria-label={t(previewing ? "nd.backToTags" : "action.cancel")}>←</button>
          <h2 id={id}>{t(title)}</h2>
          <button type="button" onClick={back} disabled={busy} aria-label={t("action.close")}>×</button>
        </header>
        {confirm ? <>
          <div className="nt-scroll">
            <p>{t("nd.discardTagHint", { name: node.name, count })}</p>
            <ul className="nt-changes">
              {pending.map(([tag, include]) => <li key={tag}>
                <span>{t(include ? "nd.submitTag" : "nd.dropTag")}</span><TagChip value={tag} />
              </li>)}
            </ul>
          </div>
          <footer>
            <button type="button" onClick={back}>{t("nd.keepEditing")}</button>
            <button type="button" className="nt-discard" onClick={onClose}>{t("nd.discardTags")}</button>
          </footer>
        </> : previewing ? <>
          <div className="nt-scroll">
            <div className="nt-name"><TagChip value={preview} /><span>{t("nd.tagUsage", { count: rows.length })}</span></div>
            <p>{t("nd.savedUsageHint")}</p>
            {rows.map(item => <div key={item.id} className="nt-node">
              <strong>{item.name}</strong>{item.id !== item.name && <small>{item.id}</small>}
            </div>)}
          </div>
          <footer>
            <button type="button" onClick={back}>{t("nd.backToTags")}</button>
            <button type="button" className="nt-primary" disabled={!rows.length && !activeTags.includes(preview)}
              onClick={() => {
                onToggleFilter(preview);
                if (count) setPreview(null);
                else onClose();
              }}>{t(activeTags.includes(preview) ? "nd.unfilterTag" : "nd.filterTag")}</button>
          </footer>
        </> : <>
          <div className="nt-scroll">
            <div className="nt-name"><strong>{node.name}</strong><span>{t("nd.tagCount", { count: selected.size })}</span></div>
            <div className="nt-selection">
              {[...selected].map(tag => <TagChip key={tag} value={tag} disabled={busy}
                onRemove={() => change([tag], false)} />)}
              {!selected.size && <span>{t("nd.emptyTags")}</span>}
            </div>
            <div className="nt-search">
              <label htmlFor={id + "-search"}>{t("nd.findTag")}</label>
              <div>
                <input id={id + "-search"} className="nd-tags-input" ref={input}
                  autoComplete="off" autoCapitalize="none" spellCheck={false} readOnly={busy}
                  placeholder={t("nd.tagExample")} value={query}
                  role="combobox" aria-controls={id + "-list"} aria-expanded={!!matches.length}
                  aria-autocomplete="list" aria-activedescendant={matches[cursor] ? id + "-" + cursor : undefined}
                  onChange={event => { setQuery(event.target.value); setCursor(-1); }}
                  onKeyDown={event => {
                    if (busy || event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Enter" || event.key === ",") {
                      event.preventDefault();
                      const tag = matches[cursor];
                      if (event.key === "Enter" && tag) change([tag], !selected.has(tag));
                      else addTyped();
                    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      setCursor(i => Math.max(-1, Math.min(matches.length - 1, i + (event.key === "ArrowDown" ? 1 : -1))));
                    }
                  }} />
                <button type="button" disabled={busy || !additions.length} onClick={addTyped}>
                  {t("nd.submitTag")}
                </button>
              </div>
            </div>
            <h3>{t("nd.usedTags")}</h3>
            <div className="nt-options">
              <div id={id + "-list"} role="listbox" aria-multiselectable="true" aria-label={t("nd.usedTags")}>
                {matches.map((tag, i) => (
                  <button type="button" key={tag} id={id + "-" + i} role="option" disabled={busy}
                    className={"nd-tags-sug" + (cursor === i ? " nt-current" : "")}
                    aria-selected={selected.has(tag)}
                    onClick={() => { change([tag], !selected.has(tag)); setCursor(-1); }}>
                    <span aria-hidden="true">{selected.has(tag) && "✓"}</span><b title={tag}>{tag}</b>
                  </button>
                ))}
              </div>
              <div className="nt-counts">
                {matches.map(tag => <button type="button" key={tag} disabled={busy}
                  aria-label={t("nd.showTagNodes", { tag, count: usage.get(tag)!.length })}
                  onClick={() => setPreview(tag)}>
                  {t("nd.tagUsage", { count: usage.get(tag)!.length })} <span aria-hidden="true">›</span>
                </button>)}
              </div>
            </div>
            {!matches.length && <p>{t(term ? "nd.newTagHint" : "nd.firstTagHint")}</p>}
          </div>
          {state === "failed" && <p className="nt-error" role="alert">{t(count ? "nd.tagFailed" : "nd.tagAlreadySaved")}</p>}
          <footer>
            <button type="button" onClick={back} disabled={busy}>{t("action.cancel")}</button>
            <button type="button" className="nt-primary nd-tags-submit" onClick={save} disabled={busy || !count}>
              {busy ? "…" : t(state === "failed" && count ? "nd.retryTag" : count ? "nd.saveTags" : "action.save", { count })}
            </button>
          </footer>
        </>}
      </div>
    </dialog>
  );
}
