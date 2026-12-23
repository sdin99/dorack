import type { InputHTMLAttributes, Ref } from "react";

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> {
  recovery: boolean;
  value: string;
  onChange: (text: string) => void;
  /** Called once all six digits are there, so nobody has to press a button. */
  onFull?: (code: string) => void;
  ref?: Ref<HTMLInputElement>;
}

export function CodeInput({ recovery, value, onChange, onFull, className = "", ...rest }: Props) {
  return <input {...rest} className={className + (recovery ? " tf-recovery-input" : " tf-code-input")} value={value}
    inputMode={recovery ? "text" : "numeric"} autoComplete={recovery ? "off" : "one-time-code"}
    autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={recovery ? 40 : undefined}
    onChange={e => {
      const text = recovery ? e.target.value : e.target.value.replace(/\D/g, "").slice(0, 6);
      if (text === value) return;
      onChange(text);
      if (!recovery && text.length === 6) onFull?.(text);
    }} />;
}
