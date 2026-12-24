import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dropdown } from "@/components/Dropdown";
import { Consent, Counts, Scope, useMcp } from "./McpScope";
import { McpRegistration } from "./McpRegistration";
import { day, keys, overlap, reviewTime, samples, status, type Example } from "./mcp-sample";
import "./McpPreview.css";

const filters = ["all", "active", "paused", "expired", "revoked"] as const;
type Filter = typeof filters[number];
type Action = "stop" | "pause" | "resume" | "revoke" | "keys" | "open" | "uncertain";
const primary = "settings-btn settings-btn--primary";

function Badge({ state }: { state: Filter }) {
  const { label } = useMcp();
  return <span className={"mc-state mc-" + state}>{label(state)}</span>;
}

function Activity({ row, now }: { row: Example; now: number }) {
  const { label, time } = useMcp();
  const last = row.lastRead;
  const entries = last ? [
    { when: last, result: "read", detail: "summary", total: 1 },
    { when: last - 60_000, result: "denied", detail: "rate", total: 3 },
    { when: last - 103_000, result: "read", detail: "summary", total: 1 },
    { when: last - day, result: "denied", detail: "permission", total: 1 },
  ].filter(event => event.when > now - 30 * day) : [];
  return <section className="mc-stack">
    <h3>{label("activity")}</h3>
    {!entries.length && <p>{label("noReads")}</p>}
    <div>{entries.map(event => <div className="mc-event" key={event.when}>
      <time>{time(event.when, event.result === "read")}</time>
      <strong className={event.result === "read" ? "mc-active" : "mc-paused"}>{label(event.result)}</strong>
      <span>{label(event.detail)}</span><span>× {event.total}</span>
    </div>)}</div>
    <p>{label("readHint")}</p>
  </section>;
}

function Confirm({ action, rows, row, now, keysPaused, close, apply }: {
  action: Action; rows: Example[]; row?: Example; now: number; keysPaused: boolean;
  close: () => void; apply: () => void;
}) {
  const { label, t } = useMcp();
  const ref = useRef<HTMLDialogElement>(null);
  const [until] = useState(() => Date.now() + reviewTime);
  const [checked, setChecked] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const reopening = action === "resume" || action === "keys" || action === "open";
  const expired = reopening && (until <= now || (row && row.expires <= now));
  const stopped = rows.filter(r => status(r, now) === "paused" && r.id !== row?.id).length;
  const remaining = { connections: stopped, restricted: keysPaused && action !== "keys" ? keys.length : 0 };
  const count = rows.filter(r => status(r, now) === "active").length;
  const submit = () => {
    if (reopening && (Date.now() >= until || (row && row.expires <= Date.now()))) return;
    if (action === "keys" && excluded.length) return;
    apply();
  };
  const cancel = <button className="settings-btn" onClick={close}>{t("restricted.cancel")}</button>;
  return <dialog className="sk-dialog mc-dialog" ref={ref} aria-labelledby="mc-dialog-title"
    onCancel={e => { e.preventDefault(); close(); }}>
    <small>{label("demo")} · {label("title")}</small>
    <h2 id="mc-dialog-title">{label(action + "Title", { name: row?.name })}</h2>
    {row && <Scope row={row} />}
    {action === "stop" && <dl className="sk-facts">
      <dt>{label("title")}</dt><dd>{count}</dd>
      <dt>{t("restricted.tab")}</dt><dd>{keysPaused ? 0 : keys.length}</dd>
    </dl>}
    {action === "keys" && <div>{keys.map(key => <label className="sk-option" key={key.name}>
      <input type="checkbox" checked={!excluded.includes(key.name)}
        onChange={e => setExcluded(e.target.checked ? excluded.filter(n => n !== key.name) : [...excluded, key.name])} />
      <span>{key.name}<small>{key.ids.join(" · ")}</small></span>
    </label>)}</div>}
    <p>{label(action + "Hint", remaining)}</p>
    {action === "resume" && row && <>
      <code className="mc-print">{row.fingerprint}</code>
      <Consent resume single={row.ids.length === 1} risk={overlap(row.ids, rows, now, row.id)}
        approve={submit} disabled={!!expired}>{cancel}</Consent>
    </>}
    {(action === "keys" || action === "open") && <label className="sk-consent">
      <input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />{label("confirm")}
    </label>}
    {expired && <p role="alert" className="settings-err">{label("timeout")}</p>}
    {action !== "resume" && <div className="sk-actions">
      {cancel}
      <button className={reopening || action === "uncertain" ? primary : "settings-btn sk-red"}
        data-testid="mcp-confirm" disabled={!!expired || (reopening && !checked) || !!excluded.length}
        onClick={submit}>{label(action)}</button>
    </div>}
  </dialog>;
}

export function McpPreview() {
  const { t, label, time } = useMcp();
  const [now, setNow] = useState(Date.now);
  const [rows, setRows] = useState(() => samples(now, label));
  const [locked, setLocked] = useState(false);
  const [keysPaused, setKeysPaused] = useState(false);
  const [scenario, setScenario] = useState("normal");
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState<number | "list" | "new">("list");
  const [action, setAction] = useState<Action>();
  const [notice, setNotice] = useState("");
  const [unknown, setUnknown] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const previous = useRef<number | "new" | undefined>(undefined);
  const selected = rows.find(row => row.id === page);
  const current = selected && status(selected, now);
  const subset = (which: Filter) => rows.filter(row => which === "all" || status(row, now) === which);
  const visible = subset(filter);
  const active = subset("active").length;
  const paused = subset("paused").length;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useLayoutEffect(() => {
    const root = panel.current!;
    const trigger = page === "list" && previous.current
      ? root.querySelector<HTMLElement>('[data-testid="mcp-' + previous.current + '"]') : null;
    if (trigger && !trigger.hasAttribute("disabled")) trigger.focus();
    else {
      root.closest(".settings-content")?.scrollTo(0, 0);
      root.querySelector("h2")?.focus({ preventScroll: true });
    }
    previous.current = page === "list" ? undefined : page;
  }, [page]);

  function apply() {
    setAction(undefined);
    if (action === "stop" && scenario === "failure") {
      setUnknown(true);
      setNotice("");
      setScenario("normal");
      setAction("uncertain");
      return;
    }
    if (action === "stop") {
      setLocked(true);
      setKeysPaused(true);
      setRows(rows.map(row => status(row, now) === "active" ? { ...row, paused: true } : row));
      setFilter("all");
    } else if (action === "keys") setKeysPaused(false);
    else if (action === "open") setLocked(false);
    else if (action === "uncertain") setUnknown(false);
    else if (selected) {
      setRows(rows.map(row => row !== selected ? row : action === "revoke"
        ? { ...row, revoked: true } : { ...row, paused: action === "pause" }));
      setFilter("all");
    }
    setNotice(action + "Done");
  }

  return <section className="sk mc" ref={panel} data-testid="mcp-preview">
    <div className="mc-demo">
      <div>{label("isolated")}</div>
      {page === "list" && <Dropdown testId="mcp-scenario" ariaLabel={label("scenario")} value={scenario}
        onChange={setScenario} options={["normal", "change", "failure"].map(value => ({ value, label: label(value) }))} />}
    </div>
    {page === "new" ? <McpRegistration now={now} rows={rows} cancel={() => setPage("list")}
      changed={scenario === "change"} register={row => {
        setRows([...rows, row]); setPage(row.id); setScenario("normal"); setFilter("all"); setNotice("registered");
      }} /> : <>
      <div className="sk-top">
        <h2 tabIndex={-1}>{selected?.name ?? label("title")}</h2>
        {selected ? <button className="settings-btn" onClick={() => { setNotice(""); setPage("list"); }}>
          ← {t("restricted.list")}</button> :
          <button className={primary} disabled={locked || unknown} data-testid="mcp-new"
            onClick={() => { setNotice(""); setPage("new"); }}>＋ {label("new")}</button>}
      </div>
      {notice && <p role="status" className="mc-notice">{label(notice)}</p>}
      {unknown && <div className="sk-warning sk-control" role="alert">
        <strong>{label("uncertainTitle")}</strong>
        <button className="settings-btn" onClick={() => setAction("uncertain")}>{label("uncertain")}</button>
      </div>}
      {selected && current ? <>
        <div className="sk-start">
          <div className="mc-stack">
            <Badge state={current} />
            <Scope row={selected} detail />
            <details><summary>{label("fingerprint")}</summary><code className="mc-print">{selected.fingerprint}</code></details>
            <div className="settings-subcard-actions">
              {current === "active" && <button className="settings-btn" data-testid="mcp-pause"
                onClick={() => setAction("pause")}>{label("pause")}</button>}
              {current === "paused" && <button className={primary} disabled={unknown} data-testid="mcp-resume"
                onClick={() => setAction("resume")}>{label("resumeOne")}</button>}
              {(current === "paused" || current === "active") && <button className="settings-btn mc-danger"
                data-testid="mcp-revoke" onClick={() => setAction("revoke")}>{label("revoke")}</button>}
            </div>
          </div>
          <Counts ids={selected.ids} />
        </div>
        <Activity row={selected} now={now} />
      </> : <>
        <div className="sk-tabs">
          {filters.map(f => <button aria-pressed={f === filter} key={f} onClick={() => setFilter(f)}>
            {label(f)} {subset(f).length}</button>)}
        </div>
        <aside className={"sk-control sk-info" + (locked || keysPaused ? " sk-stopped" : "")}>
          <div>
            <strong>{label(locked ? "locked" : "summaryOnly")}</strong>
            <p>{label("shared")}</p>
            {(locked || keysPaused || paused > 0) && <p data-testid="mcp-stopped">
              {label("remaining", { connections: paused, restricted: keysPaused ? keys.length : 0 })}</p>}
          </div>
          <div className="sk-control-actions">
            {(active > 0 || !keysPaused || !locked) && <button className="settings-btn mc-danger"
              data-testid="mcp-stop" onClick={() => setAction("stop")}>{label("stop")}</button>}
            {keysPaused && <button className="settings-btn" data-testid="mcp-keys" disabled={unknown}
              onClick={() => setAction("keys")}>{label("keysReview")}</button>}
            {locked && <button className="settings-btn" disabled={unknown}
              data-testid="mcp-open" onClick={() => setAction("open")}>{label("open")}</button>}
          </div>
        </aside>
        <div>
          <div className="mc-row mc-head" aria-hidden="true">
            <span>{label("device")}</span><span>{t("restricted.status")}</span><span>{t("restricted.targets")}</span>
            <span>{t("restricted.expires")}</span><span>{label("last")}</span>
          </div>
          {visible.map(row => <button className="mc-row" key={row.id} data-testid={"mcp-" + row.id}
            onClick={() => { setNotice(""); setPage(row.id); }}>
            <span className="mc-name">
              <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
                <path d="M9 11h16v11H9zM17 22v3m-4 0h8" fill="none" stroke="currentColor" strokeWidth="1.4" />
              </svg>
              <span><strong>{row.name}</strong><small>{row.device}</small></span>
            </span>
            <Badge state={status(row, now)} />
            <span>{t("restricted.count", { count: row.ids.length })}</span>
            <span><span className="mc-mobile">{t("restricted.expires")} </span>{time(row.expires, false, true)}</span>
            <small>{row.lastRead ? time(row.lastRead, false, true) : "—"}</small>
            <span aria-hidden="true">›</span>
          </button>)}
          {!visible.length && <p className="mc-empty">{label("empty")}</p>}
        </div>
        <p>{label("reset")}</p>
      </>}
    </>}
    {action && <Confirm key={action} action={action} row={selected} rows={rows} now={now} keysPaused={keysPaused}
      close={() => setAction(undefined)} apply={apply} />}
  </section>;
}
