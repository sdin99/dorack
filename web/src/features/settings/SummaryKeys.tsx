import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Dropdown } from "@/components/Dropdown";
import { fetchInventory, type ApiNode } from "@/lib/data-source/api";
import {
  issueKey, listSummaryKeys, previewIssued, previewKey, revokeKey,
  type Preview, type Summary, type SummaryKey,
} from "@/lib/data-source/summary-keys";
import "./SummaryKeys.css";

const day = 86_400_000;
const primary = "settings-btn settings-btn--primary";
function useLabels() {
  const { t, i18n } = useTranslation();
  const label = (key: string, count?: number) => t("restricted." + key, { count });
  const time = (value: string) => new Date(value).toLocaleString(i18n.language, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23", timeZoneName: "short",
  });
  return { label, time };
}

function state(row: SummaryKey) {
  if (row.revokedAt) return "revoked";
  if (row.suspendedAt) return "suspended";
  return Date.parse(row.expiresAt) <= Date.now() ? "expired" : "active";
}

function Response({ summary }: { summary: Summary }) {
  const { label } = useLabels();
  return <section className="sk-response">
    <h3>{label("response")}</h3>
    <pre data-testid="summary-output">{JSON.stringify(summary, null, 2)}</pre>
    <p>{label("current")}</p>
  </section>;
}

function Facts({ name, count, expires }: { name: string; count: number; expires: string }) {
  const { label, time } = useLabels();
  return <dl className="sk-facts">
    <dt>{label("name")}</dt><dd>{name}</dd>
    <dt>{label("targets")}</dt><dd>{label("count", count)}</dd>
    <dt>{label("expires")}</dt><dd>{time(expires)}</dd>
  </dl>;
}

function Wizard({ nodes, close }: { nodes: ApiNode[]; close: () => void }) {
  const { label, time } = useLabels();
  const [name, setName] = useState("");
  const [period, setPeriod] = useState("7");
  const [custom, setCustom] = useState("");
  const [start] = useState(Date.now);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [review, setReview] = useState<Preview>();
  const [confirmed, setConfirmed] = useState(false);
  const [issued, setIssued] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const search = filter.toLowerCase().trim();
  const matches = nodes.filter(n => [n.id, n.name, n.type].some(s => s.toLowerCase().includes(search)));
  const expires = period === "custom" ? Date.parse(custom) : start + Number(period) * day;
  const valid = expires > Date.now() && expires <= Date.now() + 90 * day;
  const missing = nodes.filter(n => selected.has(n.uid)).length !== selected.size;
  const step = issued ? "issued" : review ? "review" : "new";
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest(".settings-content")?.scrollTo(0, 0);
  }, [step]);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (!review) {
        setReview(await previewKey(name.trim(), [...selected], new Date(expires).toISOString()));
      } else if (confirmed) {
        const result = await issueKey(review.previewId);
        setIssued(result.key);
      }
    } catch (e) {
      const changed = e instanceof Error && e.message === "changed";
      setError(changed ? "changed" : review ? "uncertain" : "failed");
      setConfirmed(false);
      setReview(undefined);
    } finally { setBusy(false); }
  }

  return <>
    <div className="sk-top">
      <h2 ref={heading} tabIndex={-1}>{label(step)}</h2>
      {!issued && <span>{label("step")} {review ? 2 : 1} / 2</span>}
    </div>
    {error && <p role="alert" className="settings-err">{label(error)}</p>}
    {issued ? <div className="sk-block">
      <h3>{name.trim()}</h3>
      <p>{label("once")}</p>
      <code className="sk-secret" data-testid="summary-secret">{issued}</code>
      <p>{label("offline")}</p>
      <div className="sk-actions">
        <button className="settings-btn" onClick={async () => {
          try { await navigator.clipboard.writeText(issued); setCopied(true); setError(""); }
          catch { setError("manual"); }
        }}>{label(copied ? "copied" : "copy")}</button>
        <button className={primary} data-testid="summary-done" onClick={close}>{label("done")}</button>
      </div>
    </div> : <>
      {!review ? <div className="sk-grid">
        <section className="sk-block">
          <h3>{label("basic")}</h3>
          <label className="sk-field">{label("name")}
            <input className="settings-input" data-testid="summary-name" maxLength={128} value={name}
              placeholder={label("example")} disabled={busy} onChange={e => setName(e.target.value)} />
          </label>
          <div className="sk-field">{label("period")}
            <Dropdown testId="summary-duration" ariaLabel={label("period")} value={period}
              disabled={busy} onChange={setPeriod} options={[
                ...[1, 7, 30, 90].map(n => ({ value: String(n), label: label("days", n) })),
                { value: "custom", label: label("custom") },
              ]} />
            {period === "custom" && <input className="settings-input" type="datetime-local"
              aria-label={label("expires")} data-testid="summary-expiry" value={custom}
              disabled={busy} onChange={e => setCustom(e.target.value)} />}
            <p>{valid ? label("expires") + " · " + time(new Date(expires).toISOString()) : label("expiryHint")}</p>
          </div>
          <div className="sk-note"><strong>{label("scope")}</strong><p>{label("limited")}</p></div>
        </section>
        <section className="sk-pick">
          <div className="sk-top"><h3>{label("targets")}</h3>
            <strong aria-live="polite">{label("selected", selected.size)}</strong></div>
          <input className="settings-input" type="search" placeholder={label("search")}
            aria-label={label("search")} value={filter} onChange={e => setFilter(e.target.value)} />
          <div className="sk-choices">
            {matches.map(n => <label key={n.uid} className="sk-option">
              <input type="checkbox" checked={selected.has(n.uid)}
                disabled={busy || (selected.size >= 10000 && !selected.has(n.uid))} onChange={e => {
                const next = new Set(selected);
                if (e.target.checked) next.add(n.uid);
                else next.delete(n.uid);
                setSelected(next);
              }} />
              <span>{n.name}<small>{n.id}</small></span><small>{n.type}</small>
            </label>)}
            {!matches.length && <p>{label(nodes.length ? "noMatch" : "noNodes")}</p>}
          </div>
          {missing ? <button className="settings-btn" onClick={() => setSelected(new Set())}>{label("reset")}</button>
            : <p>{label(selected.size >= 10000 ? "limit" : "snapshot")}</p>}
        </section>
      </div> : <>
        <div className="sk-grid">
          <section className="sk-block sk-review">
            <h3>{label("basic")}</h3>
            <Facts name={name.trim()} count={selected.size} expires={new Date(expires).toISOString()} />
            <details><summary>{label("viewTargets")}</summary>
              {nodes.filter(n => selected.has(n.uid)).map(n => <p key={n.uid}>{n.name} · {n.id}</p>)}
            </details>
            <div className="sk-note"><strong>{label("scope")}</strong><p>{label("limited")}</p></div>
            <p>{label("offline")}</p>
          </section>
          <div>
            <Response summary={review.summary} />
            <div className="sk-warning">
              <strong>{label(selected.size === 1 ? "single" : "size")}</strong>
              <p>{label("repeat")}</p>
              {review.overlap && <p>{label("overlap")}</p>}
            </div>
          </div>
        </div>
        <label className="sk-consent"><input type="checkbox" data-testid="summary-consent"
          checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />
          {label("agree")}</label>
        {(missing || !valid) && <p className="settings-err">{label("changed")}</p>}
      </>}
      <div className="sk-actions">
        <button className="settings-btn" disabled={busy} onClick={() => {
          if (!review) close();
          else { setReview(undefined); setConfirmed(false); }
        }}>{label(review ? "back" : "cancel")}</button>
        <button className={primary} data-testid={review ? "summary-issue" : "summary-review"}
          disabled={busy || !name.trim() || !valid || missing || !selected.size || (!!review && !confirmed)}
          onClick={submit}>{label(review ? "new" : "review")}</button>
      </div>
    </>}
  </>;
}

function Detail({ row, nodes, back }: { row: SummaryKey; nodes: ApiNode[]; back: () => void }) {
  const { label, time } = useLabels();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [summary, setSummary] = useState<Summary>();
  const active = state(row) === "active";
  const byUid = new Map(nodes.map(n => [n.uid, n]));
  async function act(revoke: boolean) {
    setBusy(true);
    setError(false);
    try {
      if (revoke) {
        await revokeKey(row.id);
        dialog.current?.close();
        back();
      } else setSummary(await previewIssued(row.id));
    } catch { setError(true); setSummary(undefined); dialog.current?.close(); }
    finally { setBusy(false); }
  }
  return <>
    <div className="sk-top"><h2 tabIndex={-1}>{row.name}</h2>
      {!row.revokedAt && <button className="settings-btn sk-danger" data-testid="summary-revoke"
        disabled={busy} onClick={() => dialog.current?.showModal()}>{label("revoke")}</button>}
    </div>
    {error && <p role="alert" className="settings-err">{label("failed")}</p>}
    <div className="sk-grid">
      <section className="sk-block">
        <h3>{label("scope")}</h3>
        <strong>{label(state(row))}</strong>
        <Facts name={row.name} count={row.nodeUids.length} expires={row.expiresAt} />
        <details><summary>{label("viewTargets")}</summary>
          {row.nodeUids.map(uid => {
            const n = byUid.get(uid);
            return <p key={uid}>{n ? n.name + " · " + n.id : label("removed")}</p>;
          })}
        </details>
        <p>{label("suspendHint")}</p>
        {active && <button className="settings-btn" data-testid="summary-existing-preview"
          disabled={busy} onClick={() => act(false)}>{label("preview")}</button>}
      </section>
      <section className="sk-log">
        <h3>{label("events")}</h3>
        {([["issued", row.issuedAt], ["suspended", row.suspendedAt], ["revoked", row.revokedAt]] as const)
          .map(([kind, at]) => at && <div className="sk-event" key={kind}>
            <span>{label(kind)}</span><time dateTime={at}>{time(at)}</time></div>)}
        <p>{label("offline")}</p>
        {active && summary && <Response summary={summary} />}
      </section>
    </div>
    <div className="sk-actions"><button className="settings-btn" onClick={back} disabled={busy}>{label("list")}</button></div>
    <dialog className="sk-dialog" ref={dialog} aria-labelledby="sk-revoke-title"
      onKeyDown={e => e.stopPropagation()} onCancel={e => { if (busy) e.preventDefault(); }}>
      <h2 id="sk-revoke-title">{label("sure")}</h2>
      <Facts name={row.name} count={row.nodeUids.length} expires={row.expiresAt} />
      <p>{label("irreversible")}</p>
      <div className="sk-actions">
        <button className="settings-btn" disabled={busy} onClick={() => dialog.current?.close()}>{label("cancel")}</button>
        <button className="settings-btn sk-red" data-testid="summary-confirm-revoke"
          disabled={busy} onClick={() => act(true)}>{label("revoke")}</button>
      </div>
    </dialog>
  </>;
}

export function SummaryKeys({ children }: { children: ReactNode }) {
  const { label, time } = useLabels();
  const [page, setPage] = useState("list");
  const panel = useRef<HTMLDivElement>(null);
  const keys = useQuery({ queryKey: ["summary-keys"], queryFn: listSummaryKeys,
    enabled: page !== "legacy", refetchInterval: 15000, retry: false, gcTime: 0 });
  const inventory = useQuery({ queryKey: ["inventory"], queryFn: fetchInventory, enabled: page !== "legacy" });
  const nodes = inventory.data?.nodes ?? [];
  const detail = keys.data?.find(row => row.id === page);
  function back() {
    setPage("list");
    void keys.refetch();
  }
  useEffect(() => {
    panel.current?.closest(".settings-content")?.scrollTo(0, 0);
    if (page !== "new") panel.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }, [page]);

  return <div ref={panel} className="sk">
    {page === "new" ? <Wizard nodes={nodes} close={back} /> :
      detail ? <Detail row={detail} nodes={nodes} back={back} /> : <>
        <div className="sk-top">
          <h2 tabIndex={-1}>{label("title")}</h2>
          {page !== "legacy" && <button className={primary} data-testid="summary-new"
            disabled={!inventory.data || !keys.data} onClick={() => setPage("new")}>
            <span aria-hidden="true">＋ </span>{label("new")}</button>}
        </div>
        <div className="sk-tabs">
          <button aria-pressed={page !== "legacy"} onClick={() => setPage("list")}>
            {label("tab")} {keys.data?.length}</button>
          <button aria-pressed={page === "legacy"} data-testid="legacy-tab"
            onClick={() => setPage("legacy")}>{label("legacy")}</button>
        </div>
        {page === "legacy" ? <><div className="sk-warning">{label("caution")}</div>{children}</> : <>
          <div className="sk-info"><strong>{label("intro")}</strong><p>{label("caution")}</p></div>
          {keys.isError || inventory.isError ? <p role="alert" className="settings-err">{label("failed")}
            <button className="settings-btn" onClick={() => { void keys.refetch(); void inventory.refetch(); }}>{label("retry")}</button>
          </p> : !keys.data ? <p>{label("loading")}</p> : !keys.data.length ?
            <div className="sk-empty"><h3>{label("empty")}</h3><p>{label("offline")}</p></div> :
            <div className="sk-table">
              <div className="sk-row sk-head">
                <span>{label("name")}</span><span>{label("targets")}</span>
                <span>{label("expires")}</span><span>{label("status")}</span>
              </div>
              {keys.data.map(k => <button className="sk-row" key={k.id} data-testid="summary-row" onClick={() => setPage(k.id)}>
                <strong>{k.name}</strong><span>{label("count", k.nodeUids.length)}</span>
                <span>{time(k.expiresAt)}</span><span>{label(state(k))}</span>
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="1.5" fill="none" /></svg>
              </button>)}
              <p>{label("replace")}</p>
            </div>}
        </>}
      </>}
  </div>;
}
