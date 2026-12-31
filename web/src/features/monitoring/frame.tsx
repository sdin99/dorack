// What the tabs of the monitoring page share: their head, their address, and
// what stays in sight while they scroll.
import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { DorackLogo } from "@/components/DorackLogo";
import { Sign } from "./parts";
import "./page.css";
import "./history.css";

const TABS = { live: "/monitoring", history: "/monitoring/history", report: "/monitoring/reports" } as const;
export type Tab = keyof typeof TABS;

/** What is being looked at stays in the address, so that a reload or a link shows the same. */
export function useAddress() {
  const { pathname, search: drawn } = useLocation(), navigate = useNavigate(), params = useMemo(() => new URLSearchParams(drawn), [drawn]);
  // A change goes on top of what the browser has now. What was last drawn may be older than that, and
  // the field above the servers, whose text follows a moment later, would close what was just opened.
  const now = () => new URLSearchParams(window.location.search), kept = () => window.history.state?.usr ?? {};
  const changed = (changes: Record<string, string | string[] | undefined>) => {
    const next = now();
    for (const [key, value] of Object.entries(changes)) {
      next.delete(key);
      for (const one of [value ?? []].flat()) if (one) next.append(key, one);
    }
    return next.toString();
  };
  // Nor does it bring back a page that was just left.
  const go = (search: string, options: { replace: boolean; state: unknown }) => { if (window.location.pathname === pathname) navigate({ pathname, search }, options); };
  const set = (changes: Parameters<typeof changed>[0]) => go(changed(changes), { replace: true, state: kept() });
  // What opens in front gets an entry of its own in the history, so that Back closes it and nothing else.
  const open = (key: string, value?: string, also: Record<string, string> = {}) => {
    const without = changed({ ...also, [key]: undefined }), { from, ...state } = kept();
    if (value && now().get(key)) set({ [key]: value });
    else if (value) go(changed({ ...also, [key]: value }), { replace: false, state: { ...state, from: without } });
    else if (from === without) navigate(-1);
    else go(without, { replace: true, state });
  };
  return { params, get: (key: string) => params.get(key) ?? "", all: (key: string) => params.getAll(key).filter(Boolean), set, open };
}

/** Goes from one tab to another, and still knows the way back to the map. */
export function useTabs() {
  const navigate = useNavigate(), { state } = useLocation();
  return (tab: Tab, search: Record<string, string> = {}) => navigate({ pathname: TABS[tab], search: new URLSearchParams(search).toString() }, { state: { mapFrom: state?.mapFrom } });
}

// The parts below stick right under those above, however high a language, a zoom or a narrow window makes them.
// A zoom leaves fractions of a pixel, so these are rounded down: they may overlap, but nothing shows between them.
export function useHeights() {
  const page = useRef<HTMLDivElement>(null), head = useRef<HTMLElement>(null), bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const measure = () => {
      for (const [name, one] of [["--mon-head", head.current], ["--mon-bar", bar.current]] as const)
        page.current?.style.setProperty(name, Math.floor(one?.getBoundingClientRect().height ?? 0) + "px");
    };
    const observer = new ResizeObserver(measure);
    for (const one of [head.current, bar.current]) if (one) observer.observe(one);
    measure();
    return () => observer.disconnect();
  });
  return { page, head, bar };
}
export const markScrolled = (e: React.UIEvent<HTMLElement>) => { if (e.target === e.currentTarget) e.currentTarget.toggleAttribute("data-scrolled", e.currentTarget.scrollTop > 4); };

export function Head({ tab, head, onClose, onSettings }: { tab: Tab; head: RefObject<HTMLElement | null>; onClose: () => void; onSettings?: () => void }) {
  const { t } = useTranslation(), { state } = useLocation(), title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => title.current?.focus({ preventScroll: true }), []);
  return <header className="mon-top" ref={head}>
    <button type="button" className="mon-home" onClick={onClose} aria-label={t("monitoring.back")}><DorackLogo /></button>
    <h1 ref={title} tabIndex={-1}>{t("monitoring.title")}</h1>
    <nav className="mon-tabs" aria-label={t("monitoring.title")}>{(Object.keys(TABS) as Tab[]).map(one =>
      <Link key={one} to={TABS[one]} state={{ mapFrom: state?.mapFrom }} aria-current={one === tab ? "page" : undefined}>{t("monitoring.tabs." + one)}</Link>)}</nav>
    {onSettings && <button type="button" className="mon-icon" onClick={onSettings} aria-label={t("monitoring.toSettings")} title={t("monitoring.toSettings")} data-testid="monitoring-settings"><Sign name="gear" /></button>}
    <button type="button" className="mon-btn mon-back" onClick={onClose} data-testid="monitoring-close"><Sign name="back" /><span>{t("monitoring.back")}</span></button>
  </header>;
}
