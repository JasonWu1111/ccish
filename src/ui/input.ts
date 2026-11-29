import stringWidth from "string-width";
import tokens from "./style-tokens.json" with { type: "json" };

/** Line editor state; `cursor` counts code points. */
export interface EditorState {
  value: string;
  cursor: number;
  /** Display column kept across consecutive up/down moves. */
  goal?: number;
}

export const EMPTY_EDITOR: EditorState = { value: "", cursor: 0 };

/** Columns a tab takes in the input box. */
const TAB_WIDTH = 4;

function chars(value: string): string[] {
  return [...value];
}

export function charWidth(char: string): number {
  if (char === "\t") return TAB_WIDTH;
  return stringWidth(char);
}

/** Text as the input box shows it: tabs become spaces so columns stay predictable. */
export function displayText(text: string): string {
  return text.replace(/\t/gu, " ".repeat(TAB_WIDTH));
}

function edit(list: string[], cursor: number): EditorState {
  return { value: list.join(""), cursor };
}

export function fromText(value: string): EditorState {
  return { value, cursor: chars(value).length };
}

/** Inserts typed or pasted text; line endings become `\n` and other control characters are dropped. */
export function insert(state: EditorState, text: string): EditorState {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: dropping control characters is the point
  const clean = text.replace(/\r\n?/gu, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, "");
  if (!clean) return state;
  const list = chars(state.value);
  const added = chars(clean);
  list.splice(state.cursor, 0, ...added);
  return edit(list, state.cursor + added.length);
}

export function backspace(state: EditorState): EditorState {
  if (state.cursor === 0) return { ...state, goal: undefined };
  const list = chars(state.value);
  list.splice(state.cursor - 1, 1);
  return edit(list, state.cursor - 1);
}

/** Backspace right after a placeholder, such as `[Image #1]`, removes the whole placeholder. */
export function backspacePlaceholder(state: EditorState, labels: readonly string[]): EditorState | undefined {
  const list = chars(state.value);
  const before = list.slice(0, state.cursor).join("");
  const label = labels.find((candidate) => candidate !== "" && before.endsWith(candidate));
  if (!label) return undefined;
  const size = chars(label).length;
  list.splice(state.cursor - size, size);
  return edit(list, state.cursor - size);
}

export function deleteForward(state: EditorState): EditorState {
  const list = chars(state.value);
  if (state.cursor >= list.length) return { ...state, goal: undefined };
  list.splice(state.cursor, 1);
  return edit(list, state.cursor);
}

export function moveCursor(state: EditorState, delta: number): EditorState {
  const length = chars(state.value).length;
  return { value: state.value, cursor: Math.min(length, Math.max(0, state.cursor + delta)) };
}

export function toStart(state: EditorState): EditorState {
  return { value: state.value, cursor: 0 };
}

export function toEnd(state: EditorState): EditorState {
  return { value: state.value, cursor: chars(state.value).length };
}

function lineBounds(list: string[], cursor: number): { start: number; end: number } {
  let start = cursor;
  while (start > 0 && list[start - 1] !== "\n") start--;
  let end = cursor;
  while (end < list.length && list[end] !== "\n") end++;
  return { start, end };
}

/** Start of the current line (Ctrl+A, Home). */
export function lineStart(state: EditorState): EditorState {
  return { value: state.value, cursor: lineBounds(chars(state.value), state.cursor).start };
}

/** End of the current line (Ctrl+E, End). */
export function lineEnd(state: EditorState): EditorState {
  return { value: state.value, cursor: lineBounds(chars(state.value), state.cursor).end };
}

const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

function wordStartBefore(list: string[], cursor: number): number {
  let index = cursor;
  while (index > 0 && !isWordChar(list[index - 1])) index--;
  while (index > 0 && isWordChar(list[index - 1])) index--;
  return index;
}

/** Previous word start (Alt+←, Alt+B). */
export function wordLeft(state: EditorState): EditorState {
  return { value: state.value, cursor: wordStartBefore(chars(state.value), state.cursor) };
}

/** Next word end (Alt+→, Alt+F). */
export function wordRight(state: EditorState): EditorState {
  const list = chars(state.value);
  let index = state.cursor;
  while (index < list.length && !isWordChar(list[index])) index++;
  while (index < list.length && isWordChar(list[index])) index++;
  return { value: state.value, cursor: index };
}

/** An edit that removed text, kept so Ctrl+Y can put it back. */
export interface Kill {
  state: EditorState;
  killed: string;
}

function cut(state: EditorState, from: number, to: number): Kill {
  const list = chars(state.value);
  const killed = list.splice(from, to - from).join("");
  return { state: edit(list, from), killed };
}

/** Deletes the whitespace-delimited word before the cursor (Ctrl+W). */
export function deleteWordBefore(state: EditorState): Kill {
  const list = chars(state.value);
  let index = state.cursor;
  while (index > 0 && /\s/u.test(list[index - 1] ?? "")) index--;
  while (index > 0 && !/\s/u.test(list[index - 1] ?? "")) index--;
  return cut(state, index, state.cursor);
}

/** Deletes back to the previous word start (Alt+Backspace). */
export function deleteWordLeft(state: EditorState): Kill {
  return cut(state, wordStartBefore(chars(state.value), state.cursor), state.cursor);
}

/** Deletes to the end of the line, or the line break when already there (Ctrl+K). */
export function killToLineEnd(state: EditorState): Kill {
  const list = chars(state.value);
  const { end } = lineBounds(list, state.cursor);
  return cut(state, state.cursor, end === state.cursor && end < list.length ? end + 1 : end);
}

/** Deletes to the start of the line, or the line break when already there (Ctrl+U). */
export function killToLineStart(state: EditorState): Kill {
  const list = chars(state.value);
  const { start } = lineBounds(list, state.cursor);
  return cut(state, start === state.cursor && start > 0 ? start - 1 : start, state.cursor);
}

/** A trailing backslash before Enter becomes a newline instead of sending. */
export function continuesLine(state: EditorState): EditorState | undefined {
  const list = chars(state.value);
  if (state.cursor === 0 || list[state.cursor - 1] !== "\\") return undefined;
  list.splice(state.cursor - 1, 1, "\n");
  return edit(list, state.cursor);
}

/** The keys a one-line field reads, as Ink reports them. */
export interface FieldKey {
  leftArrow?: boolean;
  rightArrow?: boolean;
  home?: boolean;
  end?: boolean;
  backspace?: boolean;
  delete?: boolean;
  ctrl?: boolean;
  meta?: boolean;
}

/**
 * One key in a one-line field, such as a question card's typed answer: moving, deleting and typing as in
 * the input box, with line breaks typed or pasted becoming spaces. `undefined` when the key is not an edit.
 */
export function editField(state: EditorState, input: string, key: FieldKey): EditorState | undefined {
  const word = key.meta || key.ctrl;
  if (key.leftArrow) return word ? wordLeft(state) : moveCursor(state, -1);
  if (key.rightArrow) return word ? wordRight(state) : moveCursor(state, 1);
  if (key.home || (key.ctrl && input === "a")) return toStart(state);
  if (key.end || (key.ctrl && input === "e")) return toEnd(state);
  if (key.meta && input === "b") return wordLeft(state);
  if (key.meta && input === "f") return wordRight(state);
  if (key.ctrl && input === "b") return moveCursor(state, -1);
  if (key.ctrl && input === "f") return moveCursor(state, 1);
  if (key.backspace && key.meta) return deleteWordLeft(state).state;
  if (key.backspace || (key.ctrl && input === "h")) return backspace(state);
  if (key.delete || (key.ctrl && input === "d")) return deleteForward(state);
  if (key.ctrl && input === "w") return deleteWordBefore(state).state;
  if (key.ctrl && input === "k") return cut(state, state.cursor, chars(state.value).length).state;
  if (key.ctrl && input === "u") return cut(state, 0, state.cursor).state;
  if (key.ctrl || key.meta || !input) return undefined;
  return insert(state, input.replace(/\r\n?|\n/gu, " "));
}

/** The `/name` being typed, if the input is a bare slash command so far. */
export function commandQuery(value: string): string | undefined {
  const match = /^\/(\S*)$/u.exec(value);
  return match ? (match[1] ?? "") : undefined;
}

// ---------------------------------------------------------------- layout

/** One screen row of the input; offsets are code points into the value, `end` exclusive. */
export interface EditorRow {
  start: number;
  end: number;
  text: string;
  width: number;
}

/**
 * Splits one line into rows of at most `width` columns, breaking at spaces like word wrapping
 * with kept whitespace: a word that does not fit moves to the next row, and only a word wider than
 * a whole row is broken inside.
 */
function wrapLine(list: string[], from: number, to: number, width: number): EditorRow[] {
  const rows: EditorRow[] = [];
  let rowStart = from;
  let rowWidth = 0;
  const close = (at: number) => {
    rows.push({ start: rowStart, end: at, text: list.slice(rowStart, at).join(""), width: rowWidth });
    rowStart = at;
    rowWidth = 0;
  };
  let index = from;
  while (index < to) {
    if (list[index] === " ") {
      if (rowWidth >= width) close(index);
      rowWidth += 1;
      index++;
      continue;
    }
    let wordEnd = index;
    let wordWidth = 0;
    while (wordEnd < to && list[wordEnd] !== " ") wordWidth += charWidth(list[wordEnd++] ?? "");
    if (rowWidth + wordWidth <= width) {
      rowWidth += wordWidth;
    } else if (wordWidth <= width) {
      if (rowWidth > 0) close(index);
      rowWidth = wordWidth;
    } else {
      const remaining = width - rowWidth;
      const breaksHere = 1 + Math.floor((wordWidth - remaining - 1) / width);
      const breaksNext = Math.floor((wordWidth - 1) / width);
      if (rowWidth > 0 && breaksNext < breaksHere) close(index);
      for (let at = index; at < wordEnd; at++) {
        const w = charWidth(list[at] ?? "");
        if (rowWidth + w > width) close(at);
        rowWidth += w;
      }
    }
    index = wordEnd;
  }
  close(to);
  return rows;
}

/** Rows the value occupies at `width` columns; every line break starts a new row. */
export function layoutRows(value: string, width: number): EditorRow[] {
  const list = chars(value);
  const rows: EditorRow[] = [];
  let lineStartAt = 0;
  for (let index = 0; index <= list.length; index++) {
    if (index === list.length || list[index] === "\n") {
      rows.push(...wrapLine(list, lineStartAt, index, Math.max(1, width)));
      lineStartAt = index + 1;
    }
  }
  return rows;
}

/** Row and display column of the cursor; at a soft wrap it sits at the start of the next row. */
export function cursorCell(rows: readonly EditorRow[], value: string, cursor: number): { row: number; col: number } {
  const list = chars(value);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as EditorRow;
    const next = rows[r + 1];
    const softWrap = next !== undefined && next.start === row.end;
    if (cursor < row.start || cursor > row.end) continue;
    if (cursor === row.end && softWrap) continue;
    let col = 0;
    for (let at = row.start; at < cursor; at++) col += charWidth(list[at] ?? "");
    return { row: r, col };
  }
  const last = rows.length - 1;
  return { row: Math.max(0, last), col: rows[last]?.width ?? 0 };
}

/** Moves the cursor one row up or down at `width` columns; `undefined` when already on the first or last row. */
export function moveVertical(state: EditorState, width: number, delta: -1 | 1): EditorState | undefined {
  const rows = layoutRows(state.value, width);
  const { row, col } = cursorCell(rows, state.value, state.cursor);
  const target = rows[row + delta];
  if (!target) return undefined;
  const goal = state.goal ?? col;
  const list = chars(state.value);
  let at = target.start;
  let used = 0;
  while (at < target.end) {
    const w = charWidth(list[at] ?? "");
    if (used + w > goal) break;
    used += w;
    at++;
  }
  // A soft-wrapped row ends where the next begins; stop before that boundary so the cursor stays on this row.
  const next = rows[row + delta + 1];
  if (at === target.end && next && next.start === target.end && at > target.start) at--;
  return { value: state.value, cursor: at, goal };
}

// ---------------------------------------------------------------- pasted text

/** Pastes this long are shown as a placeholder and sent in full. */
const COLLAPSE_LINES = tokens.input.collapsePasteLines;
const COLLAPSE_CHARS = tokens.input.collapsePasteChars;

export interface PastedText {
  id: number;
  text: string;
  label: string;
}

export function normalizePaste(text: string): string {
  return text.replace(/\r\n?/gu, "\n");
}

export function shouldCollapse(text: string): boolean {
  return text.split("\n").length >= COLLAPSE_LINES || [...text].length > COLLAPSE_CHARS;
}

export function pasteLabel(id: number, text: string): string {
  const extra = text.split("\n").length - 1;
  return extra > 0 ? `[Pasted text #${id} +${extra} lines]` : `[Pasted text #${id}]`;
}

/** Replaces placeholders still present in `value` with the text they stand for. */
export function expandPastes(value: string, pastes: readonly PastedText[]): string {
  let out = value;
  for (const paste of pastes) out = out.split(paste.label).join(paste.text);
  return out;
}
