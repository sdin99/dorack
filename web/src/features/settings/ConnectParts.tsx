import type { ReactNode, Ref } from "react";
import { siDiscord, siTelegram } from "simple-icons";
import { WriteError, type Messenger } from "@/lib/data-source/api";

export const codeOf = (e: unknown) => e instanceof WriteError ? e.code : null;

// The marks belong to their owners and are shown unchanged.
const icons = { discord: siDiscord, telegram: siTelegram };
export const Logo = ({ kind }: { kind: Messenger }) => <span className="nc-logo" aria-hidden="true">
  <svg viewBox="0 0 24 24" fill={"#" + icons[kind].hex}><path d={icons[kind].path} /></svg>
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
