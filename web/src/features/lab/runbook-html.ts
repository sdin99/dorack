// The HTML a runbook may hold. An editor, whoever can push to its repository,
// or an AI may have written it, and an administrator opens it. So it is text
// and pictures only: nothing that runs, and nothing that lies over the app.

const TAGS = new Set(("a abbr address article aside audio b bdi bdo blockquote br caption center cite code col colgroup dd del details dfn div dl dt em "
  + "figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img input ins kbd li main mark ol p picture pre q rp rt ruby s samp section small source span "
  + "strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var video wbr").split(" "));
/** What is in these is no text to read either. Of any other tag, the text stays. */
const WHOLE = new Set("embed frameset head iframe math noembed noframes noscript object option plaintext script select style svg template textarea title xmp".split(" "));

const EVERY = new Set(["align", "ariaDescribedBy", "ariaHidden", "ariaLabel", "dataFootnoteBackref", "dataFootnoteRef", "dir", "height", "lang", "title", "vAlign", "width"]);
const SOME = new Map(Object.entries({
  a: "href", audio: "controls loop muted src", blockquote: "cite", col: "span", colgroup: "span", del: "cite dateTime", details: "open", font: "color",
  img: "alt src", ins: "cite dateTime", li: "value", ol: "reversed start type", q: "cite", source: "media src srcSet type",
  table: "border cellPadding cellSpacing", td: "colSpan rowSpan", th: "abbr colSpan rowSpan scope", time: "dateTime", ul: "type", video: "controls loop muted poster src",
}).map(([tag, names]) => [tag, new Set(names.split(" "))]));
/** The names that Markdown itself gives. */
const CLASS = /^(contains-task-list|data-footnote-backref|footnotes|language-[\w+#.-]+|md-admonition[\w-]*|sr-only|task-list-item)$/;
const STYLE = new Set(("background background-color border color font-size font-style font-weight height line-height margin margin-bottom margin-left margin-right margin-top "
  + "max-height max-width min-width padding padding-bottom padding-left padding-right padding-top text-align text-decoration vertical-align white-space width").split(" "));
/** Colours, sizes and words. No address, and no size below zero. */
const VALUE = /^(rgba?\(|hsla?\(|[a-z]-(?=[a-z])|[#\w\s.,%)])+$/i;

function look(style: unknown) {
  return String(style ?? "").split(";").map(one => one.split(":")).filter(([name, value, ...more]) =>
    !more.length && value && STYLE.has(name.trim().toLowerCase()) && VALUE.test(value.trim())).map(([name, value]) => `${name.trim()}: ${value.trim()}`).join("; ");
}

function attributes(tag: string, given: Record<string, any>) {
  const kept: Record<string, any> = {};
  for (const [name, value] of Object.entries(given)) if (EVERY.has(name) || SOME.get(tag)?.has(name)) kept[name] = value;
  const names = (Array.isArray(given.className) ? given.className : []).filter(one => CLASS.test(String(one))), style = look(given.style);
  if (names.length) kept.className = names;
  if (style) kept.style = style;
  // Footnotes point at each other. Any other id could be one of the app.
  if (/^user-content-/.test(String(given.id))) kept.id = given.id;
  if (tag === "input") Object.assign(kept, { type: "checkbox", checked: !!given.checked, disabled: true });
  return kept;
}

function clean(children: any[]): any[] {
  return children.flatMap(node => {
    if (node.type === "text") return [node];
    if (node.type !== "element" || WHOLE.has(node.tagName)) return [];
    if (node.tagName === "input" && node.properties?.type !== "checkbox") return [];
    node.children = clean(node.children);
    if (!TAGS.has(node.tagName)) return node.children;
    node.properties = attributes(node.tagName, node.properties ?? {});
    return [node];
  });
}
/** After raw HTML has become elements, and before anything adds its own. */
export const rehypeSafe = () => (tree: any) => { tree.children = clean(tree.children); };
