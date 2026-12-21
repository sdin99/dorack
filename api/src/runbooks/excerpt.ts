import { createHash } from "node:crypto";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkDirective from "remark-directive";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkDirective);
export const fingerprint = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
type Element = { type: string; value?: string; children?: Element[] };
export type Section = { index: number; title: string; text: string };
export type Preparation = { title: string; sections: Section[] };

// Only top-level Markdown headings divide sections. A position in one fixed
// version distinguishes repeated headings, even when their text is identical.
export function excerpt(markdown: string) {
  const tree = parser.parse(markdown);
  const blocks: string[] = [];
  const sections: Section[] = [];
  let removed = false;
  let unsupported = false;
  let title = "";
  let paragraphs: string[] = [];
  function finish() {
    const text = paragraphs.join("\n\n").trim();
    if (text) sections.push({ index: sections.length, title, text });
    paragraphs = [];
  }
  function collect(node: Element) {
    if (node.type === "code") blocks.push(fingerprint(node.value ?? ""));
    if (node.type === "html") unsupported = true;
    node.children?.forEach(collect);
  }
  function plain(node: Element): string {
    const children = node.children ?? [];
    switch (node.type) {
      case "text": return node.value ?? "";
      case "break": return "\n";
      case "emphasis": case "strong": case "heading": case "paragraph":
        return children.map(plain).join("");
      case "list": case "listItem": case "table": case "tableCell": case "blockquote":
        return children.map(plain).filter(Boolean).join("\n");
      case "tableRow": return children.map(plain).join(" · ");
      default:
        // No fallback to raw values for code, links, images, directives,
        // footnotes, deleted text or unknown syntax.
        removed = true;
        return " ";
    }
  }
  function clean(value: string) {
    const result = value.replace(/\[\[[^\]\n]*\]\]/g, " ").trim();
    if (result !== value.trim()) removed = true;
    return result;
  }
  collect(tree);
  // Raw HTML may hide subsequent Markdown nodes. Preserve the version but
  // do not guess which part of such a document may be extracted.
  if (unsupported) return { sections, blocks, removed: true, unsupported };
  for (const part of tree.children) {
    if (part.type === "heading") {
      finish();
      title = clean(plain(part));
    } else {
      const paragraph = clean(plain(part));
      if (paragraph) paragraphs.push(paragraph);
    }
  }
  finish();
  return { sections, blocks, removed, unsupported };
}

const forbidden = [
  /[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u,
  /[<>\x60]|~~|\[\[|\]\s*[\[(]|!\[|sorack-(?:node|runbook):/iu,
  /(?:\b[a-z][\w+.-]*:\/\/|(?:^|\s)\/{1,2}\S|www\.|[\w.+-]+@[\w.-]+\.\w+|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:[\da-f]{0,4}:){2,}[\da-f:]+)/iu,
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:password|passwd|secret|api[_-]?key|token|비밀번호)\s*[:=]|\bbearer\s+\S+|\b(?:sorack_|dorack_|gh[pousr]_|sk-)[\w-]{8,})/iu,
];

export function unsafe(value: string, privateNames: string[]) {
  const text = value.normalize("NFKC").toLowerCase();
  return forbidden.some(rule => rule.test(text)) || privateNames.some(name => {
    const term = name.normalize("NFKC").trim().toLowerCase();
    if (!term || !text.includes(term)) return false;
    const escaped = term.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
    return new RegExp("(?<![a-z0-9_-])" + escaped + "(?![a-z0-9_-])", "u").test(text);
  });
}

export const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function checkedCopy(value: unknown, source: Section[], privateNames: string[]) {
  if (!record(value) || typeof value.title !== "string" || !value.title.trim() ||
      value.title.length > 240 || !Array.isArray(value.sections) || !value.sections.length ||
      value.sections.length > 50 || Object.keys(value).some(k => !["title", "sections"].includes(k))) return null;
  const title = value.title.trim();
  const sections: Section[] = [];
  let previous = -1;
  for (const section of value.sections) {
    if (!record(section) || Object.keys(section).some(k => !["index", "title", "text"].includes(k))) return null;
    const { index, title, text } = section;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || !source[index] || index <= previous ||
        typeof title !== "string" || !title.trim() || title.length > 240 ||
        typeof text !== "string" || !text.trim() || text.length > 12000 || /\n/.test(title)) return null;
    previous = index;
    sections.push({ index, title: title.trim(), text: text.trim() });
  }
  if (/\n/.test(title)) return null;
  const risky = [title, ...sections.flatMap(s => [s.title, s.text])].some(s => unsafe(s, privateNames));
  return risky ? "unsafe" : { title, sections };
}

// Only search the same public fields the preview can return.
export function simulate(copy: Preparation, query: string) {
  const sections = copy.sections.map(({ title, text }) => ({ title, text }));
  const needle = query.trim().normalize("NFKC").toLowerCase();
  const fields = [copy.title, ...sections.flatMap(s => [s.title, s.text])];
  return fields.some(s => s.normalize("NFKC").toLowerCase().includes(needle))
    ? { title: copy.title, sections } : null;
}

// Edits address a whole visible literal paragraph, never text embedded in
// code, a link destination, a directive, a heading or an inline reference.
export function replaceParagraph(markdown: string, before: string, after: string) {
  const matches = parser.parse(markdown).children.filter(node => node.type === "paragraph" &&
    node.children.length === 1 && node.children[0].type === "text" && node.children[0].value === before &&
    markdown.slice(node.position?.start.offset, node.position?.end.offset) === before);
  const pos = matches[0]?.position;
  if (matches.length !== 1 || pos?.start.offset == null || pos.end.offset == null) return null;
  return markdown.slice(0, pos.start.offset) + after + markdown.slice(pos.end.offset);
}

export function literalParagraph(text: string) {
  return replaceParagraph(text, text, text) === text;
}
