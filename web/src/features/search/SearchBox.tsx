import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { hasStatus } from "@/features/lab/RunbookControls";
import { useSorack, type SearchHit } from "@/lib/data-source/SorackData";
import { tagHue } from "@/lib/tag-color";
import { useIsDesktop } from "@/lib/use-is-desktop";
import "./SearchBox.css";

// Each kind has its own limit, so many matching nodes never hide a runbook.
// With runbooks to show, a few nodes come first and both stay on screen.
const STEP = { node: 20, runbook: 10 };
const FEW = { desktop: 6, phone: 4 };
type Kind = keyof typeof STEP;

const icon = {
  search: <svg width="20" height="20" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><circle cx="10" cy="10" r="6" /><path d="M15 15l4 4" /></svg>,
  book: <svg width="20" height="20" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 4h10a2 2 0 0 1 2 2v12H7a2 2 0 0 1-2-2V4z" /><path d="M5 16a2 2 0 0 1 2-2h10" /></svg>,
};

interface Props {
  activeTags: string[];
  onPickNode: (id: string) => void;
  onPickRunbook: (id: string) => void;
  onClose: () => void;
  // Shown between the field and the results.
  children?: ReactNode;
  // Shown at the end of the field.
  action?: ReactNode;
}

// The one search for the map and the phone overlay. It starts empty each time
// it opens and only lists results. The tree follows its own filters.
export function SearchBox({ activeTags, onPickNode, onPickRunbook, onClose, children, action }: Props) {
  const { t } = useTranslation();
  const { NODES, searchAll } = useSorack();
  const isDesktop = useIsDesktop();
  const [q, setQ] = useState("");
  const [more, setMore] = useState({ node: 0, runbook: 0 });
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const byKey = useRef(false);
  const pointer = useRef("");
  const listId = useId();

  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);

  const groups = useMemo(() => {
    const hits = searchAll(q);
    // Runbooks have no node tags, so the tag filter leaves them alone.
    const nodes = hits.filter(hit => hit.type === "node" && activeTags.every(tag => hit.tags.includes(tag)));
    return ([["node", nodes], ["runbook", hits.filter(hit => hit.type === "runbook")]] as [Kind, SearchHit[]][])
      .filter(([, rows]) => rows.length);
  }, [q, searchAll, activeTags]);
  const few = isDesktop ? FEW.desktop : FEW.phone;
  const shown = { node: (groups.length > 1 ? few : STEP.node) + more.node, runbook: STEP.runbook + more.runbook };
  const items = groups.flatMap(([kind, rows]) => [
    ...rows.slice(0, shown[kind]).map(hit => ({ kind, hit })),
    ...(rows.length > shown[kind] ? [{ kind, hit: null }] : []),
  ]);
  const at = Math.min(cursor, items.length - 1);

  useEffect(() => {
    if (!byKey.current) return;
    byKey.current = false;
    document.getElementById(listId + at)?.scrollIntoView({ block: "nearest" });
  }, [at, listId]);

  const choose = (item: (typeof items)[number]) => {
    if (!item.hit) {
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
    } else if (e.key === "Enter" && items[at]) choose(items[at]);
    else if (e.key === "Escape" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const row = (item: (typeof items)[number], index: number) => {
    const { hit, kind } = item;
    const parent = hit?.type === "node" && NODES[NODES[hit.id]?.parentId]?.name;
    return <button key={hit?.id ?? "more"} id={listId + index} type="button" role="option" tabIndex={-1}
      aria-selected={index === at} data-testid={hit ? undefined : "search-more-" + kind}
      className={"search-row" + (hit ? "" : " search-row--more") + (index === at ? " search-row--cur" : "")}
      onMouseMove={e => {
        // Browsers also report a move when rows shift under a resting pointer.
        const place = e.screenX + "," + e.screenY, rested = !pointer.current || pointer.current === place;
        pointer.current = place;
        if (!rested) setCursor(index);
      }} onClick={() => choose(item)}>
      {!hit ? t(kind === "node" ? "search.moreNodes" : "search.moreRunbooks") : <>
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
      <input ref={input} className="search-input" role="combobox" autoComplete="off"
        aria-label={t("topology.search")} aria-autocomplete="list" aria-expanded={!!items.length}
        aria-controls={items.length ? listId : undefined}
        aria-activedescendant={items.length ? listId + at : undefined}
        placeholder={t("search.placeholder")} value={q} onKeyDown={onKeyDown}
        onChange={e => { setQ(e.target.value); setCursor(0); setMore({ node: 0, runbook: 0 }); }} />
      {action}
    </div>
    <div className="search-panel">
    {children}
    {!!q.trim() && !items.length && <div className="search-empty" role="status">{t("search.empty", { q })}</div>}
    {!!items.length && <div className="search-results" id={listId} role="listbox" aria-label={t("search.title")}>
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
      <span><kbd>↑↓</kbd> {t("search.hintNav")}</span><span><kbd>↵</kbd> {t("search.hintOpen")}</span><span><kbd>Esc</kbd> {t("action.close")}</span>
    </div>}
    </div>
  </>;
}
