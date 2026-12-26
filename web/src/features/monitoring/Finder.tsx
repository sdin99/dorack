import { useEffect, useId, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { fetchChoices } from "@/lib/data-source/api";
import { CAUSES } from "../../../../api/src/usage/causes";
import { LABELS } from "../../../../api/src/usage/events";
import { KINDS, type About, type Conditions } from "../../../../api/src/usage/history";
import { meansOf } from "./event-text";
import type { LabNode } from "./live";
import { Sign, useMedia } from "./parts";
import type { Span } from "./range";

export type Term = [About, string];
const SERVERS = 5, TAGS = 5;
type Choice = { about: About; value: string; name: string; count: number; node?: LabNode };

/** One box for everything: it offers what there is, and how many events each choice would leave. */
export function Finder({ terms, text, nodes, span, conditions, onText, onTerms }: {
  terms: Term[]; text: string; nodes: LabNode[]; span: Span; conditions: Conditions; onText: (text: string) => void; onTerms: (terms: Term[]) => void;
}) {
  const { t } = useTranslation(), id = useId(), short = useMedia("(max-width: 760px)");
  const [open, setOpen] = useState(false), [hot, setHot] = useState(-1), box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const typed = text.trim(), [asked, setAsked] = useState(typed);
  useEffect(() => { const wait = window.setTimeout(() => setAsked(typed), 200); return () => window.clearTimeout(wait); }, [typed]);
  const { data } = useQuery({ queryKey: ["monitoring", "choices", span.from, span.to, conditions, asked], queryFn: () => fetchChoices(span.from, span.to, conditions, asked, asked && asked[0] !== "#" ? meansOf(t, [asked]) : []), placeholderData: keepPreviousData, enabled: open });

  const low = typed.toLowerCase(), onlyTags = low[0] === "#", word = low.replace(/^#/, ""), has = (name: string) => name.toLowerCase().includes(word);
  const free = (about: About, value: string) => !terms.some(([one, other]) => one === about && other === value);
  const count = (about: "server" | "tag" | "kind" | "cause" | "label", value: string) => data?.[about][value] ?? 0;
  const most = (a: Choice, b: Choice) => b.count - a.count || a.name.localeCompare(b.name);
  // Without a word only what occurs, with one also a server where nothing happened: its line can still be looked at.
  const named = (about: "kind" | "cause" | "label", values: readonly string[], key: string) => values.map((value): Choice => ({ about, value, name: t(key + value), count: count(about, value) }))
    .filter(one => free(about, one.value) && (typed ? has(one.name) : one.count > 0 || about === "label"));
  const servers = () => nodes.map((node): Choice => ({ about: "server", value: node.id, name: node.name, count: count("server", node.uid), node })).filter(one => free("server", one.value) && has(one.name)).sort(most).slice(0, SERVERS);
  const tags = () => [...new Set([...nodes.flatMap(node => node.tags ?? []), ...Object.keys(data?.tag ?? {})])].map((value): Choice => ({ about: "tag", value, name: "#" + value, count: count("tag", value) })).filter(one => free("tag", one.value) && has(one.value)).sort(most).slice(0, TAGS);
  const parts: [string, Choice[]][] = onlyTags ? [["tag", tags()]] : [
    ...(typed ? [["server", servers()], ["tag", tags().slice(0, 3)]] as [string, Choice[]][] : []),
    ["kind", named("kind", KINDS, "monitoring.what.")], ["cause", named("cause", CAUSES, "monitoring.cause.names.")], ["label", named("label", LABELS, "monitoring.label.")],
    ...(typed ? [["text", [{ about: "text", value: typed, name: `"${typed}"`, count: data?.typed ?? 0 }]]] as [string, Choice[]][] : []),
  ];
  const shown = parts.filter(([, rows]) => rows.length), rows = shown.flatMap(([, rows]) => rows);
  const nameOf = ([about, value]: Term) => about === "server" ? nodes.find(node => node.id === value)?.name ?? value : about === "tag" ? "#" + value : about === "text" ? `"${value}"`
    : t({ kind: "monitoring.what.", cause: "monitoring.cause.names.", label: "monitoring.label." }[about] + value);

  const close = () => { setOpen(false); setHot(-1); };
  const pick = ({ about, value }: Choice) => { onTerms([...terms, [about, value]]); close(); input.current?.focus(); };
  const drop = (i: number) => { onTerms(terms.filter((_, at) => at !== i)); input.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close(); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [hot]);
  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) setOpen(true);
      else if (rows.length) setHot((hot + (e.key === "ArrowDown" ? 1 : hot < 0 ? 0 : -1) + rows.length) % rows.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open && rows[hot]) pick(rows[hot]);
      else if (typed) pick({ about: onlyTags ? "tag" : "text", value: onlyTags ? tags().find(one => one.value.toLowerCase() === word)?.value ?? word : typed, name: "", count: 0 });
    } else if (e.key === "Backspace" && !text && terms.length) onTerms(terms.slice(0, -1));
    else if (e.key === "Escape" && open) { e.preventDefault(); close(); }
    else if (e.key === "Tab") close();
  }
  return <div className="hist-finder" ref={box} role="search">
    <div className="hist-box" onClick={e => { if (!(e.target as Element).closest("button")) { input.current?.focus(); setOpen(true); } }}>
      <Sign name="look" />
      {terms.map((term, i) => <span className="hist-chip" key={term.join("\n")}><span>{nameOf(term)}</span>
        <button type="button" aria-label={t("monitoring.history.drop", { name: nameOf(term) })} onClick={() => drop(i)}><Sign name="close" /></button></span>)}
      <input ref={input} value={text} placeholder={terms.length ? "" : t(short ? "monitoring.history.hintShort" : "monitoring.history.hint")} aria-label={t("monitoring.history.find")} data-testid="history-find"
        role="combobox" aria-expanded={open} aria-controls={id} aria-autocomplete="list" aria-activedescendant={open && hot >= 0 ? id + hot : undefined}
        autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search" maxLength={200}
        onFocus={() => setOpen(true)} onChange={e => { onText(e.target.value); setOpen(true); setHot(-1); }} onKeyDown={onKey} />
      {(terms.length > 0 || typed) && <button type="button" className="hist-wipe" aria-label={t("monitoring.history.wipe")} title={t("monitoring.history.wipe")} onClick={() => { onTerms([]); input.current?.focus(); }}><Sign name="close" /></button>}
    </div>
    {open && <div className="hist-pop hist-choices" ref={list} id={id} role="listbox" aria-label={t("monitoring.history.find")} onPointerDown={e => e.preventDefault()}>
      {shown.map(([about, some]) => <div role="group" key={about} aria-labelledby={id + about}><h4 id={id + about}>{t("monitoring.history.about." + about)}</h4>
        {some.map(one => {
          const at = rows.indexOf(one);
          return <div role="option" key={one.value} id={id + at} aria-selected={at === hot} onClick={() => pick(one)}>{one.node && <NodeIcon node={one.node} size={16} />}<span>{one.name}</span><b>{data ? one.count : ""}</b></div>;
        })}</div>)}
      <p>{t("monitoring.history.also")}</p>
    </div>}
  </div>;
}
