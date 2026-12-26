// The one place that reads and writes front matter. It is data: YAML, or JSON
// in files that others wrote. Any other format is refused, and the file counts
// as one that cannot be parsed.
import matter from "gray-matter";

const refuse = (): never => { throw new Error("front matter must be YAML"); };

// The options also turn off gray-matter's cache. It remembers a text that
// failed to parse, and would return it as a document without front matter.
export function readFrontMatter(text: string): { data: Record<string, unknown>; content: string } {
  return matter(text, { engines: { javascript: refuse } });
}

// The markdown goes in as it is. Given as a plain string, gray-matter would
// look for front matter in it as well, and drop what follows a line of dashes.
export function writeFrontMatter(markdown: string, data: Record<string, unknown>): string {
  return matter.stringify({ content: markdown }, data);
}
