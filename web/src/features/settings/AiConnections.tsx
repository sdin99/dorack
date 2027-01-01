import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { Gap } from "@/components/Gap";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchInventory } from "@/lib/data-source/api";
import { GuideLink } from "@/components/GuideLink";
import { LicenseLinks } from "@/components/LicenseLinks";
import { pauseSummary } from "@/lib/data-source/summary-keys";
import { fromNow } from "@/i18n/units";
import { GuardSettings } from "./SettingsGuard";
import { McpPreview } from "./McpPreview";
import { useMcp } from "./McpScope";
import { api, endsSoon, nameOfApp, nameOfLink, standingOf, wayOfLink, TOKEN_APPS, type Link, type Made, type State, type TokenApp } from "./ai-links";
import { AiAsk, AiManage, type Rights } from "./AiManage";
import { AiScope, type ScopeReview } from "./AiScope";
import { AiMonitoring } from "./AiMonitoring";
import { AiNodes } from "./AiNodes";
import { AiRunbooks } from "./AiRunbooks";
import { AppIcon, TokenForm, TokenMade } from "./AiTokens";
import { dateOf, daysBetween, sinceWhen } from "./when";
import "@/features/auth/two-factor.css";
import "./Notifications.css";
import "./Users.css";
import "./AiConnections.css";

type RequestInfo = { books: boolean; app: string; callback: string; deadline: string };
/** "claude", "codex" and "code" are the ways in by signing in. */
type Page = "list" | "pick" | "token" | "made" | Rights | "claude" | "codex" | "code" | "scope" | "demo" | "pc";
const apps = { claude: "Claude", codex: "Codex CLI", code: "Claude Code" } as const;
/** The pages that the list, the apps and the steps are on. The others are older and have a look of their own. */
const fresh: Page[] = ["list", "pick", "token", "made"];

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

function LinkRow({ row, onManage }: { row: Link; onManage: () => void }) {
  const { t } = useMcp(), { i18n } = useTranslation(), now = Date.now(), ends = Date.parse(row.expires), standing = standingOf(row, now), on = standing === "active";
  const can = [t(row.monitoringOn || row.booksOn ? "aiToken.can.read" : "aiToken.can.counts"), ...(row.bookMode && row.bookMode !== "read" ? [t("aiToken.can.books_" + row.bookMode)] : []), ...(row.nodeMode && row.nodeMode !== "read" ? [t("aiToken.can.nodes_" + row.nodeMode)] : [])].join(", ");
  const waiting = row.proposals + row.nodeProposals, last = row.last ?? row.seen;
  return <li data-off={!on || undefined} data-testid="ai-row" data-standing={standing}>
    <AppIcon app={row.client ?? (row.app === "Claude" ? "claude" : "code")} />
    <div><strong>{nameOfLink(t, row.app)}</strong><small>{wayOfLink(t, row)}</small>
      <p>{!row.mine && (row.maker ?? t("users.gone")) + " · "}{on ? <>{t("aiToken.nodeCount", { count: row.uids.length })} · {endsSoon(row, now) ? <b>{t("aiToken.ends", { when: fromNow(i18n.language, Math.max(0, daysBetween(now, ends)), "day") })}</b> : t("aiToken.ends", { when: dateOf(ends, now, i18n.language) })}
        {" · "}{last ? t("aiToken.last", { when: sinceWhen(Date.parse(last), now, i18n.language) }) : t("aiToken.never")}{!!waiting && <b> · {t("aiToken.waiting", { count: waiting })}</b>}</>
        : <>{t("aiToken.standing." + standing)}{standing === "expired" && " · " + dateOf(ends, now, i18n.language)}</>}</p></div>
    {on && <span className="aix-can">{can}</span>}
    <button className="settings-btn" data-testid="ai-manage-open" aria-label={t("aiToken.manageOf", { name: nameOfLink(t, row.app) })} onClick={onManage}>{t(standing === "revoked" ? "aiToken.view" : "aiToken.manage.title")}</button>
  </li>;
}

export function AiConnections({ backSlot }: { backSlot: HTMLElement | null }) {
  const { t, time } = useMcp(), { i18n } = useTranslation();
  const guard = useContext(GuardSettings);
  const client = useQueryClient();
  const [ticket] = useState(() => new URLSearchParams(location.hash.slice(1)).get("request") ?? "");
  // From a notification about what a connection did.
  const [nodesOf] = useState<string>((useLocation().state as { nodesOf?: string } | null)?.nodesOf ?? "");
  const [page, setPage] = useState<Page>(ticket ? "scope" : nodesOf ? "nodes" : "list");
  const [review, setReview] = useState<ScopeReview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(nodesOf);
  const [app, setApp] = useState<TokenApp>("cursor"), [made, setMade] = useState<Made>(), [managed, setManaged] = useState(""), [asking, setAsking] = useState<"stop" | "unlock" | "">("");
  const root = useRef<HTMLElement>(null);
  const state = useQuery({ queryKey: ["ai-connections"], queryFn: () => api<State>(), retry: false,
    refetchInterval: page === "demo" ? false : page === "made" ? 3000 : 15000, enabled: page !== "demo" });
  const inventory = useQuery({ queryKey: ["inventory"], queryFn: fetchInventory, enabled: page === "scope" || page === "token" });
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
    setError(""); setReview(undefined); setPage(p);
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
  const reload = () => state.refetch();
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
  const status = <Status info={info} unlock={ticket ? undefined : () => setAsking("unlock")} />;
  const signIn = page === "claude" || page === "codex" || page === "code" ? page : null;
  const rights = page === "books" || page === "monitoring" || page === "nodes", ofLink = rights && selected;
  // With nothing connected yet, the first thing to see is what can be.
  const picking = page === "pick" || page === "list" && !info.rows.length, isList = page === "list" && !picking;
  const from: Page = page === "token" || page === "pc" || page === "claude" ? "pick" : page === "codex" || page === "code" ? "token" : page === "scope" || rights && !selected ? "claude" : "list";
  const to = from === "pick" && info.rows.length ? t("aiToken.add") : from === "token" ? nameOfApp(t, app) : from === "claude" ? "Claude" : t("mcp.title");
  const back = () => guard(() => open(from));
  const row = info.rows.find(item => item.id === managed), rows = [...info.rows].sort((a, b) => Number(standingOf(b) === "active") - Number(standingOf(a) === "active"));
  const over = rows.filter(item => standingOf(item) === "revoked" || !item.name && standingOf(item) === "expired"), here = rows.filter(item => !over.includes(item));
  const list = (items: Link[]) => <ul className="nc-list aix-list">{items.map(item => <LinkRow key={item.id} row={item} onManage={() => setManaged(item.id)} />)}</ul>;
  return <section ref={root} className={fresh.includes(page) ? "settings-panel nc aix" : "sk mc ai-settings"} data-testid="ai-connect"
    data-leave={busy ? "busy" : undefined}>
    {page !== "list" && !ticket && <>{backSlot && createPortal(<button disabled={busy} onClick={back}>← {to}</button>, backSlot)}
      <button className="nc-back" disabled={busy} onClick={back}>← {to}</button></>}
    {error && <p role="alert" className="settings-err">{t("ai." + error)}</p>}
    {(signIn || fresh.includes(page)) && <div className="settings-panel-title settings-panel-head"><h2 tabIndex={-1}>{signIn ? t("aiToken.title", { app: apps[signIn] }) : page === "token" ? app === "other" ? t("aiToken.otherTitle") : t("aiToken.title", { app: nameOfApp(t, app) })
      : page === "made" && made ? made.again ? t("aiToken.renewed", { name: made.name }) : made.app === "other" ? t("aiToken.otherTitle") : t("aiToken.title", { app: nameOfApp(t, made.app) }) : t(page === "pick" && info.rows.length ? "aiToken.add" : "mcp.title")}</h2>
      <GuideLink page="ai/" /></div>}
    {(signIn || page === "pc" || (!ready && (ticket || ofLink && !info.rows.find(item => item.id === selected)?.name))) && status}
    {fresh.includes(page) && page !== "made" && info.locked && <div className="nc-chat nc-ends" role="alert" data-testid="ai-locked"><div><b>{t("ai.locked")}</b><small>{t("ai.lock")}</small></div>
      <button className="settings-btn" data-testid="ai-unlock" onClick={() => setAsking("unlock")}>{t("ai.unlock")}</button></div>}
    {picking && <>
      <h3 className="nc-ask">{t("aiToken.pick")}</h3>
      <ul className="nc-tiles">{([...TOKEN_APPS.slice(0, -1), "claude", "other"] as const).map(one => <li key={one}>
        <button className="nc-tile" data-testid={"ai-" + one} onClick={() => { if (one === "claude") return open("claude"); setApp(one); open("token"); }}>
          <AppIcon app={one} /><span><b>{one === "claude" ? "Claude" : nameOfApp(t, one)}</b><small>{t("aiToken.kind." + one)}</small></span>
        </button></li>)}</ul>
      <p className="aix-pc">{t("aiToken.pc")}<Gap /><button className="nc-link" data-testid="ai-pc" onClick={() => open("pc")}>{t("ai.pc")}</button></p>
    </>}
    {isList && <>
      <div className="nc-top"><h3>{t("aiToken.connections")} <span>{here.length}</span></h3>
        <button className="settings-btn settings-btn--primary" data-testid="ai-add" onClick={() => open("pick")}>{t("aiToken.add")}</button></div>
      {list(here)}
      {!!over.length && <details className="aix-over" data-testid="ai-over"><summary>{t("aiToken.over", { count: over.length })}</summary>{list(over)}</details>}
      <div className="aix-stop"><div><b>{t("aiToken.stop")}</b><p>{t("aiToken.stopHint")}</p></div>
        <button className="settings-btn us-bad" data-testid="ai-stop" onClick={() => setAsking("stop")}>{t("aiToken.stopNow")}</button></div>
    </>}
    {page === "token" && (!info.tokens ? <div className="aix-https" data-testid="ai-https"><b>{t("aiToken.https")}</b><p>{t("aiToken.httpsHint")}</p><code>DORACK_COOKIE_SECURE=true</code>
        {(app === "code" || app === "codex") && <button className="nc-link" data-testid="ai-login" onClick={() => open(app)}>{t("aiToken.byLogin")}</button>}</div>
      : inventory.isError ? <p role="alert"><button className="settings-btn" onClick={() => void inventory.refetch()}>{t("ai.again")}</button></p>
      : inventory.data && <TokenForm key={app} app={app} nodes={inventory.data.nodes} onCancel={back} login={app === "code" || app === "codex" ? () => guard(() => open(app)) : undefined}
          onMade={one => { setMade(one); void reload(); open("made"); }} />)}
    {page === "made" && made && <TokenMade made={made} row={info.rows.find(item => item.id === made.id)} endpoint={url} onDone={() => { setMade(undefined); open("list"); }} />}
    {row && <AiManage row={row} since={at => sinceWhen(Date.parse(at), Date.now(), i18n.language)} reload={reload} onClose={() => setManaged("")}
      onRights={of => { setManaged(""); setSelected(row.id); open(of); }} onMade={one => { setManaged(""); setMade(one); open("made"); }} />}
    {asking === "stop" && <AiAsk testId="ai-stop-dialog" bad title={t("aiToken.stop")} text={t("ai.confirmStop")} answer={t("aiToken.stopNow")} onClose={() => setAsking("")}
      run={async () => { await pauseSummary(); await client.invalidateQueries({ queryKey: ["summary-keys"] }); await reload(); }} />}
    {asking === "unlock" && <AiAsk testId="ai-unlock-dialog" password title={t("ai.unlock")} text={t("ai.unlockHelp")} answer={t("aiToken.manage.allow")} onClose={() => setAsking("")}
      run={async password => { await api("/unlock", { generation: info.generation, password }); await reload(); }} />}
    {page === "books" && <AiRunbooks id={selected || undefined} api={api}
      link={info.rows.find(item=>item.id===selected)} update={() => void state.refetch()} />}
    {page === "monitoring" && <AiMonitoring id={selected || undefined} api={api}
      link={info.rows.find(item=>item.id===selected)} update={() => void state.refetch()} />}
    {page === "nodes" && <AiNodes id={selected || undefined} api={api}
      link={info.rows.find(item=>item.id===selected)} update={() => void state.refetch()} />}
    {signIn && <><Setup key={signIn} app={signIn} url={url} ready={ready} />
      {signIn === "claude" && <details className="ai-guide" data-testid="ai-before"><summary>{t("aiToken.tryRights")}</summary>
        <p>{t("aiToken.tryRightsHint")}</p>
        <div className="ai-buttons">{(["scope", "monitoring", "books", "nodes"] as const).map(of => <button key={of} className="settings-btn" data-testid={"ai-" + of} onClick={() => { setSelected(""); open(of); }}>
          {t(of === "scope" ? "ai.scope" : of === "books" ? "books.title" : of === "nodes" ? "aiNodes.title" : "aiMonitoring.title")}</button>)}</div></details>}</>}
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
        <div className="sk-info"><strong>{nameOfLink(t, request.app)} · {time(Date.parse(request.deadline))}</strong>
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
  </section>;
}
