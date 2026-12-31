import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "./RunbookControls";

// ─── markdown renderer (react-markdown + GFM + syntax highlight) ────
// Mentions: pre-process `[[node:xxx]]` / `[[runbook:xxx]]` (and legacy
// `[[xxx]]`) into markdown links with a custom scheme; the components.a
// override below detects the scheme and renders a jumpable chip. Real
// markdown links pass through unchanged.
import ReactMarkdownLib, { defaultUrlTransform } from "react-markdown";
import remarkGfmLib from "remark-gfm";
import remarkDirectiveLib from "remark-directive";
import rehypeHighlightLib from "rehype-highlight";
import rehypeRawLib from "rehype-raw";
import { MermaidBlock } from "@/components/MermaidBlock";
import { rehypeSafe } from "./runbook-html";

function preprocessMentions(md: string): string {
  return md.replace(/\[\[(?:(node|runbook):)?([\w/-]+)\]\]/g, (_, kind: string, id: string) => {
    const k = kind || (id.startsWith("rb-") ? "runbook" : "node"); // legacy inference
    return `[${id}](dorack-${k}:${id})`;
  });
}

// Docusaurus-style admonitions: `:::name ... :::` where name ∈ ADMONITIONS.
// remark-directive parses `:::name` into a containerDirective AST node; this
// transform paints that node so it renders as a labelled div in HTML.
//
// Label = optional `:::name[Custom Title]` (directive-label child paragraph)
// or the type name uppercased. The label is prepended as the first child so
// it shows above the body when react-markdown renders.
//
// No dep on unist-util-visit — a 3-line walker is enough.
const ADMONITIONS = new Set(["note", "info", "tip", "warning", "danger"]);
function walk(node: any, fn: (n: any) => void) {
  fn(node);
  if (node.children) for (const c of node.children) walk(c, fn);
}
function remarkAdmonitions() {
  return (tree: any) => {
    walk(tree, (node) => {
      // 5종 container admonition은 styled div로 변환.
      if (node.type === "containerDirective" && ADMONITIONS.has(node.name)) {
        const data = node.data || (node.data = {});
        data.hName = "div";
        data.hProperties = {
          className: ["md-admonition", `md-admonition--${node.name}`],
        };
        // Extract user-provided label (`:::tip[Watch out]`) if any. remark-
        // directive flags it on the first paragraph child with
        // `data.directiveLabel === true`. Fall back to the type name uppercased.
        let labelChildren: any[] | null = null;
        const first = node.children?.[0];
        if (first?.type === "paragraph" && first.data?.directiveLabel) {
          labelChildren = first.children;
          node.children.shift();
        }
        // Prepend a styled label so the admonition has a visible title.
        node.children.unshift({
          type: "paragraph",
          data: {
            hName: "div",
            hProperties: { className: ["md-admonition-label"] },
          },
          children: labelChildren ?? [{ type: "text", value: node.name.toUpperCase() }],
        });
        return;
      }
      // `:name` text directives and `::name` leaf directives are almost
      // never user-intended in our content — they get matched whenever
      // a colon appears in the body (`HH:MM`, `key:value`, URL schemes,
      // etc.) and render as empty <div>s that visibly eat the surrounding
      // text. Roll them back to plain text so the source round-trips.
      // (Container `:::name` directives are left alone — those are
      // intentional even when the name isn't an admonition.)
      if (node.type === "textDirective" || node.type === "leafDirective") {
        const marker = node.type === "leafDirective" ? "::" : ":";
        node.type = "text";
        node.value = `${marker}${node.name ?? ""}`;
        delete node.name;
        delete node.attributes;
        delete node.children;
        delete node.data;
      }
    });
  };
}

// Attachment URLs in markdown are stored as relative paths (`./<id>/<name>`
// or `<id>/<name>`) so the same source works in any viewer / git
// browser. The preview swaps them for the api route that serves the
// file. Everything with a real scheme or absolute path is left alone.
function resolveAttachmentUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  if (/^[a-z][a-z0-9+\-.]*:/i.test(url)) return url;       // scheme
  if (url.startsWith("//") || url.startsWith("#")) return url;
  if (url.startsWith("/")) return url;
  const clean = url.startsWith("./") ? url.slice(2) : url;
  const m = clean.match(/^([^/]+)\/(.+)$/);
  if (!m) return url;
  const [, id, name] = m;
  return `/api/runbooks/${encodeURIComponent(id)}/attachments/${name}`;
}

// Module-level plugin arrays so renderMarkdown can't accidentally
// hand react-markdown new references each call — that would force a
// reparse on every parent rerender (inventory poll, SSE ping, …) and
// blink every `<img>` while it re-fetches.
const REMARK_PLUGINS: any[] = [remarkGfmLib, remarkDirectiveLib, remarkAdmonitions];
// Resolve raw HTML and clean it before highlighting fenced blocks.
const REHYPE_PLUGINS: any[] = [rehypeRawLib, rehypeSafe, [rehypeHighlightLib, { detect: true, ignoreMissing: true }]];

function CodeBlock({ lang, children }: { lang: string; children: ReactNode }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLPreElement>(null);
  return <div className="rw-code">
    <div><span>{lang}</span><CopyButton label={t("runbook.ui.copy")} value={() => ref.current?.textContent ?? ""} /></div>
    <pre className="md-pre" ref={ref}>{children}</pre>
  </div>;
}

function RunbookKind() {
  const { t } = useTranslation();
  return <span className="md-mention-kind">{t("runbook.ui.mention")}</span>;
}

export function renderMarkdown(
  md: string,
  onNodeJump: (id: string) => void,
  onRunbookJump: (id: string) => void,
  NODES: any,
  RUNBOOKS: any,
  onToggleTask?: (lineNumber: number, nextChecked: boolean) => void,
  archivedLabels?: Map<string, string>,
) {
  return (
    <ReactMarkdownLib
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      // Default url-sanitizer rejects custom schemes, so `dorack-node:foo`
      // never reaches our components.a (the chip becomes a bare hyperlink).
      // Limit the exception to the two internal mention schemes.
      urlTransform={url => /^dorack-(node|runbook):/.test(url) ? url : defaultUrlTransform(url)}
      components={{
        h1: ({ children }) => <h1 className="md-h md-h1">{children}</h1>,
        h2: ({ children }) => <h2 className="md-h md-h2">{children}</h2>,
        h3: ({ children }) => <h3 className="md-h md-h3">{children}</h3>,
        h4: ({ children }) => <h4 className="md-h md-h4">{children}</h4>,
        p: ({ children }) => <p className="md-p">{children}</p>,
        ul: ({ children }) => <ul className="md-ul">{children}</ul>,
        // A code block between two steps starts a new list that counts on.
        ol: ({ children, start }) => <ol className="md-ol" start={start}>{children}</ol>,
        li: ({ node, children, className: incomingClass, ...props }: any) => {
          // remark-gfm renders GFM task items as a <li> containing a
          // disabled <input type="checkbox" checked={...}/>. Where that
          // input lives in the children tree depends on whether the
          // list is tight (input at top level) or loose (wrapped in a
          // <p>). Walking to find it covers both shapes; we don't rely
          // on any other signal (mdast's `checked` flag is dropped when
          // mdast → hast → React props happens).
          function findInput(kids: any): any | null {
            const arr = Array.isArray(kids) ? kids : [kids];
            for (const c of arr) {
              if (!c || typeof c !== "object") continue;
              if (c.type === "input") return c;
              const inner = c.props?.children;
              if (inner !== undefined) {
                const hit = findInput(inner);
                if (hit) return hit;
              }
            }
            return null;
          }
          const cb = findInput(children);
          if (cb) {
            const checked = Boolean(cb.props?.checked);
            const line: number | undefined = node?.position?.start?.line;
            const canToggle = Boolean(onToggleTask && line);
            // Drop the input wherever it sits (the rest of the tree —
            // <p>, inline marks, etc. — is preserved).
            function stripInput(kids: any): any {
              if (Array.isArray(kids)) return kids.map(stripInput).filter((c) => c !== null);
              if (kids && typeof kids === "object") {
                if (kids.type === "input") return null;
                if (kids.props?.children !== undefined) {
                  return { ...kids, props: { ...kids.props, children: stripInput(kids.props.children) } };
                }
              }
              return kids;
            }
            return (
              <li {...props} className="md-li-check">
                <button
                  type="button"
                  className={`md-check ${checked ? "md-check--on" : ""}`}
                  onClick={canToggle ? () => onToggleTask!(line!, !checked) : undefined}
                  disabled={!canToggle}
                  aria-checked={checked}
                  aria-labelledby={line ? "rb-task-" + line : undefined}
                  role="checkbox"
                >{checked ? "✓" : ""}</button>
                <span className="md-li-check-text" id={line ? "rb-task-" + line : undefined}>{stripInput(children)}</span>
              </li>
            );
          }
          return <li {...props} className="md-li">{children}</li>;
        },
        blockquote: ({ children }) => <blockquote className="md-quote">{children}</blockquote>,
        // rehype-highlight tags <code class="language-foo hljs"> inside <pre>;
        // we wrap with .md-pre so existing styling applies. ```mermaid blocks
        // route to MermaidBlock instead (lazy-loaded ~500KB runtime).
        pre: ({ children }: any) => {
          // Check if the inner code is a mermaid block — if so, hoist out of
          // the <pre> so MermaidBlock can render the diagram directly.
          const inner = Array.isArray(children) ? children[0] : children;
          const cls = inner?.props?.className ?? "";
          if (typeof cls === "string" && cls.split(/\s+/).includes("language-mermaid")) {
            const raw = inner?.props?.children;
            const text = Array.isArray(raw) ? raw.join("") : String(raw ?? "");
            return <MermaidBlock content={text} />;
          }
          // Pull out the `language-foo` token so the corner label reads the
          // language name (skip the noisy hljs/auto detection class).
          const langMatch = typeof cls === "string" ? cls.match(/language-([\w+#-]+)/) : null;
          const lang = langMatch ? langMatch[1] : "";
          return <CodeBlock lang={lang}>{children}</CodeBlock>;
        },
        code: ({ children, className }: any) => {
          // Fenced blocks get `language-foo` / `hljs` from rehype-highlight;
          // inline code has neither. .md-code (border + bg) would double-box
          // a fenced block (already inside .md-pre), so only apply inline
          // styling to true inline code.
          const isBlock = typeof className === "string" && (className.startsWith("language-") || className.includes("hljs"));
          if (isBlock) return <code className={className}>{children}</code>;
          return <code className="md-code">{children}</code>;
        },
        table: ({ children }) => <div className="rw-md-table"><table className="md-table">{children}</table></div>,
        img: ({ src, alt, width, height, ...rest }: any) => {
          // Two sizing paths, both via this override:
          //   1. HTML inline: `<img src="…" width="400">` — width comes
          //      through `rehype-raw` as a prop on this node directly.
          //   2. Markdown alt-extension: `![label|400](…)` — we peel a
          //      trailing `|<number>` off the alt and use it as width.
          //      The textual label still reads cleanly in editors that
          //      don't know the convention (they just see "label|400").
          let parsedAlt = alt ?? "";
          let parsedWidth: number | string | undefined = width;
          if (typeof parsedAlt === "string" && parsedWidth === undefined) {
            const m = parsedAlt.match(/^(.*)\|(\d+)$/);
            if (m) { parsedAlt = m[1]; parsedWidth = Number(m[2]); }
          }
          return (
            <img
              {...rest}
              src={resolveAttachmentUrl(src)}
              alt={parsedAlt}
              width={parsedWidth}
              height={height}
              className="md-img"
              loading="lazy"
            />
          );
        },
        a: ({ href, children }) => {
          if (typeof href === "string" && href.startsWith("dorack-node:")) {
            const id = href.slice("dorack-node:".length);
            const target = NODES[id];
            if (!target && archivedLabels?.has(id)) return <span className="md-mention">{archivedLabels.get(id)}</span>;
            if (!target) return <span className="md-mention">[[node:{id}]]</span>;
            return (
              <button className="md-mention md-mention--node" onClick={() => onNodeJump(id)} type="button">
                <span className="md-mention-kind">{target.kind}</span>
                <span className="md-mention-name">{target.name}</span>
              </button>
            );
          }
          if (typeof href === "string" && href.startsWith("dorack-runbook:")) {
            const id = href.slice("dorack-runbook:".length);
            const target = RUNBOOKS[id];
            if (!target) return <span className="md-mention">[[runbook:{id}]]</span>;
            return (
              <button className="md-mention md-mention--rb" onClick={() => onRunbookJump(id)} type="button">
                <RunbookKind />
                <span className="md-mention-name">{target.title}</span>
              </button>
            );
          }
          // Attachment links (relative `./<id>/<name>`) resolve to the
          // api route; external links keep their original href.
          const resolved = resolveAttachmentUrl(href);
          // External link — Notion-flavored inline pill: colored, lightly
          // underlined, with a trailing ↗ glyph + hostname hint on hover.
          let host = "";
          try { host = new URL(resolved || "").hostname.replace(/^www\./, ""); } catch {/* ignore */}
          return (
            <a className="md-link" href={resolved} target="_blank" rel="noreferrer noopener" title={host || undefined}>
              {children}
              <svg className="md-link-ext" width="11" height="11" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 2H2v10h10V9" />
                <path d="M8 2h4v4M12 2L7 7" />
              </svg>
            </a>
          );
        },
      }}
    >
      {preprocessMentions(md)}
    </ReactMarkdownLib>
  );
}
