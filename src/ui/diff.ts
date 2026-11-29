import { diffArrays, diffWordsWithSpace } from "diff";
import { expandTabs, paint, type Style, withBackground, wrapStyled } from "./ansi.ts";
import { highlightLines, languageForPath, type Segment } from "./highlight.ts";
import tokens from "./style-tokens.json" with { type: "json" };

const color = tokens.color;
const CONTEXT_LINES = 3;

type RowType = "context" | "added" | "removed";

interface Row {
  type: RowType;
  /** Line number shown in the gutter: the new line for context and additions, the old line for removals. */
  number: number;
  /** Index into the old or new highlighted lines. */
  index: number;
  /** Character ranges changed within the line, for word-level highlighting. */
  changes: [number, number][];
}

function lines(text: string | null): string[] {
  if (text === null || text === "") return [];
  const split = expandTabs(text.replace(/\r\n/gu, "\n")).split("\n");
  if (split.at(-1) === "") split.pop();
  return split;
}

export interface DiffStats {
  added: number;
  removed: number;
}

export function diffStats(oldText: string | null, newText: string): DiffStats {
  let added = 0;
  let removed = 0;
  for (const part of diffArrays(lines(oldText), lines(newText))) {
    if (part.added) added += part.value.length;
    else if (part.removed) removed += part.value.length;
  }
  return { added, removed };
}

function wordRanges(oldLine: string, newLine: string): { removed: [number, number][]; added: [number, number][] } {
  const removed: [number, number][] = [];
  const added: [number, number][] = [];
  let oldOffset = 0;
  let newOffset = 0;
  for (const part of diffWordsWithSpace(oldLine, newLine)) {
    const length = part.value.length;
    if (part.added) {
      if (part.value.trim()) added.push([newOffset, newOffset + length]);
      newOffset += length;
    } else if (part.removed) {
      if (part.value.trim()) removed.push([oldOffset, oldOffset + length]);
      oldOffset += length;
    } else {
      oldOffset += length;
      newOffset += length;
    }
  }
  return { removed, added };
}

function buildRows(oldLines: string[], newLines: string[], startLine: number): Row[] {
  const rows: Row[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  const parts = diffArrays(oldLines, newLines);
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p];
    if (!part) continue;
    if (part.removed) {
      const next = parts[p + 1];
      const paired = next?.added && next.value.length === part.value.length ? next : undefined;
      part.value.forEach((line, i) => {
        const ranges = paired ? wordRanges(line, paired.value[i] ?? "") : undefined;
        rows.push({ type: "removed", number: startLine + oldIndex, index: oldIndex, changes: ranges?.removed ?? [] });
        oldIndex++;
      });
      if (paired) {
        paired.value.forEach((line, i) => {
          const ranges = wordRanges(part.value[i] ?? "", line);
          rows.push({ type: "added", number: startLine + newIndex, index: newIndex, changes: ranges.added });
          newIndex++;
        });
        p++;
      }
    } else if (part.added) {
      for (const _ of part.value) {
        rows.push({ type: "added", number: startLine + newIndex, index: newIndex, changes: [] });
        newIndex++;
      }
    } else {
      for (const _ of part.value) {
        rows.push({ type: "context", number: startLine + newIndex, index: newIndex, changes: [] });
        oldIndex++;
        newIndex++;
      }
    }
  }
  return rows;
}

/** Keeps changed rows and up to three context rows around each change; `null` marks a gap. */
function visible(rows: Row[]): (Row | null)[] {
  const keep = rows.map(() => false);
  rows.forEach((row, i) => {
    if (row.type === "context") return;
    for (let j = Math.max(0, i - CONTEXT_LINES); j <= Math.min(rows.length - 1, i + CONTEXT_LINES); j++) keep[j] = true;
  });
  const out: (Row | null)[] = [];
  rows.forEach((row, i) => {
    if (keep[i]) out.push(row);
    else if (out.length > 0 && out.at(-1) !== null && keep.slice(i).some(Boolean)) out.push(null);
  });
  return out;
}

function overlay(segments: Segment[], ranges: [number, number][], bg: string): Segment[] {
  if (ranges.length === 0) return segments;
  const out: Segment[] = [];
  let offset = 0;
  for (const segment of segments) {
    const length = segment.text.length;
    const cuts = new Set([0, length]);
    for (const [from, to] of ranges) {
      if (from > offset && from < offset + length) cuts.add(from - offset);
      if (to > offset && to < offset + length) cuts.add(to - offset);
    }
    const sorted = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i++) {
      const from = sorted[i] ?? 0;
      const to = sorted[i + 1] ?? length;
      const position = offset + from;
      const marked = ranges.some(([a, b]) => position >= a && position < b);
      out.push({ text: segment.text.slice(from, to), style: marked ? { ...segment.style, bg } : segment.style });
    }
    offset += length;
  }
  return out;
}

export interface DiffRenderOptions {
  width: number;
  /** Renders a declined change: everything dim, no word-level highlight. */
  declined?: boolean;
  /** Columns before the line number; tool results use the spec's diff indent, permission previews none. */
  indent?: number;
}

/** Diff rows in the Claude Code layout, each already indented and styled. */
export function renderDiff(
  path: string,
  oldText: string | null,
  newText: string,
  startLine: number | undefined,
  options: DiffRenderOptions,
): string[] {
  const oldLines = lines(oldText);
  const newLines = lines(newText);
  const language = languageForPath(path);
  const oldHighlighted = highlightLines(oldLines.join("\n"), language, "diff");
  const newHighlighted = highlightLines(newLines.join("\n"), language, "diff");
  const rows = visible(buildRows(oldLines, newLines, startLine ?? 1));
  const numbers = rows.flatMap((row) => (row ? [row.number] : []));
  const gutterWidth = String(Math.max(1, ...numbers)).length + 1;
  const dim = options.declined === true;
  const indent = " ".repeat(options.indent ?? tokens.layout.diffIndent);

  return rows.map((row) => {
    if (!row) return `${indent}${paint("…", { dim: true })}`;
    const number = String(row.number).padStart(gutterWidth);
    const source = row.type === "removed" ? oldHighlighted[row.index] : newHighlighted[row.index];
    const segments = source ?? [];
    if (row.type === "context") {
      const body = segments.map((s) => paint(s.text, { ...s.style, ...(dim ? { dim: true } : {}) })).join("");
      const line = `${paint(`${number} `, { dim: true })} ${body}`;
      return wrapStyled(line, options.width - indent.length, " ".repeat(gutterWidth + 1))
        .map((part) => `${indent}${part}`)
        .join("\n");
    }
    const added = row.type === "added";
    const bg = added ? color["diff.added.bg"] : color["diff.removed.bg"];
    const wordBg = added ? color["diff.added.wordBg"] : color["diff.removed.wordBg"];
    const gutterStyle: Style = { fg: added ? color["diff.added.gutter"] : color["diff.removed.gutter"], bg, dim };
    const withWords = dim ? segments : overlay(segments, row.changes, wordBg);
    const body = withWords
      .map((s) => paint(s.text, { ...s.style, bg: s.style.bg ?? bg, ...(dim ? { dim: true } : {}) }))
      .join("");
    const line = `${paint(`${number} ${added ? "+" : "-"}`, gutterStyle)}${body}`;
    const room = options.width - indent.length;
    return wrapStyled(line, room, " ".repeat(gutterWidth + 1))
      .map((part) => `${indent}${withBackground(part, bg, room)}`)
      .join("\n");
  });
}
