import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { Dropdown } from "@/components/Dropdown";
import { fetchInventory, type ApiNode } from "@/lib/data-source/api";
import {
  allowAccess, issueKey, listSummaryKeys, previewAccess, previewIssued, previewKey, revokeKey, type AccessReview,
  tlsNoticeKey, type Preview, type Summary, type SummaryKey,
} from "@/lib/data-source/summary-keys";
import "./SummaryKeys.css";
import { GuardSettings } from "./SettingsGuard";
import { SummaryActivity } from "./SummaryActivity";
import { SummaryControl } from "./SummaryControl";

const day = 86_400_000;
const primary = "settings-btn settings-btn--primary";
function useLabels() {
  const { t, i18n } = useTranslation();
  const label = (key: string, count?: number) => t("restricted." + key, { count });
  const time = (value: string, seconds = false) => new Date(value).toLocaleString(i18n.language, {
    second: seconds ? "2-digit" : undefined,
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

function Wizard({ nodes, close, enabled, paused }: { nodes: ApiNode[]; close: () => void; enabled: boolean; paused: boolean }) {
  const { label, time } = useLabels();
  const [name, setName] = useState("");
  const guard = useContext(GuardSettings);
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
    <div className="sk-top" data-leave={busy ? "busy" : issued ? "secret" :
      name || selected.size || period !== "7" || custom ? "draft" : undefined}>
      <h2 ref={heading} tabIndex={-1}>{label(step)}</h2>
      {!issued && <span>{label("step")} {review ? 2 : 1} / 2</span>}
    </div>
    {error && <p role="alert" className="settings-err">{label(error)}</p>}
    {issued ? <div className="sk-block">
      <h3>{name.trim()}</h3>
      <p>{label("once")}</p>
      <code className="sk-secret" data-testid="summary-secret">{issued}</code>
      <p>{label(paused ? "pauseHint" : enabled ? "optIn" : "offline")}</p>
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
            <p>{label(paused ? "pauseHint" : enabled ? "optIn" : "offline")}</p>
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
          if (!review) guard(close);
          else { setReview(undefined); setConfirmed(false); }
        }}>{label(review ? "back" : "cancel")}</button>
        <button className={primary} data-testid={review ? "summary-issue" : "summary-review"}
          disabled={busy || !name.trim() || !valid || missing || !selected.size || (!!review && !confirmed)}
          onClick={submit}>{label(review ? "new" : "review")}</button>
      </div>
    </>}
  </>;
}

function accessState(row: SummaryKey, enabled: boolean) {
  const status = state(row);
  if (status !== "active") return status;
  return row.externalAllowedAt ? enabled ? "permitted" : "paused" : "notAllowed";
}

function Targets({ row, nodes }: { row: SummaryKey; nodes: ApiNode[] }) {
  const { label } = useLabels();
  const byUid = new Map(nodes.map(n => [n.uid, n]));
  return <details><summary>{label("viewTargets")}</summary>
    {row.nodeUids.map(uid => {
      const n = byUid.get(uid);
      return <p key={uid}>{n ? n.name + " · " + n.id : label("removed")}</p>;
    })}
  </details>;
}

function AccessConfirmation({ review, nodes, cancel, submit, busy, valid }: {
  review: AccessReview; nodes: ApiNode[]; cancel: () => void; submit: () => void;
  busy: boolean; valid: boolean;
}) {
  const { label } = useLabels();
  const { row } = review;
  const [confirmed, setConfirmed] = useState(false);
  const [expired, setExpired] = useState(Date.now() >= review.until);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest(".settings-content")?.scrollTo(0, 0);
    const timer = window.setTimeout(() => setExpired(true), review.until - Date.now());
    return () => window.clearTimeout(timer);
  }, [review.until]);
  const disabled = !valid || expired;
  return <>
    <div className="sk-top">
      <h2 ref={heading} tabIndex={-1}>{label("allowTitle")}</h2><span>{label("https")}</span>
    </div>
    <div className="sk-grid">
      <section className="sk-block sk-allow">
        <Facts name={row.name} count={row.nodeUids.length} expires={row.expiresAt} />
        <Targets row={row} nodes={nodes} />
        <div className="sk-note">
          <h3>{label("scope")}</h3>
          <code>GET /api/v1/status-summary</code>
          <p>{label("quota", review.limit)}</p>
          <p>{label("limited")}</p>
          <p>{label("separate")}</p>
        </div>
      </section>
      <div>
        <Response summary={review.summary} />
        <div className="sk-warning">
          <strong>{label("holder")}</strong>
          <p>{label(row.nodeUids.length === 1 ? "single" : "size")} {label("repeat")}</p>
          {review.overlap && <p>{label("overlap")}</p>}
        </div>
      </div>
    </div>
    {disabled ? <p role="alert" className="settings-err">{label("changed")}</p> :
      <label className="sk-consent"><input type="checkbox" checked={confirmed} disabled={busy}
        data-testid="summary-allow-consent" onChange={e => setConfirmed(e.target.checked)} />
        {label("allowAgree")}</label>}
    <div className="sk-actions">
      <button className="settings-btn" disabled={busy} onClick={cancel}>{label("cancel")}</button>
      <button className={primary} disabled={disabled || busy || !confirmed}
        data-testid="summary-allow-confirm" onClick={submit}>{label("allowOnly")}</button>
    </div>
  </>;
}

function Detail({ row, nodes, back, enabled, paused, refresh }: {
  row: SummaryKey; nodes: ApiNode[]; back: () => void; enabled?: boolean; paused: boolean; refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const { label, time } = useLabels();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const open = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState<Summary>();
  const [review, setReview] = useState<AccessReview>();
  const active = state(row) === "active";
  const canAllow = row.mine && active && enabled === true && !row.externalAllowedAt;
  const status = enabled === undefined ? "unverified" : accessState(row, enabled);

  function leaveReview() {
    setReview(undefined);
    requestAnimationFrame(() => (open.current ?? heading.current)?.focus());
  }
  async function act(action: "revoke" | "preview" | "review" | "allow") {
    if (busy) return;
    setBusy(true);
    setError("");
    setSummary(undefined);
    try {
      if (action === "revoke") {
        await revokeKey(row.id);
        dialog.current?.close();
        back();
      } else if (action === "preview") setSummary(await previewIssued(row.id));
      else if (action === "review") setReview(await previewAccess(row.id));
      else if (review) {
        await allowAccess(review);
        await refresh();
        leaveReview();
      }
    } catch (e) {
      setError(e instanceof Error && e.message === "changed" ? "changed" : "failed");
      dialog.current?.close();
      if (review) leaveReview();
      void refresh();
    } finally { setBusy(false); }
  }
  if (review) return <AccessConfirmation review={review} nodes={nodes} valid={canAllow}
    cancel={leaveReview} busy={busy} submit={() => act("allow")} />;

  return <>
    <button className="sk-list-back sk-link" onClick={back} disabled={busy}>‹　{label("list")}</button>
    <div className="sk-top" data-leave={busy ? "busy" : undefined}><h2 tabIndex={-1} ref={heading}>{row.name}</h2>
      {!row.revokedAt && <button className="settings-btn sk-danger" data-testid="summary-revoke"
        disabled={busy} onClick={() => dialog.current?.showModal()}>{label("revoke")}</button>}
    </div>
    {error && <p role="alert" className="settings-err">{label(error)}</p>}
    <div className="sk-grid">
      <section className="sk-block">
        <h3>{label("scope")}</h3>
        <dl className="sk-facts">
          {!row.mine && <><dt>{t("users.maker")}</dt><dd>{row.maker ?? t("users.gone")}</dd></>}
          <dt>{label("external")}</dt>
          <dd data-testid="summary-access-state" className={status === "permitted" ? "sk-permitted" : ""}>
            {label(status)}</dd>
          <dt>{label("lastSuccess")}</dt>
          <dd>{row.lastUsedAt ? <time dateTime={row.lastUsedAt} title={time(row.lastUsedAt, true)}>
            {time(row.lastUsedAt)}
          </time> : label("never")}</dd>
          <dt>{label("targets")}</dt><dd>{label("count", row.nodeUids.length)}</dd>
          <dt>{label("expires")}</dt><dd>{time(row.expiresAt)}</dd>
        </dl>
        <Targets row={row} nodes={nodes} />
        <div className="sk-note">
          {status === "permitted" && <code>GET /api/v1/status-summary</code>}
          {enabled === undefined ? <div role="alert">
            <p className="settings-err">{label("failed")}</p>
            <button className="settings-btn" onClick={() => void refresh()}>{label("retry")}</button>
          </div> : <>
            {active && !enabled && <p>{label(paused ? "pauseHint" : "offline")}</p>}
            <p>{label(status === "permitted" ? "stop" : "suspendHint")}</p>
          </>}
        </div>
        {row.mine && active && <button className="settings-btn" data-testid="summary-existing-preview"
          disabled={busy} onClick={() => act("preview")}>{label("preview")}</button>}
        {active && summary && <Response summary={summary} />}
        {canAllow && <button className={primary} data-testid="summary-allow" ref={open}
          disabled={busy} onClick={() => act("review")}>{label("allowTitle")}</button>}
      </section>
      <SummaryActivity id={row.id} />
    </div>
    <dialog className="sk-dialog" ref={dialog} aria-labelledby="sk-revoke-title"
      onKeyDown={e => e.stopPropagation()} onCancel={e => { if (busy) e.preventDefault(); }}>
      <h2 id="sk-revoke-title">{label("sure")}</h2>
      <Facts name={row.name} count={row.nodeUids.length} expires={row.expiresAt} />
      <p>{label("irreversible")}</p>
      <div className="sk-actions">
        <button className="settings-btn" disabled={busy} onClick={() => dialog.current?.close()}>{label("cancel")}</button>
        <button className="settings-btn sk-red" data-testid="summary-confirm-revoke"
          disabled={busy} onClick={() => act("revoke")}>{label("revoke")}</button>
      </div>
    </dialog>
  </>;
}

function GettingStarted() {
  const { t } = useTranslation();
  const sample = [
    ["ok", 11], ["warn", 2], ["err", 1], ["unknown", 0], ["unmonitored", 1], ["maintenance", 1],
  ] as const;
  return <div className="sk-start">
    <section>
      <h3>{t("restricted.empty")}</h3>
      <ol>
        {["select", "check", "allow"].map(step => <li key={step}>
          <strong>{t("settings.window." + step)}</strong>
          <p>{t("settings.window." + step + "Hint")}</p>
        </li>)}
      </ol>
    </section>
    <aside className="settings-preview">
      <div className="sk-top"><h3>{t("settings.window.sample")}</h3><span>{t("restricted.count", { count: 16 })}</span></div>
      <div className="sk-scale" aria-hidden="true">
        {sample.flatMap(([name, count]) => Array.from({ length: count }, (_, i) =>
          <i key={name + i} className={"sk-tone-" + name} />))}
      </div>
      <dl>{sample.map(([name, count]) => <div key={name}>
        <dt><i className={"sk-tone-" + name} />{t("status." + name)}</dt><dd>{count}</dd>
      </div>)}</dl>
      <p>{t("restricted.limited")}</p>
    </aside>
  </div>;
}

export function SummaryKeys() {
  const { t } = useTranslation();
  const { label, time } = useLabels();
  const qc = useQueryClient();
  const location = useLocation();
  const [page, setPage] = useState("list");
  const panel = useRef<HTMLDivElement>(null);
  const keys = useQuery({ queryKey: ["summary-keys"], queryFn: listSummaryKeys,
    refetchInterval: 15000, retry: false, gcTime: 0 });
  useEffect(() => {
    if (location.state?.focusTls) {
      setPage("list");
      void qc.invalidateQueries({ queryKey: ["summary-keys"] });
      const frame = requestAnimationFrame(() => {
        panel.current?.closest(".settings-content")?.scrollTo(0, 0);
        panel.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [location.key, qc]);
  const inventory = useQuery({ queryKey: ["inventory"], queryFn: fetchInventory });
  const nodes = inventory.data?.nodes ?? [];
  const rows = keys.data?.rows ?? [];
  const paused = keys.data?.paused === true;
  const enabled = keys.data?.configured === true && !paused && !keys.isError;
  const resumable = rows.filter(k => k.externalAllowedAt && state(k) === "active").length;
  const detail = rows.find(row => row.id === page);
  function back() {
    setPage("list");
    void keys.refetch();
  }
  useEffect(() => {
    panel.current?.closest(".settings-content")?.scrollTo(0, 0);
    if (page !== "new") panel.current?.querySelector<HTMLElement>(page === "list" ? "h2" : ".sk-selected h2")?.focus({ preventScroll: true });
  }, [page]);

  return <div ref={panel} className="sk">
    {page === "new" ? <Wizard nodes={nodes} close={back} enabled={enabled} paused={paused} /> :
      <>
        <div className="sk-top sk-heading">
          <div><h2 tabIndex={-1}>{label("tab")}</h2><p>{label("intro")}</p></div>
          <button className={primary} data-testid="summary-new"
            disabled={!inventory.data || !keys.data || keys.isError || inventory.isError} onClick={() => setPage("new")}>
            <span aria-hidden="true">＋ </span>{label("new")}</button>
        </div>
        {keys.data && !keys.isError && (keys.data.configured || paused || keys.data.transportError ?
          <SummaryControl paused={paused} configured={keys.data.configured} transportError={keys.data.transportError}
            details={keys.data.details}
            canRecheck={keys.data.canRecheck} replacementError={keys.data.replacementError}
            refresh={async () => {
              await Promise.all([keys.refetch(), qc.invalidateQueries({ queryKey: tlsNoticeKey })]);
            }} /> :
          <div className="sk-info sk-off">
            <strong>{label("offTitle")}</strong>
            <p>{label("offline")}</p>
            {resumable > 0 && <p>{label("resume", resumable)}</p>}
          </div>)}
        {(keys.isError || inventory.isError) && <p role="alert" className="settings-err">{label(keys.isError ? "stateUnknown" : "failed")}
          <button className="settings-btn" onClick={() => { void keys.refetch(); void inventory.refetch(); }}>{label("retry")}</button>
        </p>}
        {!keys.data ? (!keys.isError && <p>{label("loading")}</p>) : !rows.length ?
          <GettingStarted /> :
          <div className="sk-browse" data-detail={!!detail}>
            <div className="sk-table">
              <div className="sk-row sk-head">
                <span>{label("name")}</span><span>{label("targets")}</span>
                <span>{label("expires")}</span><span>{label("external")}</span>
              </div>
              {rows.map(k => <button className="sk-row" key={k.id} data-testid="summary-row" aria-current={page === k.id || undefined} onClick={() => setPage(k.id)}>
                <strong title={k.name}>{k.name}{!k.mine && <small className="sk-maker">{k.maker ?? t("users.gone")}</small>}</strong><span>{label("count", k.nodeUids.length)}</span>
                <span>{time(k.expiresAt)}</span><span>{label(keys.isError ? "unverified" : accessState(k, enabled))}</span>
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="1.5" fill="none" /></svg>
              </button>)}
              <p>{label("replace")}</p>
            </div>
            {detail ? <section className="sk-selected" key={detail.id}>
              <Detail row={detail} nodes={nodes} back={back} paused={paused} enabled={keys.isError ? undefined : enabled}
                refresh={async () => { await keys.refetch(); }} />
            </section> : <aside className="sk-first settings-preview">
              <h3>{rows[0].name}</h3>
              <dl className="sk-facts">
                <dt>{label("external")}</dt><dd>{label(keys.isError ? "unverified" : accessState(rows[0], enabled))}</dd>
                <dt>{label("targets")}</dt><dd>{label("count", rows[0].nodeUids.length)}</dd>
                <dt>{label("lastSuccess")}</dt><dd>{rows[0].lastUsedAt ? time(rows[0].lastUsedAt) : label("never")}</dd>
                <dt>{label("expires")}</dt><dd>{time(rows[0].expiresAt)}</dd>
              </dl>
              <button className="settings-btn" onClick={() => setPage(rows[0].id)}>{label("events")}</button>
            </aside>}
          </div>}
      </>}
  </div>;
}
