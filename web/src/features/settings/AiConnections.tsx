import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import { Gap } from "@/components/Gap";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchInventory } from "@/lib/data-source/api";
import { GuideLink } from "@/components/GuideLink";
import { LicenseLinks } from "@/components/LicenseLinks";
import { pauseSummary } from "@/lib/data-source/summary-keys";
import { GuardSettings } from "./SettingsGuard";
import { McpPreview } from "./McpPreview";
import { useMcp } from "./McpScope";
import { AiScope, type ScopeReview } from "./AiScope";
import { AiMonitoring } from "./AiMonitoring";
import { AiNodes } from "./AiNodes";
import { AiRunbooks } from "./AiRunbooks";
import "./AiConnections.css";

type Link = { books: boolean; booksOn: boolean; monitoringOn: boolean; nodesOn: boolean; proposals: number; nodeProposals: number; id: string; app: string; uids: string[]; last: string | null; expires: string;
  pending: boolean; deadline: string; paused: boolean; suspended: boolean; revoked: boolean;
  /** Whose it is. Only they decide what it may do, but every administrator can stop it. */
  mine: boolean; maker: string | null };
type State = { endpoint: string | null; missing: string[]; generation: number; locked: boolean; rows: Link[] };
type RequestInfo = { books: boolean; app: string; callback: string; deadline: string };
type Page = "choose" | "books" | "monitoring" | "nodes" | "manage" | "claude" | "codex" | "code" | "scope" | "demo" | "stop" | "unlock" | "revoke" | "pc";
const primary = "settings-btn settings-btn--primary";
const danger = "settings-btn mc-danger";
const withStatus: Page[] = ["choose", "claude", "codex", "code", "pc", "manage"];
const apps = { claude: "Claude", codex: "Codex CLI", code: "Claude Code" } as const;

async function api<T>(path = "", body?: object): Promise<T> {
  const res = await fetch("/api/ai" + path, {
    method: body ? "POST" : "GET", cache: "no-store", credentials: "same-origin", redirect: "error",
    headers: { "X-Dorack-UI": "ai", ...(body && { "Content-Type": "application/json" }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({})) as { error?: string };
    throw new Error(res.status === 409 ? "changed" : error === "reauth" || error === "limit" ? error : "error");
  }
  return res.json();
}

function Copy({ text, title }: { text: string; title: string }) {
  const { t } = useMcp();
  const [result, set] = useState("");
  return <div className="ai-copy">
    <button className="settings-btn" onClick={async () => {
      try { await navigator.clipboard.writeText(text); set("copied"); } catch { set("copyError"); }
    }}>{title}</button>
    {result && <small role="status">{t("ai." + result)}</small>}
  </div>;
}

// The one place that says whether a new connection can work right now.
// The settings behind each missing part, with documentation values only.
const settings: Record<string, string> = {
  receiver: "DORACK_SUMMARY_API_ENABLED=true",
  receiver_config: "DORACK_SUMMARY_HOST=mcp.example.com\nDORACK_SUMMARY_TRUSTED_PROXY_IP=192.0.2.10\nDORACK_AUTH_SECRET",
  cookie: "DORACK_COOKIE_SECURE=true",
  origin: "DORACK_MCP_UI_ORIGIN=https://dorack.example.com",
  origin_invalid: "DORACK_MCP_UI_ORIGIN=https://dorack.example.com",
};

function Status({ info, unlock }: { info: State; unlock?: () => void }) {
  const { t } = useMcp();
  const state = !info.endpoint ? "off" : info.locked ? "locked" : "ready";
  return <section className={(state === "ready" ? "sk-info" : "sk-warning") + " ai-status"}
    data-testid="ai-status" data-state={state}>
    <strong>{t(state === "off" ? "ai.notReady" : state === "locked" ? "ai.locked" : "ai.ready")}</strong>
    {state === "off" && <><p>{t("ai.needs")}</p>
      <ul>{info.missing.map((code, i) => <li key={code}><details open={!i}>
        <summary>{t("ai.need." + code, { defaultValue: code })}</summary>
        <p>{t("ai.needHelp." + code, { defaultValue: "" })}</p>
        {settings[code] && <code>{settings[code]}</code>}
      </details></li>)}</ul></>}
    {state === "ready" && <p>{t("ai.order")}</p>}
    {info.locked && <p>{t("ai.lock")}</p>}
    {state === "locked" && unlock && <button className="settings-btn" onClick={unlock}>{t("ai.unlock")}</button>}
  </section>;
}

function Setup({ app, url: endpoint, ready }: { app: keyof typeof apps; url: string | null; ready: boolean }) {
  const { t } = useMcp();
  const [books,setBooks] = useState(false);
  const url = endpoint && endpoint + (books ? "/runbooks" : "");
  const name = books ? "dorack-books" : "dorack";
  const prompt = t(app === "code" ? "ai.codePrompt" : "ai.codexPrompt");
  const guide = <div className="sk-start">
    {app !== "claude" && <section className="sk-block">
      <h3>{t("ai.help")}</h3><div className="ai-text">{prompt}</div>
      {ready && <Copy text={prompt} title={t("ai.copyPrompt")} />}<p>{t("ai.omit")}</p>
    </section>}
    <section className="sk-block">
      <h3>{t("ai.address")}</h3>
      {url ? <code>{url}</code> : <p>{t("ai.disabled")}</p>}
      {url && ready && <Copy text={url} title={t("ai.copy")} />}
      {app !== "claude" && <>
        <h3>{t("ai.direct")}</h3>
        <code>{app === "codex" ? "codex mcp add " + name + " --url " : "claude mcp add --transport http " + name + " "}
          {url ?? "<MCP_URL>"}</code>
        <p>{t("ai.run")}</p><code>{app === "codex" ? "codex mcp login " + name : "/mcp"}</code>
      </>}
    </section>
    {app === "claude" && <div className="mc-stack"><p>{t("ai.steps")}</p>
      <p className="sk-info">{t("ai.internal")}</p></div>}
  </div>;
  return <>
    <div className="sk-top"><h2>{apps[app]}</h2><span className="mc-tag">Remote MCP</span></div>
    <div className="ab-modes" role="group" aria-label={t("books.kind")}>
      <button aria-pressed={!books} onClick={() => setBooks(false)}>{t("books.summary")}</button>
      <button data-testid="ai-book-url" aria-pressed={books} onClick={() => setBooks(true)}>{t("books.both")}</button>
    </div>
    {books && <p className="sk-info">{t("books.request")}<Gap />{t("books.clientApproval")}</p>}
    {/* Nothing here can be used yet, so it stays readable but not copyable. */}
    {ready ? guide : <details className="ai-guide" data-testid="ai-guide">
      <summary>{t("ai.guide")}</summary>{guide}</details>}
    {ready && <p>{t("ai.waiting")}<Gap />{t("ai.manageHint")}</p>}
  </>;
}

function LinkRow({ row, action, busy, permissions }: {
  row: Link; permissions: (of: "books" | "monitoring" | "nodes") => void; action: (kind: "pause" | "revoke") => void; busy: boolean;
}) {
  const { t, label, time } = useMcp();
  const state = row.revoked ? label("revoked") : row.suspended ? t("ai.suspended")
    : Date.parse(row.expires) <= Date.now() || (row.pending && Date.parse(row.deadline) <= Date.now())
    ? label("expired") : row.paused ? label("paused") : row.pending ? t("ai.pending") : label("active");
  return <div className="ai-row">
    <div><strong>{row.app === "Claude" ? row.app : t("ai.local")} · {row.id.slice(0, 8)}</strong>
      <p>{t("restricted.count", { count: row.uids.length })} · {t("ai.until")} {time(Date.parse(row.expires))}</p>
      <small>{!row.mine && (row.maker ?? t("users.gone")) + " · "}{state} · {row.last ? label("last") + " " + time(Date.parse(row.last)) : label("noReads")}</small>
    </div>
    <div className="ai-buttons">
      {row.mine && row.books && <button className="settings-btn" disabled={busy} onClick={() => permissions("monitoring")} data-testid="ai-link-monitoring">
        {t("aiMonitoring.title")} · {t(row.monitoringOn ? "aiMonitoring.on" : "aiMonitoring.off")}</button>}
      {row.mine && row.books && <button className="settings-btn" disabled={busy} onClick={() => permissions("books")} data-testid="ai-link-books">
        {t("books.title")} · {t(row.booksOn ? "books.on" : "books.off")}
        {!!row.proposals && " · " + t("books.pending") + " " + row.proposals}</button>}
      {row.mine && row.books && <button className="settings-btn" disabled={busy} onClick={() => permissions("nodes")} data-testid="ai-link-nodes">
        {t("aiNodes.title")} · {t(row.nodesOn ? "books.on" : "books.off")}
        {!!row.nodeProposals && " · " + t("books.pending") + " " + row.nodeProposals}</button>}
      {!row.paused && !row.revoked && !row.suspended &&
        <button className="settings-btn" disabled={busy} onClick={() => action("pause")}>{label("pause")}</button>}
      {!row.revoked && <button className={danger} disabled={busy} onClick={() => action("revoke")}>{label("revoke")}</button>}
    </div>
  </div>;
}

export function AiConnections({ backSlot }: { backSlot: HTMLElement | null }) {
  const { t, label, time } = useMcp();
  const guard = useContext(GuardSettings);
  const client = useQueryClient();
  const [ticket] = useState(() => new URLSearchParams(location.hash.slice(1)).get("request") ?? "");
  // From a notification about what a connection did.
  const [nodesOf] = useState<string>((useLocation().state as { nodesOf?: string } | null)?.nodesOf ?? "");
  const [page, setPage] = useState<Page>(ticket ? "scope" : nodesOf ? "nodes" : "choose");
  const [review, setReview] = useState<ScopeReview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [selected, setSelected] = useState(nodesOf);
  const root = useRef<HTMLElement>(null);
  const state = useQuery({ queryKey: ["ai-connections"], queryFn: () => api<State>(), retry: false,
    refetchInterval: page === "demo" ? false : 15000, enabled: page !== "demo" });
  const inventory = useQuery({ queryKey: ["inventory"], queryFn: fetchInventory, enabled: page === "scope" });
  const [request, setRequest] = useState<RequestInfo>();
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!ticket) return;
    let live = true;
    void api<RequestInfo>("/request", { ticket }).then(data => { if (live) setRequest(data); })
      .catch(() => { if (live) setExpired(true); });
    return () => { live = false; };
  }, [ticket]);
  useEffect(() => {
    if (!request) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, Date.parse(request.deadline) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [request]);
  useLayoutEffect(() => {
    root.current?.closest(".settings-content")?.scrollTo(0, 0);
    root.current?.querySelector("h2")?.focus({ preventScroll: true });
  }, [page, review]);

  function open(p: Page) {
    setPassword(""); setError(""); setReview(undefined); setPage(p);
  }
  async function run(task: () => Promise<void>, failure?: string) {
    if (busy) return;
    setBusy(true); setError("");
    try { await task(); }
    catch (e) {
      const changed = e instanceof Error && e.message === "changed";
      if (changed) setReview(undefined);
      setError(failure || (changed ? "changed" : "error"));
    } finally { setBusy(false); }
  }
  async function refresh() {
    await client.invalidateQueries({ queryKey: ["summary-keys"] });
    const result = await state.refetch();
    if (result.isError) throw new Error();
    open("manage");
  }
  function finish(kind: "approve" | "deny", data: object) {
    void run(async () => {
      const result = await api<{ url: string }>("/" + kind, { ...data, ticket });
      if (!request || result.url.split("?")[0] !== new URL(request.callback).href) throw new Error();
      root.current?.querySelectorAll("[data-leave]").forEach(el => el.removeAttribute("data-leave"));
      root.current?.removeAttribute("data-leave");
      location.replace(result.url);
    });
  }
  if (page === "demo") return <><button className="settings-btn" onClick={() => guard(() => open("pc"))}>
    ← {t("ai.back")}</button><McpPreview /></>;
  const info = state.data;
  if (!info || state.isError) return <section className="sk">{state.isPending ? "…" :
    <button className="settings-btn" onClick={() => void state.refetch()}>{t("ai.again")}</button>}</section>;
  const url = info.endpoint;
  const ready = !!url && !info.locked;
  const status = <Status info={info} unlock={ticket ? undefined : () => open("unlock")} />;
  const app = page === "claude" || page === "codex" || page === "code" ? page : null;
  const ofLink = (page === "books" || page === "monitoring" || page === "nodes") && selected;
  const toManage = ofLink || ["unlock", "stop", "revoke"].includes(page);
  const back = () => guard(() => open(toManage ? "manage" : "choose"));
  return <section ref={root} className="sk mc ai-settings" data-testid="ai-connect"
    data-leave={busy ? "busy" : undefined}>
    {page !== "choose" && !ticket && backSlot && createPortal(
      <button disabled={busy} onClick={back}>← {t(toManage ? "ai.manage" : "mcp.title")}</button>, backSlot)}
    {page !== "choose" && !ticket && <div className="ai-buttons ai-navigation">
      <button className="settings-btn" disabled={busy} onClick={back}>← {t("ai.back")}</button>
      {app && <button className="settings-btn" onClick={() => open("manage")}>{t("ai.manage")}</button>}
    </div>}
    {error && <p role="alert" className="settings-err">{t("ai." + error)}</p>}
    {page !== "choose" && (withStatus.includes(page) || (!ready && (ticket || ofLink))) && status}
    {page === "choose" && <>
      <div className="sk-top ai-title"><h2 tabIndex={-1}>{t("mcp.title")}</h2>
        <GuideLink page="ai/" />
        <button className="settings-btn" onClick={() => open("manage")}>{t("ai.manage")} · {info.rows.length}</button></div>
      {status}
      <div className="ai-apps" role="group" aria-label={t("ai.choose")}>
        {(["claude","codex","code"] as const).map(k => <button key={k} className={"ai-row ai-" + k}
          data-testid={"ai-" + k} onClick={() => open(k)}>
          <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
            <path fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"
              d={k === "claude" ? "M8 9h20v15H14l-6 5zM13 14h10m-10 5h6" : k === "codex" ?
                "M7 9h22v18H7zM12 15l3 3-3 3m6 0h5" : "M13 13l-6 5 6 5m10-10 6 5-6 5M20 9l-4 18"} />
          </svg>
          <span><strong>{apps[k]}</strong><small>{t("ai." + (k === "codex" ? "terminal" : k))}</small></span>
          <span className="ai-setup"><span>{t("ai.setup")}</span><b aria-hidden="true">›</b></span>
        </button>)}
      </div>
      <div className="ai-buttons ai-choices"><button className={primary} data-testid="ai-scope" onClick={() => open("scope")}>
        {t("ai.scope")}</button>
        {(["monitoring", "books", "nodes"] as const).map(of => <button key={of} className="settings-btn" data-testid={"ai-" + of} onClick={() => {
          const links = info.rows.filter(item => item.books && !item.revoked);
          if (links.length > 1) return open("manage");
          setSelected(links[0]?.id ?? ""); open(of);
        }}>{t(of === "books" ? "books.title" : of === "nodes" ? "aiNodes.title" : "aiMonitoring.title")}</button>)}
        <button className="settings-btn" data-testid="ai-pc" onClick={() => open("pc")}>{t("ai.pc")}</button>
      </div>
      <div className="ai-emergency"><button className={danger} onClick={() => open("stop")}>{label("stop")}</button></div>
    </>}
    {page === "books" && <AiRunbooks id={selected || undefined} api={api}
      link={info.rows.find(item=>item.id===selected)} update={() => void state.refetch()} />}
    {page === "monitoring" && <AiMonitoring id={selected || undefined} api={api}
      link={info.rows.find(item=>item.id===selected)} update={() => void state.refetch()} />}
    {page === "nodes" && <AiNodes id={selected || undefined} api={api}
      link={info.rows.find(item=>item.id===selected)} update={() => void state.refetch()} />}
    {app && <Setup key={app} app={app} url={url} ready={ready} />}
    {page === "pc" && <>
      <div className="sk-top"><h2>{t("ai.pc")}</h2><span className="mc-tag">{t("ai.session")}</span></div>
      <div className="sk-start">
        <section className="sk-block">
          <p>{t("ai.bridge")}</p>
          <a className="settings-btn" download="dorack-pc.mjs" href="/dorack-pc.mjs">{t("ai.download")}</a>
          <small>{t("legal.adapter")}</small>
          <code>node<br />&lt;path-to-dorack-pc.mjs&gt;<br />{url ?? "<MCP_URL>"}</code>
          <p>{t("ai.args")}</p>
          {url && ready && <Copy text={url} title={t("ai.copy")} />}
        </section>
        <section className="mc-stack">
          <p>{t("ai.pcHelp")}</p><p className="sk-warning">{t("ai.pcLimit")}</p>
          <p>{t("ai.sample")}</p>
          <button data-testid="ai-demo" className="settings-btn" onClick={() => open("demo")}>{t("ai.demo")}</button>
        </section>
      </div>
    </>}
    {page === "scope" && <>
      <div className="sk-top"><h2 tabIndex={-1}>{t(review ? "ai.preview" : "ai.targets")}</h2>
        {!ticket && <span className="mc-tag">{t("ai.scope")}</span>}</div>
      {!ticket && <p className="sk-info">{t("ai.previewOnly")}</p>}
      {ticket && (expired || info.locked || !url ? <p role="alert">{t("ai.expired")}</p> : request ?
        <div className="sk-info"><strong>{request.app === "Claude" ? "Claude" : t("ai.local")} · {time(Date.parse(request.deadline))}</strong>
          <code>{request.callback}</code><p>{t("ai.request")}</p>{request.books && <p>{t("books.request")}</p>}<LicenseLinks /></div> : "…")}
      {inventory.isError && <button className="settings-btn" onClick={() => void inventory.refetch()}>{t("ai.again")}</button>}
      {(!ticket || (request && !expired && !info.locked && url)) && inventory.data && !inventory.isError &&
        <AiScope nodes={inventory.data.nodes} busy={busy} review={review} edit={() => setReview(undefined)}
          authorize={ticket ? data => finish("approve", {...data,books:request?.books}) : undefined}
          submit={(uids, expires) => void run(async () => {
            const result = await api<ScopeReview>("/preview", { ticket, uids, expires });
            setReview({ ...result, expires });
          })} />}
      {ticket && <button className="settings-btn" disabled={busy}
        onClick={() => expired || !request ? location.replace("/settings/mcp") : finish("deny", {})}>{t("ai.deny")}</button>}
    </>}
    {page === "manage" && <>
      <div className="sk-top"><h2>{t("ai.manage")}</h2>
        <button className={danger} onClick={() => open("stop")}>{label("stop")}</button></div>
      <div className="ai-buttons">
        <button className="settings-btn" onClick={() => void state.refetch()}>{t("ai.again")}</button>
      </div>
      {!info.rows.length && <p>{t("ai.noRecords")}</p>}
      {info.rows.some(row => !row.books) && <p>{t("books.reconnect")}</p>}
      {info.rows.map(row => <LinkRow key={row.id} row={row} permissions={of => { setSelected(row.id); open(of); }} busy={busy} action={kind => {
        if (kind === "revoke") { setSelected(row.id); open(kind); }
        else void run(async () => { await api("/pause", { id: row.id }); await refresh(); }, "unconfirmed");
      }} />)}
      {info.rows.some(row => row.paused) && <p>{t("ai.paused")}</p>}
      <p>{label("readHint")}</p>
      <section className="sk-block"><h3>{t("ai.first")}</h3><p>{t("ai.askHelp")}</p>
        <div className="ai-text">{t("ai.ask")}</div><Copy title={t("ai.copyAsk")} text={t("ai.ask")} />
        {info.rows.some(row => row.monitoringOn) && <><p>{t("aiMonitoring.askHelp")}</p>
          <div className="ai-text" data-testid="ai-ask-monitoring">{t("aiMonitoring.question")}</div><Copy title={t("ai.copyAsk")} text={t("aiMonitoring.question")} /></>}</section>
    </>}
    {["stop","revoke","unlock"].includes(page) && <>
      <h2>{page === "stop" ? label("stop") : t("ai." + page)}</h2>
      {page === "stop" && <p className="sk-warning">{t("ai.confirmStop")}</p>}
      {page === "revoke" && <code>{selected}</code>}
      {page === "unlock" && <><p>{t("ai.unlockHelp")}</p>
        <input type="password" autoComplete="current-password" className="settings-input" value={password}
          onChange={e => setPassword(e.target.value)} aria-label={t("ai.password")} placeholder={t("ai.password")} /></>}
      <button className={page === "unlock" ? primary : danger} disabled={busy || (page === "unlock" && !password)}
        onClick={() => void run(async () => {
          setPassword("");
          if (page === "stop") await pauseSummary();
          else await api("/" + page, page === "unlock" ? { generation: info.generation, password } : { id: selected });
          await refresh();
        }, page === "unlock" ? "error" : "unconfirmed")}>{t("ai.confirm")}</button>
    </>}
  </section>;
}
