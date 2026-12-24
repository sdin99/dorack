// The lines of a unified diff, shared by every place that compares two texts.
import { useMemo } from "react";
import { diffLines } from "diff";

export function DiffLines({ from, to, empty }: { from: string; to: string; empty: string }) {
  const lines = useMemo(() => diffLines(from, to).flatMap((part, pi) => {
    const kind = part.added ? "add" : part.removed ? "del" : "ctx";
    // Every group ends with a newline. Drop the empty piece after it, and
    // keep the genuine blank lines inside.
    const raw = part.value.split("\n");
    if (raw[raw.length - 1] === "") raw.pop();
    return raw.map((text, li) => ({ kind, text, key: `${pi}-${li}` }));
  }), [from, to]);
  if (!lines.some((l) => l.kind !== "ctx")) return <div className="rb-diff-empty">{empty}</div>;
  return <>{lines.map((l) => (
    <div key={l.key} className={`rb-diff-line rb-diff-line--${l.kind}`}>
      <span className="rb-diff-prefix">{l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}</span>
      <span className="rb-diff-text">{l.text || " "}</span>
    </div>
  ))}</>;
}
