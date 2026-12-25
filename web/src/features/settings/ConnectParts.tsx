import type { ReactNode, Ref } from "react";
import { siDiscord, siNtfy, siTelegram } from "simple-icons";
import { WriteError, type ChannelTarget, type Messenger } from "@/lib/data-source/api";

/** Where a form would send now. Only what was changed is in `target`. */
export type Place = { target: ChannelTarget; ready: boolean; dirty: boolean };

export const codeOf = (e: unknown) => e instanceof WriteError ? e.code : null;

// Our own drawings, where there is no mark or no permission to show it.
const drawn = {
  teams: <>
    <path d="M5.500 4h8A2.500 2.500 0 0 1 16 6.500v4a2.500 2.500 0 0 1-2.500 2.500H9l-3.500 3v-3A2.500 2.500 0 0 1 3 10.500v-4A2.500 2.500 0 0 1 5.500 4Z" />
    <path d="M19 9.500a2.500 2.500 0 0 1 2 2.450v3.550a2.500 2.500 0 0 1-2.500 2.500v2.500l-3-2.500h-3a2.500 2.500 0 0 1-2-1" />
  </>,
  webhook: <>
    <path d="M8 4C6 4 5 5 5 7v2.500C5 11 4.300 12 3 12c1.300 0 2 1 2 2.500V17c0 2 1 3 3 3M16 4c2 0 3 1 3 3v2.500c0 1.500.7 2.500 2 2.500-1.300 0-2 1-2 2.500V17c0 2-1 3-3 3" />
    <path d="M9 12h.01M12 12h.01M15 12h.01" strokeWidth="2.400" />
  </>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2.500" /><path d="m4 7.500 8 6 8-6" /></>,
};
// These belong to their owners and are shown unchanged.
const icons = { discord: siDiscord, telegram: siTelegram, ntfy: siNtfy };
export const Logo = ({ kind }: { kind: Messenger }) => <span className="nc-logo" aria-hidden="true">
  {kind === "webhook" || kind === "mail" || kind === "teams"
    ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{drawn[kind]}</svg>
    : <svg viewBox="0 0 24 24" fill={"#" + icons[kind].hex}><path d={icons[kind].path} /></svg>}
</span>;

export function Step({ no, done, title, children, ref }: { no?: number; done?: boolean; title: string; children: ReactNode; ref?: Ref<HTMLLIElement> }) {
  return <li ref={ref}>
    {no && <span className={"nc-no" + (done ? " nc-no--done" : "")} aria-hidden="true">{done ? "✓" : no}</span>}
    <div><h3>{title}</h3>{children}</div>
  </li>;
}

export function Choice<T>({ label, value, options, onPick }: { label: string; value: T; options: [T, string][]; onPick: (value: T) => void }) {
  return <div className="settings-seg" role="group" aria-label={label}>{options.map(([option, text]) =>
    <button key={text} type="button" aria-pressed={value === option} className={"settings-seg-btn" + (value === option ? " settings-seg-btn--on" : "")}
      onClick={() => onPick(option)}>{text}</button>)}</div>;
}
