import xterm from "@xterm/headless";

const { Terminal } = xterm;
export type HeadlessTerminal = InstanceType<typeof Terminal>;
type Cell = NonNullable<
  ReturnType<NonNullable<ReturnType<HeadlessTerminal["buffer"]["active"]["getLine"]>>["getCell"]>
>;

export function createTerminal(cols: number, rows: number): HeadlessTerminal {
  return new Terminal({ cols, rows, allowProposedApi: true, scrollback: 20000 });
}

export function writeAsync(term: HeadlessTerminal, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, resolve));
}

export interface CellStyle {
  fg?: string;
  bg?: string;
  bold?: true;
  dim?: true;
  italic?: true;
  underline?: true;
  inverse?: true;
  strike?: true;
}

function hex(value: number): string {
  return `#${value.toString(16).padStart(6, "0")}`;
}

function fgOf(cell: Cell): string | undefined {
  if (cell.isFgRGB()) return hex(cell.getFgColor());
  if (cell.isFgPalette()) return `p${cell.getFgColor()}`;
  return undefined;
}

function bgOf(cell: Cell): string | undefined {
  if (cell.isBgRGB()) return hex(cell.getBgColor());
  if (cell.isBgPalette()) return `p${cell.getBgColor()}`;
  return undefined;
}

export function cellStyle(cell: Cell): CellStyle {
  const style: CellStyle = {};
  const fg = fgOf(cell);
  const bg = bgOf(cell);
  if (fg) style.fg = fg;
  if (bg) style.bg = bg;
  if (cell.isBold()) style.bold = true;
  if (cell.isDim()) style.dim = true;
  if (cell.isItalic()) style.italic = true;
  if (cell.isUnderline()) style.underline = true;
  if (cell.isInverse()) style.inverse = true;
  if (cell.isStrikethrough()) style.strike = true;
  return style;
}

export function styleKey(style: CellStyle): string {
  const parts: string[] = [];
  if (style.fg) parts.push(`fg=${style.fg}`);
  if (style.bg) parts.push(`bg=${style.bg}`);
  if (style.bold) parts.push("b");
  if (style.dim) parts.push("dim");
  if (style.italic) parts.push("i");
  if (style.underline) parts.push("u");
  if (style.inverse) parts.push("rev");
  if (style.strike) parts.push("s");
  return parts.join(" ");
}

export interface Run {
  /** Column of the first cell in the run. */
  col: number;
  /** Display width in terminal columns. */
  width: number;
  text: string;
  style: CellStyle;
}

export interface GridLine {
  index: number;
  text: string;
  runs: Run[];
}

export function lineRuns(term: HeadlessTerminal, index: number): Run[] {
  const line = term.buffer.active.getLine(index);
  if (!line) return [];
  const runs: Run[] = [];
  let current: Run | undefined;
  let currentKey = "";
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x);
    if (!cell || cell.getWidth() === 0) continue;
    const chars = cell.getChars() || " ";
    const style = cellStyle(cell);
    const key = styleKey(style);
    if (current && key === currentKey) {
      current.text += chars;
      current.width += cell.getWidth();
    } else {
      current = { col: x, width: cell.getWidth(), text: chars, style };
      currentKey = key;
      runs.push(current);
    }
  }
  const last = runs.at(-1);
  if (last && styleKey(last.style) === "") {
    const trimmed = last.text.replace(/\s+$/u, "");
    last.width -= last.text.length - trimmed.length;
    last.text = trimmed;
    if (last.text === "") runs.pop();
  }
  return runs;
}

/** Every line of the buffer, scrollback included. */
export function bufferLines(term: HeadlessTerminal): GridLine[] {
  const buffer = term.buffer.active;
  const lines: GridLine[] = [];
  for (let i = 0; i < buffer.length; i++) {
    const text = buffer.getLine(i)?.translateToString(true) ?? "";
    lines.push({ index: i, text, runs: lineRuns(term, i) });
  }
  while (lines.length > 0 && lines.at(-1)?.text === "") lines.pop();
  return lines;
}

export interface CursorState {
  /** Buffer line index, scrollback included, matching `GridLine.index`. */
  row: number;
  col: number;
  visible: boolean;
}

/** Where the terminal cursor is and whether the program shows it (DECTCEM). */
export function cursorOf(term: HeadlessTerminal): CursorState {
  const buffer = term.buffer.active;
  const core = (term as unknown as { _core?: { coreService?: { isCursorHidden?: boolean } } })._core;
  return {
    row: buffer.baseY + buffer.cursorY,
    col: buffer.cursorX,
    visible: core?.coreService?.isCursorHidden !== true,
  };
}

export function formatCursor(cursor: CursorState): string {
  return `cursor: line ${cursor.row}, col ${cursor.col}, ${cursor.visible ? "visible" : "hidden"}`;
}

export function viewportText(term: HeadlessTerminal): string {
  const buffer = term.buffer.active;
  const out: string[] = [];
  for (let i = buffer.viewportY; i < buffer.viewportY + term.rows; i++) {
    out.push(buffer.getLine(i)?.translateToString(true) ?? "");
  }
  return out.join("\n");
}

/** Joins same-style runs that are separated only by default-style whitespace. */
function mergeAcrossSpaces(runs: Run[]): Run[] {
  const merged: Run[] = [];
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i] as Run;
    const last = merged.at(-1);
    const lastKey = last ? styleKey(last.style) : "";
    if (last && lastKey === styleKey(run.style) && last.col + last.width === run.col) {
      last.text += run.text;
      last.width += run.width;
      continue;
    }
    const next = runs[i + 1];
    if (
      last &&
      next &&
      lastKey !== "" &&
      styleKey(run.style) === "" &&
      run.text.trim() === "" &&
      styleKey(next.style) === lastKey
    ) {
      last.text += run.text + next.text;
      last.width += run.width + next.width;
      i += 1;
      continue;
    }
    merged.push({ ...run });
  }
  return merged;
}

/** Text with non-default runs wrapped as ⟦style⟧text⟦/⟧. */
export function formatRuns(input: Run[]): string {
  const runs = mergeAcrossSpaces(input);
  let out = "";
  let col = 0;
  for (const run of runs) {
    if (run.col > col) out += " ".repeat(run.col - col);
    const key = styleKey(run.style);
    out += key ? `⟦${key}⟧${run.text}⟦/⟧` : run.text;
    col = run.col + run.width;
  }
  return out;
}
