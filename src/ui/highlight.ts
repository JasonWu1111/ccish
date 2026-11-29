import { extname } from "node:path";
import hljs from "highlight.js";
import type { Style } from "./ansi.ts";
import tokens from "./style-tokens.json" with { type: "json" };

export interface Segment {
  text: string;
  style: Style;
}

type Palette = "markdown" | "diff";

const EXTENSIONS: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".swift": "swift",
  ".rb": "ruby",
  ".sh": "bash",
  ".zsh": "bash",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "ini",
  ".css": "css",
  ".html": "xml",
  ".md": "markdown",
  ".sql": "sql",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
};

export function languageForPath(path: string): string | undefined {
  return EXTENSIONS[extname(path).toLowerCase()];
}

const ENTITIES: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&#x27;": "'",
  "&#39;": "'",
};

function decode(text: string): string {
  return text.replace(/&(lt|gt|amp|quot|#x27|#39);/gu, (entity) => ENTITIES[entity] ?? entity);
}

/** Splits highlight.js HTML into text runs with the stack of scopes each run sits in. */
function parse(html: string): { text: string; scopes: string[] }[] {
  const runs: { text: string; scopes: string[] }[] = [];
  const stack: string[] = [];
  const pattern = /<span class="([^"]*)">|<\/span>|([^<]+)/gu;
  for (const match of html.matchAll(pattern)) {
    if (match[1] !== undefined) stack.push(match[1].replace(/hljs-/gu, ""));
    else if (match[0] === "</span>") stack.pop();
    else if (match[2] !== undefined) runs.push({ text: decode(match[2]), scopes: [...stack] });
  }
  return runs;
}

const STORAGE = new Set(["function", "class", "interface", "type", "enum", "const", "let", "var", "def", "fn", "func"]);
const syntax = tokens.color["diff.syntax"];
const code = tokens.color["markdown.codeBlockSyntax"];

function has(scopes: string[], ...names: string[]): boolean {
  return scopes.some((scope) => scope.split(/\s+/u).some((part) => names.includes(part.replace(/_$/u, ""))));
}

function markdownStyle(text: string, scopes: string[]): Style {
  if (has(scopes, "comment")) return { dim: true };
  if (has(scopes, "string", "regexp", "template-string")) return { fg: code.string };
  if (has(scopes, "number")) return { fg: code.number };
  if (has(scopes, "function") || (has(scopes, "title") && !has(scopes, "class"))) return { fg: code.function };
  if (has(scopes, "keyword", "built_in", "literal", "meta")) return { fg: code.keyword };
  if (has(scopes, "type", "attr", "property", "params", "variable", "class", "title")) {
    return text.trim() === "" || /^[\s(),:;]+$/u.test(text) ? {} : { fg: code.typeOrProperty };
  }
  return {};
}

function diffStyle(text: string, scopes: string[]): Style {
  if (has(scopes, "comment")) return { fg: "#75715e" };
  if (has(scopes, "string", "regexp", "template-string")) return { fg: "#e6db74" };
  if (has(scopes, "number", "literal")) return { fg: "#ae81ff" };
  if (has(scopes, "keyword")) return { fg: STORAGE.has(text.trim()) ? syntax.storage : syntax.keyword };
  if (has(scopes, "params")) return { fg: /^[\s(),:;]+$/u.test(text) ? syntax.punctuation : syntax.name };
  if (has(scopes, "title", "type", "built_in", "class", "function")) return { fg: syntax.name };
  return { fg: syntax.plain };
}

/** Highlights `source` and returns one list of styled segments per line. */
export function highlightLines(source: string, language: string | undefined, palette: Palette): Segment[][] {
  const plain: Style = palette === "diff" ? { fg: syntax.plain } : {};
  const known = language && hljs.getLanguage(language) ? language : undefined;
  const runs = known
    ? parse(hljs.highlight(source, { language: known, ignoreIllegals: true }).value)
    : [{ text: source, scopes: [] }];
  const lines: Segment[][] = [[]];
  for (const run of runs) {
    const style = known
      ? palette === "diff"
        ? diffStyle(run.text, run.scopes)
        : markdownStyle(run.text, run.scopes)
      : plain;
    const parts = run.text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines.at(-1)?.push({ text: part, style });
    });
  }
  return lines;
}
