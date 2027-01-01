// Every language has to say everything that English says: the same texts with the
// same values and tags, and the plural forms that the language needs. The app
// loads only the language that was chosen, so there is no English to fall back on.
//
//   node scripts/check-locales.mjs

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url), file = path => readFileSync(new URL(path, root), "utf8"), names = path => readdirSync(new URL(path, root));
const problems = [];
const same = (what, a, b) => { if (a.join() !== b.join()) problems.push(`${what}: ${a.join(", ")} / ${b.join(", ")}`); };

// ── The two lists of languages, and the files that go with them ──
const listed = path => {
  const found = [...file(path).match(/export const languages = \{(.*)\} as const;/)[1].matchAll(/(?:^|[ ,])([a-z]{2}(?:-[A-Za-z]+)?|"[\w-]+"): (?:\{ name: )?"([^"]+)"/g)];
  return found.map(([, code, name]) => code.replaceAll('"', "") + " " + name).sort();
};
const languages = listed("web/src/i18n/languages.ts"), codes = languages.map(line => line.split(" ")[0]);
same("The app and the server list other languages", languages, listed("api/src/lib/languages.ts"));
same("web/src/i18n/locales has other languages", codes, names("web/src/i18n/locales").sort());
same("api/src/notify/words has other languages", codes, names("api/src/notify/words").filter(name => name !== "index.ts").map(name => name.replace(".ts", "")).sort());

// ── The texts of the app ──
const flat = (texts, path = "") => Object.entries(texts).flatMap(([key, text]) => typeof text === "object" ? flat(text, path + key + ".") : [[path + key, text]]);
const read = code => new Map(flat(JSON.parse(file(`web/src/i18n/locales/${code}/common.json`))));
const en = read("en"), form = /_(zero|one|two|few|many|other)$/;
const counted = new Set([...en.keys()].filter(key => key.endsWith("_other")).map(key => key.replace(form, "")));
const marks = text => [...text.matchAll(/\{\{\s*([\w.]+)[^}]*\}\}|<\/?\w+\/?>/g)].map(([mark, value]) => value ? `{{${value}}}` : mark).sort();

for (const code of codes) {
  const texts = read(code), own = new Intl.PluralRules(code).resolvedOptions().pluralCategories, say = (key, what) => problems.push(`${code} ${key}: ${what}`);
  // None at all can have its own text in every language.
  const needs = base => en.has(base + "_zero") ? ["zero", ...own] : own;
  for (const [key, text] of en) {
    const base = key.replace(form, ""), plural = counted.has(base);
    if (!plural && !texts.has(key)) say(key, "missing");
    // A form can leave the number out: "one node", "no nodes".
    const wanted = marks(plural ? en.get(base + "_other") : text), forms = plural ? [base, ...needs(base).map(one => `${base}_${one}`)] : [key];
    for (const one of forms) if (texts.has(one)) {
      const got = marks(texts.get(one)), short = plural && !one.endsWith("_other") ? wanted.filter(mark => mark !== "{{count}}") : wanted;
      if (got.join() !== wanted.join() && got.join() !== short.join()) say(one, `has ${got.join(" ") || "no values"} instead of ${wanted.join(" ") || "none"}`);
    }
  }
  // Where a language has only one form, the key can go without its ending.
  for (const base of counted) if (!(own.length === 1 && texts.has(base))) for (const one of needs(base)) if (!texts.has(`${base}_${one}`)) say(`${base}_${one}`, "missing");
  for (const [key, text] of texts) {
    const base = key.replace(form, "");
    if (typeof text !== "string" || !text.trim()) say(key, "is empty");
    if (counted.has(base) ? key !== base && !needs(base).includes(key.match(form)[1]) : !en.has(key)) say(key, "is never used");
    else if (counted.has(key) && own.length > 1) say(key, "needs its plural forms");
  }
}

// ── The keys in the code ──
const used = (key, where) => { if (!en.has(key) && !counted.has(key)) problems.push(`${where} uses ${key}, which is not there`); };
for (const path of readdirSync(new URL("web/src", root), { recursive: true }).filter(path => /\.tsx?$/.test(path))) {
  const code = file("web/src/" + path.replaceAll("\\", "/"));
  for (const [, , key] of code.matchAll(/(?:\bt\(|i18nKey=)\s*(["'`])([\w.-]*\w)\1(?!\s*\+)/g)) used(key, path);
}
const schema = file("web/src/features/lab/node-detail-schema.ts"), fields = new Set();
for (const [, key] of schema.matchAll(/hint: "([\w.-]+)"/g)) fields.add("field.hint." + key);
for (const [, key] of schema.matchAll(/key: "(\w+)", [^}\n]*named: true/g)) fields.add("field.name." + key);
for (const [, values] of schema.matchAll(/values: \{([^}]+)\}/g)) for (const [, key] of values.matchAll(/: "(\w+)"/g)) fields.add("field.value." + key);
for (const key of fields) used(key, "node-detail-schema.ts");
for (const key of en.keys()) if (key.startsWith("field.") && !fields.has(key)) problems.push(`${key} is no longer in node-detail-schema.ts`);

// ── Runbook templates, which the server hands out in English ──
const { TEMPLATES } = await import(new URL("api/src/runbooks/templates.ts", root));
for (const { id, markdown } of TEMPLATES) if (markdown && en.get("runbook.templates." + id) !== markdown) problems.push(`en runbook.templates.${id} differs from api/src/runbooks/templates.ts`);

// ── Messages that go out. TypeScript checks that every part is there ──
// The file of zh-CN exports zhCN.
const words = await Promise.all(codes.map(async code => [code, (await import(new URL(`api/src/notify/words/${code}.ts`, root)))[code.replace("-", "")]]));
const reasons = words.find(([code]) => code === "en")[1].reasons;
for (const [code, { reasons: texts }] of words) for (const [name, text] of Object.entries(reasons))
  if (marks(texts[name]).join() !== marks(text).join()) problems.push(`${code} message ${name}: ${texts[name]}`);
// A report is read in the app and in a mail. An event and a cause are called the same in both.
for (const [code, { report }] of words) {
  const texts = read(code);
  for (const [name, text] of [...Object.entries(report.what).map(([key, text]) => ["what." + key, text]), ...Object.entries(report.causes).map(([key, text]) => ["cause.names." + key, text])])
    if (texts.get("monitoring." + name) !== text) problems.push(`${code} monitoring.${name}: ${texts.get("monitoring." + name)} / ${text}`);
}

if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} problem${problems.length > 1 ? "s" : ""}. See ${fileURLToPath(new URL("web/src/i18n/README.md", root))}`);
  process.exit(1);
}
console.log(`ok: ${en.size} texts, ${codes.length} languages`);
