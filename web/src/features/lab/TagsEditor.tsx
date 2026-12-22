// NodeDetail tag chip row + inline add input with autocomplete from the pool
// of tags already used on other nodes.
//
// Tags are stored at node.tags (a string[] column, see schema). Hybrid format:
// a bare label or "key:value". Parsing happens at search/filter time
// (lib/tag-color.parseTag), never on write — what the operator types is what
// gets stored, modulo trim.
//
// Suggestion pool excludes tags already on the current node, and "currently
// in use" means appearing on at least one other node right now: a tag that
// was removed from every node disappears from the pool. That matches the
// user's mental model (autocomplete = what's available today).

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TagChip } from "@/components/TagChip";
import { useSorack } from "@/lib/data-source/SorackData";

interface TagsEditorProps {
  node: any;
  updateNode: (id: string, patch: any) => Promise<any>;
}

export function TagsEditor({ node, updateNode }: TagsEditorProps) {
  const { t } = useTranslation();
  const { NODES } = useSorack();
  const tags: string[] = node?.tags ?? [];
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [highlight, setHighlight] = useState(-1);

  // Pool of tags available for autocomplete: every tag currently on any other
  // node, minus the ones this node already has. Deduplicated, sorted alpha.
  // Keyed by tags.join so it recomputes when the current node's tag set
  // changes (a removed tag should immediately reappear as a suggestion).
  const pool = useMemo(() => {
    const have = new Set(tags);
    const set = new Set<string>();
    for (const n of Object.values(NODES) as any[]) {
      if (n?.id === node?.id) continue;
      const ns = (n?.tags ?? []) as string[];
      for (const tagVal of ns) if (!have.has(tagVal)) set.add(tagVal);
    }
    return Array.from(set).sort();
  }, [NODES, node?.id, tags.join(",")]);

  // Filtered by draft substring (case-insensitive). Empty draft = full pool.
  const filtered = useMemo(() => {
    const q = draft.trim().toLowerCase();
    if (!q) return pool;
    return pool.filter((tagVal) => tagVal.toLowerCase().includes(q));
  }, [pool, draft]);

  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const editor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);

  // In a short sheet the keyboard may cover the last field even after focus.
  useEffect(() => {
    if (!editing) return;
    const viewport = window.visualViewport;
    function reveal() {
      if (document.activeElement !== input.current) return;
      editor.current?.scrollIntoView({ block: "nearest" });
    }
    reveal();
    viewport?.addEventListener("resize", reveal);
    return () => viewport?.removeEventListener("resize", reveal);
  }, [editing]);

  useEffect(() => {
    if (highlight >= 0) editor.current?.querySelector(".nd-tags-sug--active")?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  function closeInput(restoreFocus = false) {
    setEditing(false);
    setFailed(false);
    setDraft("");
    setHighlight(-1);
    if (restoreFocus) requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }));
  }

  async function commit(raw: string) {
    if (saving) return;
    const value = raw.trim();
    if (!value || tags.includes(value)) return closeInput(true);
    // Retain the chosen suggestion, even if only a prefix had been typed.
    setDraft(value);
    setHighlight(-1);
    setSaving(true);
    try {
      await updateNode(node.id, { tags: [...tags, value] });
      closeInput(document.activeElement === input.current);
    } catch {
      // The inventory write guard reports the error and rolls back the chip.
      // Keep the draft through blur while the user checks the latest state.
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  async function remove(target: string) {
    if (saving) return;
    setSaving(true);
    try {
      await updateNode(node.id, { tags: tags.filter(x => x !== target) });
    } catch {
      // The shared write guard reports failures and restores the original tags.
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="nd-tags" aria-busy={saving}>
      {tags.map(tag => (
        <TagChip key={tag} value={tag} onRemove={() => remove(tag)} disabled={saving} />
      ))}
      {editing ? (
        <div className="nd-tags-edit" ref={editor}
          onBlur={e => {
            if (!saving && !failed && !e.currentTarget.contains(e.relatedTarget)) closeInput();
          }}
          onKeyDown={e => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              if (!saving) closeInput(true);
            }
          }}>
          <div className="nd-tags-controls">
            <input
              autoFocus
              ref={input}
              className="nd-tags-input"
              aria-label={t("nd.addTag")}
              value={draft}
              readOnly={saving}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="env:prod, role:db, …"
              onChange={e => {
                const value = e.target.value;
                setFailed(false);
                setHighlight(-1);
                if (value.endsWith(",") && !(e.nativeEvent as InputEvent).isComposing) {
                  void commit(value.slice(0, -1));
                } else setDraft(value);
              }}
              onKeyDown={e => {
                if (saving || e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commit(filtered[highlight] ?? draft);
                } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setHighlight(h => Math.max(-1, Math.min(filtered.length - 1, h + (e.key === "ArrowDown" ? 1 : -1))));
                }
              }}
            />
            <button className="nd-tags-submit" type="button" disabled={saving || !draft.trim()}
              onMouseDown={e => e.preventDefault()} onClick={() => commit(draft)}>
              {saving ? "…" : t(failed ? "nd.retryTag" : "nd.submitTag")}
            </button>
            <button className="nd-tags-cancel" type="button" disabled={saving} aria-label={t("runbook.ui.cancel")}
              onMouseDown={e => e.preventDefault()} onClick={() => closeInput(true)}>×</button>
          </div>
          {!saving && !failed && filtered.length > 0 && (
            <div className="nd-tags-sugs">
              {filtered.map((tagVal, i) => (
                <button
                  key={tagVal}
                  type="button"
                  className={"nd-tags-sug" + (i === highlight ? " nd-tags-sug--active" : "")}
                  onMouseEnter={() => setHighlight(i)}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => commit(tagVal)}
                >
                  <TagChip value={tagVal} compact />
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <button ref={addButton} type="button" className="nd-tags-add" disabled={saving}
          onClick={() => setEditing(true)} aria-label={t("nd.addTag")}>
          + {t("nd.addTag")}
        </button>
      )}
    </div>
  );
}
