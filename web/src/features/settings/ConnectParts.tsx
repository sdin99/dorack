import { useId, type ReactNode, type Ref, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { siDiscord, siNtfy, siTelegram } from "simple-icons";
import { WriteError, type ChannelTarget } from "@/lib/data-source/api";

/** Where a form would send now. Only what was changed is in `target`. */
export type Place = { target: ChannelTarget; ready: boolean; dirty: boolean };

export const codeOf = (e: unknown) => e instanceof WriteError ? e.code : null;

// Our own drawings, where there is no mark or no permission to show it.
const drawn = {
  slack: <><path d="M6 4h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-6l-4 3.500V17H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z" /><path d="M7.500 8.800h9M7.500 12.300h5.500" /></>,
  teams: <>
    <path d="M5.500 4h8A2.500 2.500 0 0 1 16 6.500v4a2.500 2.500 0 0 1-2.500 2.500H9l-3.500 3v-3A2.500 2.500 0 0 1 3 10.500v-4A2.500 2.500 0 0 1 5.500 4Z" />
    <path d="M19 9.500a2.500 2.500 0 0 1 2 2.450v3.550a2.500 2.500 0 0 1-2.500 2.500v2.500l-3-2.500h-3a2.500 2.500 0 0 1-2-1" />
  </>,
  webhook: <>
    <path d="M8 4C6 4 5 5 5 7v2.500C5 11 4.300 12 3 12c1.300 0 2 1 2 2.500V17c0 2 1 3 3 3M16 4c2 0 3 1 3 3v2.500c0 1.500.7 2.500 2 2.500-1.300 0-2 1-2 2.500V17c0 2-1 3-3 3" />
    <path d="M9 12h.01M12 12h.01M15 12h.01" strokeWidth="2.400" />
  </>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2.500" /><path d="m4 7.500 8 6 8-6" /></>,
  unknown: <><circle cx="12" cy="12" r="9" /><path d="M9.500 9.500a2.500 2.500 0 1 1 3.700 2.200c-.8.450-1.200 1-1.200 1.800M12 16.500h.01" /></>,
};
// These belong to their owners and are shown unchanged.
const icons = { discord: siDiscord, telegram: siTelegram, ntfy: siNtfy };
export function Logo({ kind }: { kind: string }) {
  const icon = icons[kind as keyof typeof icons];
  return <span className="nc-logo" aria-hidden="true">
    {icon ? <svg viewBox="0 0 24 24" fill={"#" + icon.hex}><path d={icon.path} /></svg>
      : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{drawn[kind as keyof typeof drawn] ?? drawn.unknown}</svg>}
  </span>;
}

export function DeleteDialog({ ref, name, hint, onDelete }: { ref: RefObject<HTMLDialogElement | null>; name: string; hint: string; onDelete: () => void }) {
  const { t } = useTranslation(), id = useId();
  return <dialog ref={ref} className="sk-dialog" aria-labelledby={id}>
    <h2 id={id}>{t("notify.deleteTitle", { name })}</h2>
    <p>{t("notify.deleteHint." + hint)}</p>
    <div className="settings-subcard-actions">
      <button type="button" className="settings-btn" onClick={() => ref.current?.close()}>{t("action.cancel")}</button>
      <button type="button" className="settings-btn settings-btn--primary" data-testid="channel-delete"
        onClick={() => { ref.current?.close(); onDelete(); }}>{t("notify.delete")}</button>
    </div>
  </dialog>;
}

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
