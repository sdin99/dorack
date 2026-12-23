import { useEffect, useLayoutEffect, useRef, type TextareaHTMLAttributes } from "react";

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange" | "rows"> & {
  value: string;
  onValue: (value: string) => void;
};

function fit(field: HTMLTextAreaElement) {
  const border = field.offsetHeight - field.clientHeight;
  field.style.height = "auto";
  field.style.height = field.scrollHeight + border + "px";
  // The new height can give a parent its scrollbar, which narrows this field.
  if (field.scrollHeight > field.clientHeight) field.style.height = field.scrollHeight + border + "px";
}

// A one-line value that wraps instead of scrolling sideways, so a long name
// stays readable while it is edited. Line breaks never enter the value.
export function LineInput({ value, onValue, onKeyDown, ...props }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => fit(ref.current!), [value]);
  useEffect(() => {
    const field = ref.current!;
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => {
      if (field.clientWidth === width) return;
      fit(field);
      width = field.clientWidth;
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, []);
  return <textarea {...props} ref={ref} rows={1} value={value}
    onChange={e => onValue(e.target.value.replace(/\s*[\r\n]+\s*/g, " "))}
    onKeyDown={e => {
      onKeyDown?.(e);
      if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault();
    }} />;
}
