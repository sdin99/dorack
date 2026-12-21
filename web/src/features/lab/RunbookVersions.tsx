import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { runbookVersion, WriteError, type ApiRunbook } from "@/lib/data-source/api";
import { Glyph, Modal } from "./RunbookControls";
import "@/styles/runbook-versions.css";

type Snapshot = Omit<ApiRunbook, "createdAt" | "updatedAt">;
type History = {
  uid: string; revision: string; head: number; snapshot: Snapshot;
  versions: { version: number; confirmed: string; matches: boolean }[];
};
type Section = { index: number; title: string; text: string };
type Copy = { title: string; sections: Section[] };
type Saved = { revision: string; copy: Copy };
type Detail = {
  uid: string; head: number; version: number; snapshot: Snapshot;
  bindings: { id: string; name: string }[]; blocks: string[]; hash: string; ready: boolean;
  sections: Section[]; removed: boolean; unsupported: boolean; saved: Saved | null;
};
type Preview = { result: { title: string; sections: { title: string; text: string }[] } | null };
type Question = "freeze" | "clear" | "discard";
const errors = ["changed", "sync", "bindings", "empty", "unsafe", "invalid", "missing", "session_required"];

export function RunbookVersions({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const v = (key: string, values = {}) => t("runbook.versions." + key, values);
  const [history, setHistory] = useState<History>();
  const [detail, setDetail] = useState<Detail>();
  const [copy, setCopy] = useState<Copy>();
  const [preview, setPreview] = useState<Preview>();
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [question, setQuestion] = useState<Question>();
  const [discard, setDiscard] = useState<() => void>();
  const dirty = !!copy && JSON.stringify(copy) !== JSON.stringify(detail?.saved?.copy ??
    { title: detail?.snapshot.title, sections: [] });
  const blocker = useBlocker(dirty || busy);
  const scroll = useRef<HTMLDivElement>(null);
  const step = preview ? "test" : copy ? "choose" : "open";
  useEffect(() => {
    scroll.current?.scrollTo(0, 0);
  }, [step, detail?.version]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (busy || question) blocker.reset();
    else {
      setDiscard(() => blocker.proceed);
      setQuestion("discard");
    }
  }, [blocker, busy]);

  function leave(fn: () => void) {
    if (busy) return;
    if (!dirty) return fn();
    setDiscard(() => fn);
    setQuestion("discard");
  }
  function reset() {
    setError(""); setNotice(""); setCopy(undefined); setPreview(undefined); setQuery(""); setSearched("");
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await fn(); }
    catch (e) {
      setError(e instanceof WriteError && errors.includes(e.message) ? e.message : "failed");
    } finally { setBusy(false); }
  }
  async function select(list: History, number: number, signal?: AbortSignal) {
    const row = number ? await runbookVersion<Detail>(id, "/" + number) : undefined;
    if (signal?.aborted) return;
    if (row && (row.uid !== list.uid || row.head !== list.head)) throw new WriteError(409, "changed");
    reset(); setHistory(list); setDetail(row);
  }
  async function load(signal?: AbortSignal, confirmed?: number) {
    const list = await runbookVersion<History>(id);
    if (!signal?.aborted) await select(list, confirmed ?? (list.versions[0]?.matches ? list.head : 0), signal);
  }
  useEffect(() => {
    const controller = new AbortController();
    void run(() => load(controller.signal));
    return () => controller.abort();
  }, [id]);

  const doc = detail?.snapshot ?? history?.snapshot;
  const confirmed = history?.versions.find(item => item.version === detail?.version)?.confirmed;
  const current = detail && detail.version === history?.head;
  const blocked = !detail ? "" : !current ? "archive" : !detail.ready ? "bindings" :
    detail.unsupported ? "html" : !detail.sections.length ? "noText" : "";
  const revision = detail?.saved?.revision ?? null;
  const base = { uid: history?.uid, revision };
  async function confirm() {
    if (!history) return;
    if (question === "freeze") {
      const { uid, revision, head } = history;
      const { version } = await runbookVersion<{ version: number }>(id, "", { uid, revision, head });
      await load(undefined, version);
    } else if (question === "clear" && detail) {
      await runbookVersion(id, "/" + detail.version + "/clear", base);
      setDetail({ ...detail, saved: null }); reset(); setNotice("cleared");
    }
  }
  function ask(query: string) {
    if (!detail || !copy) return;
    void run(async () => {
      const response = await runbookVersion<Preview>(id, "/" + detail.version + "/preview", { ...base, copy, query });
      setPreview(response); setSearched(query); setQuery(query);
    });
  }
  function save() {
    if (!detail || !copy || !preview?.result) return;
    void run(async () => {
      const saved = await runbookVersion<Saved>(id, "/" + detail.version + "/prepare", { ...base, copy });
      setDetail({ ...detail, saved }); reset(); setNotice("saved");
    });
  }
  function change(next: Copy) {
    setError(""); setCopy(next);
  }
  const invalid = !copy?.title.trim() || !copy.sections.length || copy.title.length > 240 ||
    copy.sections.some(s => !s.title.trim() || !s.text.trim() || s.title.length > 240 || s.text.length > 12000);
  const label = (n: number) => v("version", { n });
  const close = () => leave(onClose);
  const cancel = () => {
    if (blocker.state === "blocked") blocker.reset();
    setQuestion(undefined);
  };
  const dialog = <Modal title={v(step)} onCancel={close}>
    <div className="rv-main" ref={scroll} data-testid="version-dialog" aria-busy={busy}>
      {!doc || !history ? <p>{busy && t("runbook.ui.loading")}</p>
      : !copy || !detail ? <div className="rv-grid rv-history">
        <section>
          <h3>{v("history")}</h3>
          <Dropdown value={String(detail?.version ?? 0)} disabled={busy} ariaLabel={v("history")} testId="version-select"
            onChange={n => void run(() => select(history, Number(n)))}
            options={[{ value: "0", label: v("draft") }, ...history.versions.map(item => ({
              value: String(item.version), label: label(item.version) + (item.version === history.head ? " · " + v("latest") : ""),
              description: new Date(item.confirmed).toLocaleString(i18n.language),
            }))]} />
          {confirmed && <time dateTime={confirmed}>{new Date(confirmed).toLocaleString(i18n.language)}</time>}
          <p>{v("storage")}</p>
          {detail && <>
            <details><summary>{v("hashes")}</summary>
              <strong>{v("body")}</strong><code>{detail.hash}</code>
              {detail.blocks.map((hash, i) => <div key={i}><strong>{v("block", { n: i + 1 })}</strong><code>{hash}</code></div>)}
            </details>
            {detail.saved && <div className="rv-saved"><span>{v("prepared")}</span>
              <button className="rw-btn rw-danger" disabled={busy} onClick={() => setQuestion("clear")} data-testid="version-clear">
                {v("clear")}</button></div>}
          </>}
          {blocked && <p className="rv-note">{v(blocked)}</p>}
          {!detail && !!history.head && <p className="rv-note">{v("replace")}</p>}
        </section>
        <section className="rv-panel" key={detail?.version ?? 0}>
          <small>{detail ? label(detail.version) : v("draft")} · {t("runbook.category." + doc.category)}</small>
          <h3>{doc.title}</h3>
          {doc.summary && <p>{doc.summary}</p>}
          {!!doc.nodeRefs.length && <p>{t("runbook.ui.nodes")}　{doc.nodeRefs.join(", ")}</p>}
          <pre data-testid="version-source">{doc.markdown || t("runbook.ui.noText")}</pre>
        </section>
      </div>
      : !preview ? <>
        <p className="rv-note">{v("review")}</p>
        <div className="rv-grid">
          <section>
            <div className="rv-line"><h3>{v("original")}</h3><small>{v("count", { n: copy.sections.length, total: detail.sections.length })}</small></div>
            <div className="rv-panel">
              <small>{label(detail.version)} · {t("runbook.category." + doc.category)}</small>
              <h3>{doc.title}</h3>
              {!!detail.bindings.length && <p>{t("runbook.ui.nodes")}　{detail.bindings.map(n => n.name).join(", ")}</p>}
              {detail.sections.map(section => {
                const { index, text } = section;
                const title = section.title || v("body");
                const selected = copy.sections.some(item => item.index === index);
                return <label key={index} className="rv-check">
                  <input type="checkbox" checked={selected} disabled={busy || (!selected && copy.sections.length >= 50)}
                    onChange={() => change({ ...copy, sections: selected ? copy.sections.filter(item => item.index !== index) :
                      [...copy.sections, { index, title, text }].sort((a, b) => a.index - b.index) })} />
                  <span><strong>{title}</strong><span className="rv-text">{text}</span></span>
                </label>;
              })}
              {detail.removed && <small>{v("removed")}</small>}
            </div>
          </section>
          <section>
            <div className="rv-line"><h3>{v("copy")}</h3><small>{v("preserve")}</small></div>
            <div className="rv-panel" data-testid="version-copy">
              <label>{v("title")}<input value={copy.title} maxLength={240} disabled={busy}
                onChange={e => change({ ...copy, title: e.target.value })} /></label>
              {!copy.sections.length && <p>{v("none")}</p>}
              {copy.sections.map(s => {
                const edit = (patch: Partial<Section>) => change({ ...copy,
                  sections: copy.sections.map(item => item.index === s.index ? { ...item, ...patch } : item) });
                return <div className="rv-edit" key={s.index}>
                  <label>{v("heading")}<input value={s.title} maxLength={240} disabled={busy}
                    onChange={e => edit({ title: e.target.value })} /></label>
                  <label>{v("text")}<textarea rows={4} value={s.text} maxLength={12000} disabled={busy}
                    onChange={e => edit({ text: e.target.value })} /></label>
                </div>;
              })}
              {!!copy.sections.length && invalid && <p className="rw-error">{v("invalid")}</p>}
            </div>
          </section>
        </div>
      </> : <div className="rv-grid rv-test">
        <section>
          <h3>{v("condition")}</h3>
          <div className="rv-panel">
            <small>{label(detail.version)} · {v("original")}</small>
            <h3>{doc.title}</h3>
            <p>{v("count", { n: copy.sections.length, total: detail.sections.length })}</p>
            <form onSubmit={event => { event.preventDefault(); if (!busy) ask(query); }}>
              <label htmlFor="rv-query">{v("query")}</label>
              <div className="rv-line">
                <input id="rv-query" type="search" value={query} maxLength={120} disabled={busy}
                  onChange={e => setQuery(e.target.value)} />
                <button type="submit" className="rw-btn" disabled={busy} data-testid="version-search">
                  <Glyph name="search" />{v("search")}</button>
              </div>
            </form>
            {searched && <p>{v("searched", { query: searched })}</p>}
            <p>{v("only")}</p>
            <p className="rv-note">{v("replace")}</p>
          </div>
        </section>
        <section>
          <h3>{v("visible")}</h3>
          <div className="rv-panel" aria-live="polite" data-testid="version-result">
            <div className="rv-line"><small>search_runbooks</small>
              <small>{v("hits", { n: preview.result ? 1 : 0 })}</small></div>
            {preview.result ? <>
              <h3>{preview.result.title}</h3>
              <small>read_runbook</small>
              {preview.result.sections.map((part, i) => <div className="rv-excerpt" key={i}>
                <strong>{part.title}</strong><span className="rv-text">{part.text}</span>
              </div>)}
            </> : <>
              <p>{v("noMatch")}</p>
              <button className="rw-btn" onClick={() => ask("")} disabled={busy} data-testid="version-all">{v("all")}</button>
            </>}
          </div>
        </section>
      </div>}
    </div>
    {error && <div className="rv-feedback rw-error" role="alert">{v(error)}
      <button className="rw-btn" onClick={() => leave(() => void run(() => load()))}>{v("reload")}</button>
    </div>}
    {notice && <div className="rv-feedback" role="status">{v(notice)}</div>}
    <footer>
      <small>{v("private")}</small>
      {copy && <button className="rw-btn" disabled={busy} onClick={() => {
        if (preview) { setPreview(undefined); setError(""); } else leave(reset);
      }}><Glyph name="back" />{v(preview ? "edit" : "history")}</button>}
      {!copy && !detail && history && <button className="rw-btn rw-primary" disabled={busy || !doc?.markdown.trim()}
        data-testid="version-freeze" onClick={() => setQuestion("freeze")}>{v("freeze")}</button>}
      {!copy && detail && !blocked && <button className="rw-btn rw-primary" data-testid="version-choose" disabled={busy}
        onClick={() => { reset(); setCopy(detail.saved?.copy ?? { title: detail.snapshot.title, sections: [] }); }}>
        {v(detail.saved ? "resume" : "choose")}</button>}
      {copy && !preview && <button className="rw-btn rw-primary" data-testid="version-preview" disabled={busy || invalid}
        onClick={() => ask("")}>{v("test")}<Glyph name="next" /></button>}
      {preview && <button className="rw-btn rw-primary" data-testid="version-save"
        disabled={busy || !preview.result || !dirty || !!error} onClick={save}>{v("save")}</button>}
    </footer>
  </Modal>;
  return <>{dialog}
    {question && <Modal title={v(question)} onCancel={cancel}>
      <p>{v(question + "Hint")}</p>
      <footer>
        <button className="rw-btn" onClick={cancel}>{t("runbook.ui.cancel")}</button>
        <button className={"rw-btn " + (question === "freeze" ? "rw-primary" : "rw-danger")}
          data-testid="version-confirm" onClick={() => {
            setQuestion(undefined);
            if (question === "discard") discard?.();
            else void run(confirm);
          }}>{v(question)}</button>
      </footer>
    </Modal>}
  </>;
}
