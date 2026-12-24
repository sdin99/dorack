import { useEffect, useState } from "react";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { runbookVersion, WriteError, type ApiRunbook } from "@/lib/data-source/api";
import { Modal } from "./RunbookControls";
import "@/styles/runbook-versions.css";

type Snapshot = Omit<ApiRunbook, "createdAt" | "updatedAt" | "revision">;
type History = {
  uid: string; revision: string; head: number; snapshot: Snapshot;
  versions: { version: number; confirmed: string; matches: boolean }[];
};
type Detail = {
  uid: string; head: number; version: number; snapshot: Snapshot;
  bindings: { id: string; name: string }[]; blocks: string[]; hash: string; ready: boolean;
};
const errors = ["changed", "sync", "bindings", "empty", "unsafe", "invalid", "missing", "session_required"];

export function RunbookVersions({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const v = (key: string, values = {}) => t("runbook.versions." + key, values);
  const [history, setHistory] = useState<History>();
  const [detail, setDetail] = useState<Detail>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [question, setQuestion] = useState(false);
  const [writing, setWriting] = useState(false);
  const close = () => { if (!writing) onClose(); };
  async function run(fn: () => Promise<void>) {
    setBusy(true); setError("");
    try { await fn(); }
    catch (e) {
      setError(e instanceof WriteError && errors.includes(e.message) ? e.message : "failed");
    } finally { setBusy(false); }
  }
  async function select(list: History, number: number, signal?: AbortSignal) {
    const row = number ? await runbookVersion<Detail>(id, "/" + number) : undefined;
    if (signal?.aborted) return;
    if (row && (row.uid !== list.uid || row.head !== list.head)) throw new WriteError(409, "changed");
    setHistory(list); setDetail(row);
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
  async function confirm() {
    if (!history) return;
    const { uid, revision, head } = history;
    const { version } = await runbookVersion<{ version: number }>(id, "", { uid, revision, head });
    await load(undefined, version);
  }
  const label = (n: number) => v("version", { n });
  const dialog = <Modal title={v("open")} onCancel={close}>
    <div className="rv-main" data-testid="version-dialog" aria-busy={busy}>
      {!doc || !history ? <p>{busy && t("runbook.ui.loading")}</p>
      : <div className="rv-grid rv-history">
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
          {detail &&
            <details><summary>{v("hashes")}</summary>
              <strong>{v("body")}</strong><code>{detail.hash}</code>
              {detail.blocks.map((hash, i) => <div key={i}><strong>{v("block", { n: i + 1 })}</strong><code>{hash}</code></div>)}
            </details>
          }
        </section>
        <section className="rv-panel" key={detail?.version ?? 0}>
          <small>{detail ? label(detail.version) : v("draft")} · {t("runbook.category." + doc.category)}</small>
          <h3>{doc.title}</h3>
          {doc.summary && <p>{doc.summary}</p>}
          {!!doc.nodeRefs.length && <p>{t("runbook.ui.nodes")}　{doc.nodeRefs.join(", ")}</p>}
          <pre data-testid="version-source">{doc.markdown || t("runbook.ui.noText")}</pre>
        </section>
      </div>}
    </div>
    {error && <div className="rv-feedback rw-error" role="alert">{v(error)}
      <button className="rw-btn" onClick={() => void run(() => load())}>{v("reload")}</button>
    </div>}
    <footer>
      <small>{v("private")}</small>
      {!detail && history && <button className="rw-btn rw-primary" disabled={busy || !doc?.markdown.trim()}
        data-testid="version-freeze" onClick={() => setQuestion(true)}>{v("freeze")}</button>}
    </footer>
  </Modal>;
  return <>
    <DismissOnBack dismiss={question ? () => setQuestion(false) : close} unsaved={writing} />
    {dialog}
    {question && <Modal title={v("freeze")} onCancel={() => setQuestion(false)}>
      <p>{v("freezeHint")}</p>
      <footer>
        <button className="rw-btn" onClick={() => setQuestion(false)}>{t("runbook.ui.cancel")}</button>
        <button className="rw-btn rw-primary" data-testid="version-confirm" onClick={() => {
          setQuestion(false);
          setWriting(true);
          void run(confirm).finally(() => setWriting(false));
        }}>{v("freeze")}</button>
      </footer>
    </Modal>}
  </>;
}
