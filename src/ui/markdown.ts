import { marked, type Token, type Tokens } from "marked";
import wrapAnsi from "wrap-ansi";
import { expandTabs, paint, type Style, stripAnsi, visibleWidth, wrapStyled } from "./ansi.ts";
import { highlightLines } from "./highlight.ts";
import tokens from "./style-tokens.json" with { type: "json" };

const color = tokens.color;
const glyph = tokens.glyph;
const tableTokens = tokens.markdown.table;

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&#39;": "'" };
const decode = (text: string) => text.replace(/&(lt|gt|amp|quot|#39);/gu, (e) => ENTITIES[e] ?? e);

function merge(base: Style, extra: Style): Style {
  return { ...base, ...extra };
}

interface InlineOptions {
  /** `<br>` becomes a line break, as inside table cells. */
  breaks?: boolean;
}

function inline(list: Token[] | undefined, style: Style, options: InlineOptions = {}): string {
  if (!list) return "";
  return list
    .map((token) => {
      switch (token.type) {
        case "strong":
          return inline((token as Tokens.Strong).tokens, merge(style, { bold: true }), options);
        case "em":
          return inline((token as Tokens.Em).tokens, merge(style, { italic: true }), options);
        case "del":
          // Shown with its tildes, as Claude Code does.
          return paint(decode(token.raw), style);
        case "codespan":
          return paint(decode((token as Tokens.Codespan).text), merge(style, { fg: color["markdown.inlineCode"] }));
        case "link": {
          const link = token as Tokens.Link;
          const text = inline(link.tokens, style, options);
          // A link to a local file (a `file://` URL or an absolute path, possibly with `:line`) shows its
          // text only, as a terminal hyperlink to the file.
          const file = localFile(link.href);
          if (file && text) return hyperlink(file, text);
          const url = paint(link.href, merge(style, { underline: true }));
          return !text || stripAnsi(text) === link.href
            ? url
            : `${text}${paint(" (", style)}${url}${paint(")", style)}`;
        }
        case "image":
          return paint(`[${(token as Tokens.Image).text || "image"}]`, style);
        case "br":
          return "\n";
        case "escape":
          return paint(decode((token as Tokens.Escape).text), style);
        case "checkbox":
          return paint(token.raw, style);
        case "text": {
          const text = token as Tokens.Text;
          return text.tokens ? inline(text.tokens, style, options) : paint(decode(text.text), style);
        }
        case "html": {
          const html = (token as Tokens.HTML).text;
          if (options.breaks && /^<br\s*\/?>$/iu.test(html.trim())) return "\n";
          return paint(html, style);
        }
        default:
          return "raw" in token ? paint(decode(String(token.raw)), style) : "";
      }
    })
    .join("");
}

/** The `file://` URL of a link to a local file, without a trailing `:line[:column]`. */
function localFile(href: string): string | undefined {
  const path = href.startsWith("file://") ? href.slice("file://".length) : href.startsWith("/") ? href : undefined;
  if (path === undefined) return undefined;
  return `file://${encodeURI(decodeURI(path.replace(/:\d+(?::\d+)?$/u, "")))}`;
}

/** OSC 8: terminals that support it make `text` open `url`; others show the text alone. */
function hyperlink(url: string, text: string): string {
  return `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;
}

/** Word wrapping that keeps whitespace; a word wider than the line is broken. */
function wrap(text: string, width: number): string[] {
  return wrapAnsi(text, Math.max(width, 1), { hard: true, trim: false }).split("\n");
}

function hanging(lines: string[], first: string, rest: string): string[] {
  return lines.map((line, index) => (index === 0 ? first : rest) + line);
}

function letters(n: number): string {
  let out = "";
  let value = n;
  while (value > 0) {
    value -= 1;
    out = String.fromCharCode(97 + (value % 26)) + out;
    value = Math.floor(value / 26);
  }
  return out;
}

function roman(n: number): string {
  const numerals: [number, string][] = [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let out = "";
  let value = n;
  for (const [amount, text] of numerals) {
    while (value >= amount) {
      out += text;
      value -= amount;
    }
  }
  return out;
}

/** Ordered list numbers by nesting depth: 1. → a. → i. → 1. … */
function listNumber(depth: number, n: number): string {
  const style = depth % 3;
  if (style === 1) return letters(n);
  if (style === 2) return roman(n);
  return String(n);
}

function renderList(list: Tokens.List, width: number, style: Style, depth: number): string[] {
  const start = typeof list.start === "number" ? list.start : 1;
  const out: string[] = [];
  list.items.forEach((item, index) => {
    const marker = list.ordered ? `${listNumber(depth, start + index)}. ` : "- ";
    const indent = " ".repeat(visibleWidth(marker));
    const [first, ...others] = item.tokens;
    // A task item keeps its `[ ]` / `[x]` text, as Claude Code shows it.
    const checkbox = first?.type === "checkbox" ? first.raw : "";
    const content = checkbox ? others : item.tokens;
    // The box goes in front of the first line, so the text is laid out narrower by its width; later lines
    // and nested lists keep the item's indent, as Claude Code shows them.
    const boxWidth = visibleWidth(checkbox);
    const body = blocks(content, width - indent.length - boxWidth, style, { tight: true, depth: depth + 1 });
    const lines = checkbox ? [`${paint(checkbox, style)}${body[0] ?? ""}`, ...body.slice(1)] : body;
    out.push(...hanging(lines.length > 0 ? lines : [""], marker, indent));
  });
  return out;
}

// ---------------------------------------------------------------- tables

type Align = "left" | "center" | "right";

function alignCell(text: string, width: number, align: Align): string {
  const gap = Math.max(0, width - visibleWidth(text));
  const left = align === "center" ? Math.floor(gap / 2) : align === "right" ? gap : 0;
  return `${" ".repeat(left)}${text}${" ".repeat(gap - left)}`;
}

function cellLines(text: string): string[] {
  return text.split("\n");
}

function naturalWidth(text: string): number {
  return Math.max(0, ...cellLines(text).map(visibleWidth));
}

/** Caps the widest columns at one level so the total fits; columns under the cap keep their width. */
function fitColumns(natural: number[], room: number): number[] | undefined {
  if (room < natural.length) return undefined;
  const total = (level: number) => natural.reduce((sum, w) => sum + Math.min(w, level), 0);
  let low = 1;
  let high = Math.max(1, ...natural);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (total(mid) <= room) low = mid;
    else high = mid - 1;
  }
  const widths = natural.map((w) => Math.max(1, Math.min(w, low)));
  let spare = room - widths.reduce((sum, w) => sum + w, 0);
  for (let c = 0; c < widths.length && spare > 0; c++) {
    if ((natural[c] ?? 0) > (widths[c] ?? 0)) {
      widths[c] = (widths[c] ?? 0) + 1;
      spare--;
    }
  }
  return widths;
}

function wrapCell(text: string, width: number): string[] {
  return cellLines(text).flatMap((line) => (line === "" ? [""] : wrap(line, width)));
}

function boxTable(header: string[], rows: string[][], aligns: Align[], width: number): string[] | undefined {
  const columns = header.length;
  const natural = Array.from({ length: columns }, (_, c) =>
    Math.max(naturalWidth(header[c] ?? ""), ...rows.map((row) => naturalWidth(row[c] ?? ""))),
  );
  const borders = 3 * columns + 1;
  const maxWidth = width - tableTokens.rightMargin;
  const fits = natural.reduce((sum, w) => sum + w, borders) <= maxWidth;
  const widths = fits ? natural : fitColumns(natural, maxWidth - borders);
  if (!widths) return undefined;
  const h = glyph.table.h;
  const rule = (left: string, mid: string, right: string) =>
    left + widths.map((w) => h.repeat(w + 2)).join(mid) + right;
  const renderRow = (cells: string[], alignFor: (c: number) => Align): string[] | undefined => {
    const wrapped = widths.map((w, c) => wrapCell(cells[c] ?? "", w));
    const height = Math.max(1, ...wrapped.map((lines) => lines.length));
    if (height > tableTokens.maxRowLines) return undefined;
    const out: string[] = [];
    for (let line = 0; line < height; line++) {
      const parts = wrapped.map((lines, c) => {
        const offset = Math.floor((height - lines.length) / 2);
        return ` ${alignCell(lines[line - offset] ?? "", widths[c] ?? 0, alignFor(c))} `;
      });
      out.push(`${glyph.table.v}${parts.join(glyph.table.v)}${glyph.table.v}`);
    }
    return out;
  };
  const head = renderRow(header, () => "center");
  if (!head) return undefined;
  const out = [rule(glyph.table.tl, glyph.table.tm, glyph.table.tr), ...head];
  for (const row of rows) {
    const body = renderRow(row, (c) => aligns[c] ?? "left");
    if (!body) return undefined;
    out.push(rule(glyph.table.ml, glyph.table.mm, glyph.table.mr), ...body);
  }
  out.push(rule(glyph.table.bl, glyph.table.bm, glyph.table.br));
  return out;
}

/** One `Header: value` line per cell, rows separated by a rule; used when the boxed table would not fit. */
function recordTable(header: string[], rows: string[][], width: number): string[] {
  const out: string[] = [];
  const wrapWidth = width - tableTokens.recordWrapInset;
  rows.forEach((row, index) => {
    if (index > 0) out.push(glyph.ruleSolid.repeat(Math.min(tableTokens.recordRuleWidth, width)));
    header.forEach((name, c) => {
      const label = paint(`${stripAnsi(name)}:`, { bold: true });
      const value = (row[c] ?? "").replace(/\n/gu, " ");
      const lines = wrap(`${label} ${value}`, wrapWidth).map((line) => line.trimEnd());
      const labelOnly = stripAnsi(lines[0] ?? "").trim() === `${stripAnsi(name)}:`;
      out.push(lines[0] ?? "", ...lines.slice(1).map((line) => (labelOnly ? line : `  ${line}`)));
    });
  });
  return out;
}

function renderTable(token: Tokens.Table, width: number, style: Style): string[] {
  const header = token.header.map((cell) => inline(cell.tokens, style, { breaks: true }));
  const rows = token.rows.map((row) => row.map((cell) => inline(cell.tokens, style, { breaks: true })));
  const aligns = token.align.map((align): Align => align ?? "left");
  return boxTable(header, rows, aligns, width) ?? recordTable(header, rows, width);
}

// ---------------------------------------------------------------- blocks

function renderCode(token: Tokens.Code, width: number): string[] {
  const language = token.lang?.split(/\s+/u)[0];
  const lines = language
    ? highlightLines(token.text, language, "markdown").map((line) =>
        line.map((segment) => paint(segment.text, segment.style)).join(""),
      )
    : token.text.split("\n").map((line) => paint(line, { fg: color["markdown.inlineCode"] }));
  return lines.flatMap((line) =>
    visibleWidth(line) <= width
      ? [line]
      : wrapAnsi(line, Math.max(width, 1), { hard: true, trim: false, wordWrap: false }).split("\n"),
  );
}

interface BlockOptions {
  tight?: boolean;
  depth?: number;
}

/** One rendered block; `gap` is true when a blank line separates it from the block before. */
export interface MarkdownBlock {
  lines: string[];
  gap: boolean;
}

function renderToken(token: Token, width: number, style: Style, depth: number): string[] {
  switch (token.type) {
    case "space":
      return [];
    case "heading":
      return wrap(inline((token as Tokens.Heading).tokens, merge(style, { bold: true })), width);
    case "paragraph":
      return wrap(inline((token as Tokens.Paragraph).tokens, style), width);
    case "text": {
      const text = token as Tokens.Text;
      return wrap(text.tokens ? inline(text.tokens, style) : paint(decode(text.text), style), width);
    }
    case "list":
      return renderList(token as Tokens.List, width, style, depth);
    case "table":
      return renderTable(token as Tokens.Table, width, style);
    case "code":
      return renderCode(token as Tokens.Code, width);
    case "blockquote": {
      const inner = blocks((token as Tokens.Blockquote).tokens, width - 2, merge(style, { italic: true }), { depth });
      const bar = paint(glyph.blockquoteBar, { dim: true });
      return inner.map((line) => (line === "" ? bar : `${bar} ${line}`));
    }
    case "hr":
      return [paint("---", style)];
    case "html":
      return wrap(paint((token as Tokens.HTML).text.trimEnd(), style), width);
    default:
      return "raw" in token && String(token.raw).trim() ? wrap(paint(String(token.raw).trimEnd(), style), width) : [];
  }
}

/** Blocks in source order; blank lines appear only where the source has them. */
function blockList(list: Token[], width: number, style: Style, depth: number): MarkdownBlock[] {
  const out: MarkdownBlock[] = [];
  let blank = false;
  for (const token of list) {
    if (token.type === "space") {
      blank = true;
      continue;
    }
    const lines = renderToken(token, width, style, depth);
    if (lines.length === 0) continue;
    out.push({ lines, gap: out.length > 0 && blank });
    blank = false;
  }
  return out;
}

function blocks(list: Token[], width: number, style: Style, options: BlockOptions = {}): string[] {
  const depth = options.depth ?? 0;
  return blockList(list, width, style, depth).flatMap((block) =>
    block.gap && !options.tight ? ["", ...block.lines] : block.lines,
  );
}

/** Inline Markdown only (bold, italics, code, links), as user messages show it. */
export function renderInlineMarkdown(text: string, style: Style = {}): string {
  return inline(marked.Lexer.lexInline(text), style);
}

/** Word wrapping that keeps whitespace, shared by messages and table cells. */
export function wrapText(text: string, width: number): string[] {
  return wrap(text, width);
}

/** Deeply nested blocks in a very narrow width can still overflow; those rows are broken at the width. */
function fitWidth(lines: string[], width: number): string[] {
  return lines.flatMap((line) => wrapStyled(line, Math.max(width, 1)));
}

/** Renders Markdown to terminal lines no wider than `width` columns. */
export function renderMarkdown(source: string, width: number, style: Style = {}): string[] {
  return fitWidth(blocks(marked.lexer(expandTabs(source)), width, style), width);
}

/** Top-level blocks rendered one by one, so finished blocks of a streaming message can be printed early. */
export function renderMarkdownBlocks(source: string, width: number, style: Style = {}): MarkdownBlock[] {
  return blockList(marked.lexer(expandTabs(source)), width, style, 0).map((block) => ({
    ...block,
    lines: fitWidth(block.lines, width),
  }));
}
