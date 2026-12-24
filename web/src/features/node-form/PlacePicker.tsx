import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { useDorack } from "@/lib/data-source/DorackData";
import type { ApiNode } from "@/lib/data-source/api";
import { kindLabelForType } from "@/lib/icon-map";
import { siblingSort } from "@/lib/sort";

type Row = { node: ApiNode; depth: number; path: string };

// The same order as the sidebar tree.
function treeRows(nodes: Record<string, ApiNode>) {
  const below = new Map<string | null, ApiNode[]>();
  for (const node of Object.values(nodes)) {
    const parent = node.parentId && nodes[node.parentId] ? node.parentId : null;
    if (!below.has(parent)) below.set(parent, []);
    below.get(parent)!.push(node);
  }
  const rows: Row[] = [];
  const walk = (parent: string | null, depth: number, path: string) => {
    for (const node of (below.get(parent) ?? []).sort(siblingSort)) {
      rows.push({ node, depth, path });
      walk(node.id, depth + 1, path ? path + " › " + node.name : node.name);
    }
  };
  walk(null, 0, "");
  return rows;
}

export function PlacePicker({ current, onPick }: { current: string | null; onPick: (id: string | null) => void }) {
  const { t } = useTranslation();
  const { NODES } = useDorack();
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const all = useMemo(() => treeRows(NODES), [NODES]);
  // In braces: newer browsers return a promise here, which is no clean-up.
  useLayoutEffect(() => { list.current?.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest" }); }, []);
  const needle = query.trim().toLowerCase();
  const rows = needle ? all.filter(({ node }) => (node.name + "\n" + node.id).toLowerCase().includes(needle)) : all;

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("input, button")];
      event.preventDefault();
      stops[Math.max(0, Math.min(stops.length - 1, stops.indexOf(document.activeElement as HTMLElement) + step))].focus();
    } else if (event.key === "Enter" && needle && rows[0] && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      onPick(rows[0].node.id);
    }
  }
  return <div className="create-places" onKeyDown={keys}>
    <input autoFocus type="search" value={query} aria-label={t("createNode.findPlace")} placeholder={t("createNode.findPlace")}
      autoComplete="off" spellCheck={false} onChange={e => setQuery(e.target.value)} />
    <div className="create-places-list" ref={list}>
      {!needle && <button type="button" aria-pressed={current === null} onClick={() => onPick(null)}>
        <span className="create-place-name">{t("createNode.root")}</span></button>}
      {rows.map(({ node, depth, path }) => <button type="button" key={node.uid} data-place={node.id}
        aria-pressed={node.id === current} style={{ paddingLeft: 12 + (needle ? 0 : Math.min(depth, 8) * 18) }}
        onClick={() => onPick(node.id)}>
        <NodeIcon node={node} size={20} />
        <span className="create-place-name">{node.name}{needle && path && <small>{path}</small>}</span>
        <small>{kindLabelForType(node.type)}</small>
      </button>)}
      {!!needle && !rows.length && <p>{t("createNode.noPlace")}</p>}
    </div>
  </div>;
}
