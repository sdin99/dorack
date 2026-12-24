import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { TagChip } from "@/components/TagChip";
import { hasStatus } from "@/features/lab/RunbookControls";
import { useDorack, type SearchHit } from "@/lib/data-source/DorackData";
import { parseTag, tagHue } from "@/lib/tag-color";
import { useIsDesktop } from "@/lib/use-is-desktop";
import "./SearchBox.css";

// Each kind has its own limit, so many matching nodes never hide a runbook.
// With runbooks to show, a few nodes come first and both stay on screen.
const STEP = { node: 20, runbook: 10 };
const FEW = { desktop: 6, phone: 4 };
type Kind = keyof typeof STEP;
type Item = { kind: Kind; hit: SearchHit | null } | { kind: "tag"; tag: string };

// A # at the start of a word asks for a tag, up to the caret.
const ASKED = /(?:^|\s)#(\S*)$/;

// Whole tag, whole value ("prod" of "env:prod"), start of either, any part.
function rankTags(tags: string[], part: string) {
  const want = part.toLowerCase();
  return tags.map(tag => {
    const text = tag.toLowerCase(), { value } = parseTag(text);
    const rank = [text === want, value === want, text.startsWith(want) || value.startsWith(want), text.includes(want)].indexOf(true);
    return { tag, rank };
  }).filter(row => row.rank >= 0).sort((a, b) => a.rank - b.rank);
}

const icon = {
  search: <svg width="20" height="20" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><circle cx="10" cy="10" r="6" /><path d="M15 15l4 4" /></svg>,
  book: <svg width="20" height="20" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 4h10a2 2 0 0 1 2 2v12H7a2 2 0 0 1-2-2V4z" /><path d="M5 16a2 2 0 0 1 2-2h10" /></svg>,
};

interface Props {
  filters: {
    activeTags: string[];
    availableTags: string[];
    onAddTag: (tag: string) => void;
    onRemoveTag: (tag: string) => void;
  };
  onPickNode: (id: string) => void;
  onPickRunbook: (id: string) => void;
  onClose: () => void;
  // Shown at the end of the field.
  action?: ReactNode;
}

// The one search for the map and the phone overlay. The text starts empty each
// time it opens and only lists results. Tags picked with # are the tag filter
// of the map and the tree, so they stay after the search closes.
export function SearchBox({ filters, onPickNode, onPickRunbook, onClose, action }: Props) {
  const { activeTags, availableTags, onAddTag, onRemoveTag } = filters;
  const { t } = useTranslation();
  const { NODES, searchAll } = useDorack();
  const isDesktop = useIsDesktop();
  const [q, setQ] = useState("");
  const [caret, setCaret] = useState(0);
  const [more, setMore] = useState({ node: 0, runbook: 0 });
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const byKey = useRef(false);
  const pointer = useRef("");
  const listId = useId();

  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  // Many tags scroll inside the field. The text stays in view below them.
  useEffect(() => { field.current?.scrollTo(0, field.current.scrollHeight); }, [activeTags]);

  const write = (text: string, place = text.length) => {
    setQ(text);
    setCaret(place);
    setCursor(0);
    setMore({ node: 0, runbook: 0 });
    input.current?.focus({ preventScroll: true });
  };
  // The word that asked for the tag gives way to the chip.
  const pickTag = (tag: string, text = q, place = caret) => {
    onAddTag(tag);
    write((text.slice(0, place).replace(ASKED, "") + " " + text.slice(place).replace(/^\S+/, "")).replace(/\s+/g, " ").trim());
  };
  const free = useMemo(() => availableTags.filter(tag => !activeTags.includes(tag)), [availableTags, activeTags]);
  // Without a matching tag, # is plain text and finds a title such as "#1".
  const asked = q.slice(0, caret).match(ASKED)?.[1];
  const tags = useMemo(() => asked === undefined ? [] : rankTags(free, asked), [asked, free]);
  const counts = useMemo(() => {
    const total = new Map<string, number>();
    if (tags.length) for (const n of Object.values(NODES) as { tags?: string[] }[]) {
      const own = new Set(n.tags);
      if (activeTags.every(tag => own.has(tag))) own.forEach(tag => total.set(tag, (total.get(tag) ?? 0) + 1));
    }
    return total;
  }, [NODES, activeTags, !tags.length]);

  const groups = useMemo(() => {
    const hits = tags.length ? [] : searchAll(q, activeTags);
    return (["node", "runbook"] as Kind[]).map(kind => [kind, hits.filter(hit => hit.type === kind)] as const)
      .filter(([, rows]) => rows.length);
  }, [q, searchAll, activeTags, !tags.length]);
  const few = isDesktop ? FEW.desktop : FEW.phone;
  const shown = { node: (groups.length > 1 ? few : STEP.node) + more.node, runbook: STEP.runbook + more.runbook };
  const items: Item[] = tags.length ? tags.map(({ tag }) => ({ kind: "tag", tag })) : groups.flatMap(([kind, rows]) => [
    ...rows.slice(0, shown[kind]).map(hit => ({ kind, hit })),
    ...(rows.length > shown[kind] ? [{ kind, hit: null }] : []),
  ]);
  const at = Math.min(cursor, items.length - 1);

  useEffect(() => {
    if (!byKey.current) return;
    byKey.current = false;
    document.getElementById(listId + at)?.scrollIntoView({ block: "nearest" });
  }, [at, listId]);

  const choose = (item: Item) => {
    if (item.kind === "tag") pickTag(item.tag);
    else if (!item.hit) {
      setMore(value => ({ ...value, [item.kind]: value[item.kind] + STEP[item.kind] }));
      input.current?.focus({ preventScroll: true });
    } else if (item.kind === "node") onPickNode(item.hit.id);
    else onPickRunbook(item.hit.id);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // Enter and the arrows first belong to an unfinished Hangul syllable.
    if (e.nativeEvent.isComposing) return;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step && items.length) {
      byKey.current = true;
      setCursor(Math.max(0, Math.min(items.length - 1, at + step)));
    } else if (e.key === "Enter" && items[at]) {
      // A held key must not pick a tag and then open its first node.
      if (!e.repeat) choose(items[at]);
    } else if (e.key === "Backspace" && !q && activeTags.length) {
      // Nor empty the text and then go on to the tags.
      if (!e.repeat) onRemoveTag(activeTags[activeTags.length - 1]);
    } else if (e.key === "Escape" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onChange = (text: string, place: number) => {
    // A space after a whole tag picks it as well.
    const word = text.length > q.length && /\s/.test(text[place - 1] ?? "") && text.slice(0, place - 1).match(ASKED)?.[1];
    const [first, second] = word ? rankTags(free, word) : [];
    if (first && (first.rank === 0 || (first.rank === 1 && second?.rank !== 1))) pickTag(first.tag, text, place - 1);
    else write(text, place);
  };

  const row = (item: Item, index: number) => {
    const { kind } = item, tag = item.kind === "tag" ? item.tag : undefined, hit = item.kind === "tag" ? null : item.hit;
    const parent = hit?.type === "node" && NODES[NODES[hit.id]?.parentId]?.name;
    return <button key={tag ?? hit?.id ?? "more"} id={listId + index} type="button" role="option" tabIndex={-1}
      aria-selected={index === at} data-testid={hit || tag ? undefined : "search-more-" + kind}
      className={"search-row" + (hit || tag ? "" : " search-row--more") + (index === at ? " search-row--cur" : "")}
      onMouseMove={e => {
        // Browsers also report a move when rows shift under a resting pointer.
        const place = e.screenX + "," + e.screenY, rested = !pointer.current || pointer.current === place;
        pointer.current = place;
        if (!rested) setCursor(index);
      }} onClick={() => choose(item)}>
      {tag ? <>
        <span className="search-row-icon"><span className="tag-dot" style={{ "--tg-h": tagHue(tag) } as React.CSSProperties} /></span>
        <span className="search-row-label">{tag}</span>
        <span className="search-row-sub">{t("search.nodes", { count: counts.get(tag) ?? 0 })}</span>
      </> : !hit ? t(kind === "node" ? "search.moreNodes" : "search.moreRunbooks") : <>
        <span className="search-row-icon">{kind === "node" ? <NodeIcon node={NODES[hit.id]} /> : icon.book}</span>
        <span className="search-row-label">{hit.label}</span>
        <span className="search-row-sub">{hit.type === "node"
          ? [parent, hit.kind, hit.id !== hit.label && hit.id].filter(Boolean).join(" · ")
          : t("runbook.category." + hit.category) + (hasStatus(hit.category) ? " · " + t("runbook.state." + hit.status) : "")}</span>
        {hit.type === "node" && !!hit.tags.length && <span className="search-row-tags">
          {/* The tag that matched comes first and explains the result. */}
          {[...new Set([hit.matchedTag, ...hit.tags])].filter(tag => tag !== undefined).slice(0, 3).map(tag =>
            <span key={tag} className="tag-dot" style={{ "--tg-h": tagHue(tag) } as React.CSSProperties} title={tag} />)}
        </span>}
        {hit.type === "node" && hit.status && <span className={"search-row-dot search-row-dot--" + hit.status} />}
      </>}
    </button>;
  };

  let index = 0;
  return <>
    <div className="search-input-wrap">
      <span className="search-icon" aria-hidden="true">{icon.search}</span>
      <div className="search-field" ref={field}>
        {activeTags.map(tag => <TagChip key={tag} value={tag} onRemove={() => {
          onRemoveTag(tag);
          input.current?.focus({ preventScroll: true });
        }} />)}
        <input ref={input} className="search-input" role="combobox" autoComplete="off"
          aria-label={t("topology.search")} aria-autocomplete="list" aria-expanded={!!items.length}
          aria-controls={items.length ? listId : undefined}
          aria-activedescendant={items.length ? listId + at : undefined}
          placeholder={t("search.placeholder")} value={q} onKeyDown={onKeyDown}
          onSelect={e => setCaret(e.currentTarget.selectionStart ?? q.length)}
          onChange={e => onChange(e.target.value, e.target.selectionStart ?? e.target.value.length)} />
      </div>
      {!!free.length && !tags.length && <button type="button" className="search-tag-add" data-testid="search-tag-add"
        onClick={() => write((q.trimEnd() + " #").trimStart())}># {t("search.tags")}</button>}
      {action}
    </div>
    <div className="search-panel">
    {!items.length && (!!q.trim() || !!activeTags.length) && <div className="search-empty" role="status">
      {q.trim() ? t("search.empty", { q: q.trim() }) : t("search.noTagged")}</div>}
    {!!items.length && <div className="search-results" id={listId} role="listbox" aria-label={t("search.title")}>
      {!!tags.length && <div role="group" aria-labelledby={listId + "tag"} data-testid="search-tag">
        <div className="search-group" id={listId + "tag"}>{t("search.tags")}</div>
        {items.map(row)}
      </div>}
      {groups.map(([kind, rows]) => {
        const visible = Math.min(rows.length, shown[kind]);
        return <div key={kind} role="group" aria-labelledby={listId + kind} data-testid={"search-" + kind}>
          <div className="search-group" id={listId + kind}>
            {t(kind === "node" ? "search.nodes" : "search.runbooks", { count: rows.length })}
            {visible < rows.length && <span>{t("search.showing", { count: visible })}</span>}
          </div>
          {items.slice(index, index += visible + (visible < rows.length ? 1 : 0))
            .map((item, i, part) => row(item, index - part.length + i))}
        </div>;
      })}
    </div>}
    {!!items.length && <div className="search-keys" aria-hidden="true">
      <span><kbd>↑↓</kbd> {t("search.hintNav")}</span><span><kbd>↵</kbd> {t(tags.length ? "search.hintPick" : "search.hintOpen")}</span>{!!free.length && !tags.length && <span><kbd>#</kbd> {t("search.tags")}</span>}<span><kbd>Esc</kbd> {t("action.close")}</span>
    </div>}
    </div>
  </>;
}
