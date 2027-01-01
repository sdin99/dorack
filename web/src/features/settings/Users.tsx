import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { copyText } from "@/lib/copy-text";
import { WriteError, type Role } from "@/lib/data-source/api";
import { actOn, addPerson, changePerson, fetchActivity, fetchPeople, GROUPS, makeLink, peopleKey, ROLES, type Did, type PasswordLink, type Person } from "@/lib/data-source/users";
import { capital } from "@/i18n/units";
import { useNow } from "@/lib/use-now";
import "@/features/auth/two-factor.css";
import "./Users.css";
import { dateOf, daysBetween, NOW, sinceWhen, untilWhen } from "./when";

export const activityKey = ["users", "activity"] as const;
const KNOWN = ["username", "taken", "password", "limited", "missing", "self", "suspended", "role"];
const errorKey = (e: unknown) => "users.error." + (e instanceof WriteError && KNOWN.includes(e.code) ? e.code : "failed");

export function Users({ onAccount }: { onAccount: () => void }) {
  const { t } = useTranslation();
  const [log, setLog] = useState(false);
  return <section className="settings-panel us" data-testid="users">
    <h2 className="settings-panel-title">{t("users.title")}</h2>
    {log ? <Activity tabs={<Tabs log={log} pick={setLog} />} /> : <People tabs={<Tabs log={log} pick={setLog} />} onAccount={onAccount} />}
  </section>;
}

function Tabs({ log, pick }: { log: boolean; pick: (log: boolean) => void }) {
  const { t } = useTranslation();
  return <div className="settings-seg us-tabs" role="group" aria-label={t("users.title")}>
    {[false, true].map(one => <button key={String(one)} type="button" aria-pressed={log === one} data-testid={one ? "users-log" : "users-list"}
      className={"settings-seg-btn" + (log === one ? " settings-seg-btn--on" : "")} onClick={() => pick(one)}>{t(one ? "users.activity" : "users.list")}</button>)}
  </div>;
}

// ── Who there is ──
function People({ tabs, onAccount }: { tabs: ReactNode; onAccount: () => void }) {
  const { t, i18n } = useTranslation(), client = useQueryClient(), now = useNow(30_000), lang = i18n.language;
  const { data, isError, refetch } = useQuery({ queryKey: peopleKey, queryFn: fetchPeople, refetchInterval: 30_000 });
  const [open, setOpen] = useState<Person | "new" | null>(null);
  const close = () => { setOpen(null); void client.invalidateQueries({ queryKey: peopleKey }); };
  const state = (one: Person, me: boolean) => {
    if (one.suspendedAt) return [t("users.suspendedSince", { date: dateOf(Date.parse(one.suspendedAt), now, lang) })];
    const link = one.linkUntil && Date.parse(one.linkUntil) > now ? Date.parse(one.linkUntil) : null;
    if (!one.ready) return [<b key="invited">{t("users.invited")}</b>, link ? t("users.linkEnds", { time: untilWhen(link, now, lang) }) : t("users.linkOver")];
    const seen = one.seenAt ? Date.parse(one.seenAt) : null;
    return [t(one.twoFactor ? "users.twoFactorOn" : "users.twoFactorOff"),
      me || seen && now - seen < NOW ? t("users.now") : seen ? sinceWhen(seen, now, lang) : t("users.never"),
      ...(link ? [t("users.linkEnds", { time: untilWhen(link, now, lang) })] : [])];
  };
  return <>
    <div className="us-head">{tabs}
      <button type="button" className="settings-btn settings-btn--primary" disabled={!data} data-testid="user-add" onClick={() => setOpen("new")}>{t("users.add")}</button></div>
    {isError && !data ? <Failed again={() => void refetch()} /> : <ul className="us-people">{data?.users.map(one => {
      const me = one.id === data.me;
      return <li key={one.id} data-off={one.suspendedAt ? true : undefined} data-testid="user-row" data-user={one.username}>
        <span className="us-face" aria-hidden="true">{[...one.username][0].toLocaleUpperCase(lang)}</span>
        <div><strong>{one.username}</strong>{me && <small>{t("users.me")}</small>}
          <p><span className="us-narrow">{t("users.role." + one.role)} · </span>{state(one, me).map((part, i) => <span key={i}>{i > 0 && " · "}{part}</span>)}</p></div>
        <span className="us-role">{t("users.role." + one.role)}</span>
        {me ? <button type="button" className="settings-btn" data-testid="user-account" onClick={onAccount}>{t("users.account")}</button>
          : <button type="button" className="settings-btn" data-testid="user-change" aria-label={t("users.changeOne", { name: one.username })} onClick={() => setOpen(one)}>{t("users.change")}</button>}
      </li>;
    })}</ul>}
    {open === "new" ? <Add onClose={close} /> : open && <Change person={data?.users.find(one => one.id === open.id) ?? open} onClose={close} />}
  </>;
}

function Failed({ again }: { again: () => void }) {
  const { t } = useTranslation();
  return <p role="alert" className="us-empty">{t("users.loadFailed")} <button type="button" className="settings-link" onClick={again}>{t("usage.retry")}</button></p>;
}

function Dialog({ busy, onClose, children, testId }: { busy: boolean; onClose: () => void; children: (title: string) => ReactNode; testId: string }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const box = ref.current!; box.showModal(); return () => box.close(); }, []);
  return <dialog ref={ref} className="tf-dialog us-dialog" aria-labelledby={id} data-testid={testId}
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }} onClose={() => onClose()}>{children(id)}</dialog>;
}

function RoleChoice({ value, onChange, disabled }: { value: Role; onChange: (role: Role) => void; disabled?: boolean }) {
  const { t } = useTranslation(), name = useId();
  return <fieldset className="us-roles" disabled={disabled}><legend>{t("users.rights")}</legend>
    {ROLES.map(role => <label key={role} data-on={role === value || undefined}>
      <input type="radio" name={name} value={role} checked={role === value} onChange={() => onChange(role)} data-testid={"role-" + role} />
      <span><strong>{t("users.role." + role)}</strong>{t("users.can." + role)}</span></label>)}
  </fieldset>;
}

/** The own one, so that a borrowed session is not enough. */
function Password({ value, onChange, autoFocus }: { value: string; onChange: (text: string) => void; autoFocus?: boolean }) {
  const { t } = useTranslation();
  return <label className="tf-field">{t("users.ownPassword")}
    <input className="settings-input" type="password" autoComplete="current-password" autoFocus={autoFocus} data-testid="user-password" value={value} onChange={e => onChange(e.target.value)} />
  </label>;
}

function LinkText({ title, name, link, first, onDone }: { title: string; name: string; link: PasswordLink; first: boolean; onDone: () => void }) {
  const { t } = useTranslation(), address = `${location.origin}/invite#${link.token}`, [copied, setCopied] = useState<boolean | null>(null);
  const code = useRef<HTMLElement>(null);
  return <>
    <h2 id={title}>{t("users.link.title", { name })}</h2><p>{t(first ? "users.link.first" : "users.link.again")}</p>
    <div className="us-steps">
      <div className="us-link"><code ref={code} data-testid="user-link">{address}</code>
        <button type="button" className="settings-btn" autoFocus onClick={async e => {
          const done = await copyText(address, e.currentTarget).then(() => true, () => false);
          setCopied(done);
          if (!done) getSelection()?.selectAllChildren(code.current!);
        }}>{t(copied ? "twoFactor.copied" : "twoFactor.copy")}</button></div>
      {copied === false && <p role="alert" className="settings-err">{t("users.link.copyFailed")}</p>}
      {/^(localhost|127\.|\[::1\])/.test(location.hostname) && <p className="us-warn">{t("users.link.local")}</p>}
      <p>{t("users.link.once")}</p>
      <div className="tf-actions"><button type="button" className="settings-btn settings-btn--primary" data-testid="user-done" onClick={onDone}>{t("users.done")}</button></div>
    </div>
  </>;
}

function Add({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(""), [role, setRole] = useState<Role>("editor"), [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [link, setLink] = useState<PasswordLink | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try { setLink(await addPerson(name.trim(), role, role === "admin" ? password : undefined)); }
    catch (e) { setError(errorKey(e)); }
    finally { setBusy(false); }
  }
  return <Dialog busy={busy} onClose={onClose} testId="user-dialog">{title => link ? <LinkText title={title} name={name.trim()} link={link} first onDone={onClose} /> : <>
    <h2 id={title}>{t("users.add")}</h2>
    <form className="us-steps" onSubmit={submit} data-leave={busy ? "busy" : undefined}>
      <label className="tf-field">{t("auth.username")}
        <input className="settings-input" value={name} maxLength={64} autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} data-testid="user-name"
          onChange={e => { setError(""); setName(e.target.value); }} /></label>
      <RoleChoice value={role} onChange={next => { setError(""); setRole(next); }} disabled={busy} />
      {role === "admin" && <Password value={password} onChange={text => { setError(""); setPassword(text); }} />}
      {error && <p role="alert" className="settings-err">{t(error)}</p>}
      <div className="tf-actions">
        <button type="button" className="settings-btn" disabled={busy} onClick={onClose}>{t("action.cancel")}</button>
        <button className="settings-btn settings-btn--primary" data-testid="user-submit" disabled={busy || !name.trim() || role === "admin" && !password}>{t("users.link.create")}</button>
      </div>
    </form></>}</Dialog>;
}

type Step = "role" | "link" | "two-factor-off" | "suspend" | "resume" | "delete";
function Change({ person, onClose }: { person: Person; onClose: () => void }) {
  const { t, i18n } = useTranslation(), client = useQueryClient(), now = useNow(60_000);
  const [role, setRole] = useState(person.role), [step, setStep] = useState<Step | null>(null), [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [link, setLink] = useState<PasswordLink | null>(null), [done, setDone] = useState("");
  const { id, username: name, suspendedAt, devices, grants } = person, admin = person.role === "admin";
  const needs = (step: Step) => step === "delete" || step === "two-factor-off" || step === "role" && role === "admin" || (step === "link" || step === "resume") && admin;
  // What a person should know before it happens. Without any of it the button is enough.
  const ends = grants > 0 && admin && (step === "suspend" || step === "delete" || step === "role" && role !== "admin");
  const start = (next: Step) => {
    setError(""); setDone(""); setPassword("");
    if (needs(next) || next !== "link" && next !== "resume" && !(next === "role" && !(admin && role !== "admin"))) setStep(next);
    else void run(next);
  };
  async function run(what: Step | "sign-out") {
    if (busy) return;
    setBusy(true); setError(""); setDone("");
    const proof = password || undefined;
    try {
      if (what === "link") setLink(await makeLink(id, proof));
      else if (what === "role") await changePerson(id, { role }, proof);
      else if (what === "suspend" || what === "resume") await changePerson(id, { suspended: what === "suspend" }, proof);
      else await actOn(id, what, proof);
      if (what === "role" || what === "delete") return onClose();
      setDone(what); setStep(null); setPassword("");
      await client.invalidateQueries({ queryKey: peopleKey });
    } catch (e) { setError(errorKey(e)); }
    finally { setBusy(false); }
  }
  const row = (title: string, hint: string, label: string, press: () => void, danger = false, testId = "") => <div><span>{title}<small>{hint}</small></span>
    <button type="button" className={"settings-btn" + (danger ? " us-bad" : "")} disabled={busy} data-testid={testId} aria-label={`${title}: ${label}`} onClick={press}>{label}</button></div>;
  return <Dialog busy={busy} onClose={step && !link ? () => { setStep(null); setError(""); } : onClose} testId="user-dialog">{title => {
    if (link) return <LinkText title={title} name={name} link={link} first={!person.ready} onDone={onClose} />;
    if (step) { const ask = `users.ask.${step === "role" ? role === "admin" ? "promote" : "demote" : step}.`; return <>
      <h2 id={title}>{t(ask + "title", { name })}</h2><p>{t(ask + "text")}</p>
      <form className="us-steps" onSubmit={e => { e.preventDefault(); void run(step); }} data-leave={busy ? "busy" : undefined}>
        {ends && <p className="us-warn">{t("users.grants", { count: grants })}</p>}
        {needs(step) && <Password autoFocus value={password} onChange={text => { setError(""); setPassword(text); }} />}
        {error && <p role="alert" className="settings-err">{t(error)}</p>}
        <div className="tf-actions">
          <button type="button" className="settings-btn" disabled={busy} onClick={() => { setStep(null); setError(""); }}>{t("action.cancel")}</button>
          <button className="settings-btn settings-btn--primary" data-testid="user-confirm" disabled={busy || needs(step) && !password}>{t(ask + "do")}</button>
        </div>
      </form></>; }
    return <>
      <div className="tf-head"><h2 id={title}>{name}</h2><span>{t("users.addedOn", { date: dateOf(Date.parse(person.createdAt), now, i18n.language) })}</span></div>
      <div className="us-steps">
        <RoleChoice value={role} onChange={next => { setDone(""); setError(""); setRole(next); }} disabled={busy} />
        <div className="us-rows">
          {!suspendedAt && row(t(person.ready ? "users.reset" : "users.invite"), t(person.ready ? "users.resetHint" : "users.inviteHint"), t("users.link.make"), () => start("link"), false, "user-link-make")}
          {person.twoFactor && row(t("twoFactor.title"), t("users.twoFactorHint"), t("twoFactor.turnOff"), () => start("two-factor-off"), false, "user-two-factor-off")}
          {devices > 0 && row(t("users.devices", { count: devices }), t("users.devicesHint"), t("auth.signOut"), () => void run("sign-out"), false, "user-sign-out")}
          {suspendedAt ? row(t("users.suspended"), t("users.resumeHint"), t("users.resume"), () => start("resume"), false, "user-resume")
            : row(t("users.suspension"), t("users.suspendHint"), t("users.suspend"), () => start("suspend"), false, "user-suspend")}
          {row(t("users.delete"), t("users.deleteHint"), t("users.delete"), () => start("delete"), true, "user-delete")}
        </div>
        {error && <p role="alert" className="settings-err">{t(error)}</p>}
        {done && done !== "link" && <p role="status" className="settings-ok">{t("users.did." + done)}</p>}
        <div className="tf-actions">
          <button type="button" className="settings-btn" disabled={busy} onClick={onClose}>{t("action.close")}</button>
          <button type="button" className="settings-btn settings-btn--primary" data-testid="user-save" disabled={busy || role === person.role} onClick={() => start("role")}>{t("action.save")}</button>
        </div>
      </div></>;
  }}</Dialog>;
}

// ── What everybody did ──
const LOOSE = new Set(["account.sign-out", "node.agent-update"]);
function Activity({ tabs }: { tabs: ReactNode }) {
  const { t, i18n } = useTranslation(), lang = i18n.language, now = useNow(60_000);
  const [user, setUser] = useState(""), [group, setGroup] = useState("");
  const { data, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({ queryKey: [...activityKey, user, group], initialPageParam: 0,
    queryFn: ({ pageParam }) => fetchActivity(user, group, pageParam), getNextPageParam: last => last.more ? last.rows.at(-1)!.position : undefined });
  // Everybody in the record, whatever is chosen. So they are kept from the first answer.
  const people = data?.pages[0].people ?? [], rows = data?.pages.flatMap(page => page.rows) ?? [];
  const days: [number, Did[]][] = [];
  for (const one of rows) { const day = new Date(one.at).setHours(0, 0, 0, 0); if (days.at(-1)?.[0] !== day) days.push([day, []]); days.at(-1)![1].push(one); }
  const heading = (day: number) => {
    const ago = daysBetween(day, now);
    if (ago > 1) return new Date(day).toLocaleDateString(lang, { month: "long", day: "numeric", weekday: "long", ...(new Date(day).getFullYear() !== new Date(now).getFullYear() && { year: "numeric" }) });
    const word = new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-ago, "day");
    return capital(lang, word);
  };
  const more = ({ action, detail, via }: Did) => [via && t("users.via", { app: via }), detail?.role && t("users.role." + detail.role),
    detail?.fields?.map(field => t(`activity.field.${action.split(".")[0]}.${field}`)).join(", "), detail?.text].filter(Boolean).join(" · ");
  const target = ({ action, target, detail }: Did) => target ?? (detail?.count ? t(LOOSE.has(action) ? "activity.count." + action.replace(".", "-") : "activity.count.node", { count: detail.count }) : "");
  return <>
    <div className="us-head">{tabs}
      <div className="us-filter">
        <Dropdown ariaLabel={t("users.title")} testId="activity-user" value={user} onChange={setUser} options={[{ value: "", label: t("users.everybody") }, ...people.map(one => ({ value: one.id, label: one.name }))]} />
        <Dropdown ariaLabel={t("users.activity")} testId="activity-group" value={group} onChange={setGroup} options={[{ value: "", label: t("users.everything") }, ...GROUPS.map(one => ({ value: one, label: t("activity.group." + one) }))]} />
      </div></div>
    {isError && !data ? <Failed again={() => void refetch()} /> : <div className="us-log">
      {data && !rows.length && <p className="us-empty">{t("users.nothing")}</p>}
      {days.map(([day, list]) => <section key={day} aria-label={heading(day)}><h3>{heading(day)}</h3><ul>{list.map(one => <li key={one.position} data-testid="activity-row" data-action={one.action}>
        <time dateTime={one.at}>{new Date(one.at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</time>
        <strong>{one.who}</strong><p>{t("activity." + one.action)} {target(one) && <b>{target(one)}</b>}</p><em>{more(one)}</em>
      </li>)}</ul></section>)}
      {hasNextPage && <button type="button" className="settings-btn us-more" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>{t("users.more")}</button>}
      {data && !hasNextPage && rows.length > 0 && <p className="us-empty">{t("users.kept")}</p>}
    </div>}
  </>;
}
