import { describe, expect, it } from "vitest";
import {
  cursorCell,
  deleteForward,
  deleteWordBefore,
  deleteWordLeft,
  EMPTY_EDITOR,
  editField,
  expandPastes,
  fromText,
  insert,
  killToLineEnd,
  killToLineStart,
  layoutRows,
  lineEnd,
  lineStart,
  moveCursor,
  moveVertical,
  pasteLabel,
  shouldCollapse,
  wordLeft,
  wordRight,
} from "./input.ts";

const at = (value: string, cursor: number) => ({ value, cursor });

describe("editing", () => {
  it("moves and deletes by word like Claude Code's input box", () => {
    let state = fromText("fix the parsnasty er bug");
    state = wordLeft(wordLeft(state));
    expect(state.cursor).toBe(18);
    state = wordRight(state);
    expect(state.cursor).toBe(20);
    const kill = deleteWordBefore(state);
    expect(kill.state.value).toBe("fix the parsnasty  bug");
    expect(kill.killed).toBe("er");
    expect(deleteForward(kill.state).value).toBe("fix the parsnasty bug");
  });

  it("treats path separators as word boundaries for Alt+Backspace", () => {
    const kill = deleteWordLeft(fromText("src/parser/tokenizer.ts"));
    expect(kill.state.value).toBe("src/parser/tokenizer.");
  });

  it("kills to the line edges and removes a line break at the edge", () => {
    expect(killToLineEnd(at("ab\ncd", 1)).state.value).toBe("a\ncd");
    expect(killToLineEnd(at("ab\ncd", 2)).state.value).toBe("abcd");
    expect(killToLineStart(at("ab\ncd", 4)).state.value).toBe("ab\nd");
    expect(killToLineStart(at("ab\ncd", 3)).state.value).toBe("abcd");
  });

  it("jumps to the start and end of the current line", () => {
    expect(lineStart(at("one\ntwo", 6)).cursor).toBe(4);
    expect(lineEnd(at("one\ntwo", 1)).cursor).toBe(3);
  });

  it("normalises line endings and drops control characters on insert", () => {
    expect(insert(fromText(""), "a\r\nb\rc\u0007").value).toBe("a\nb\nc");
  });

  it("counts the cursor in code points", () => {
    expect(moveCursor(fromText("修复问题"), -2).cursor).toBe(2);
  });
});

describe("layout", () => {
  it("wraps at spaces and keeps the space at the end of the row", () => {
    const rows = layoutRows("alpha beta gamma", 11);
    expect(rows.map((row) => row.text)).toEqual(["alpha beta ", "gamma"]);
  });

  it("moves a word that does not fit to the next row", () => {
    expect(layoutRows("ab cdef", 5).map((row) => row.text)).toEqual(["ab ", "cdef"]);
  });

  it("starts a word wider than a row on the current row when that takes no extra rows", () => {
    expect(layoutRows("ab cdefgh", 5).map((row) => row.text)).toEqual(["ab cd", "efgh"]);
  });

  it("counts wide characters as two columns", () => {
    const rows = layoutRows("修复解析器的问题", 6);
    expect(rows.map((row) => row.text)).toEqual(["修复解", "析器的", "问题"]);
    expect(rows.map((row) => row.width)).toEqual([6, 6, 4]);
  });

  it("puts the cursor at the start of the next row at a soft wrap", () => {
    const value = "alpha beta gamma";
    const rows = layoutRows(value, 11);
    expect(cursorCell(rows, value, 11)).toEqual({ row: 1, col: 0 });
    expect(cursorCell(rows, value, value.length)).toEqual({ row: 1, col: 5 });
  });

  it("starts a row at every line break, including empty lines", () => {
    const value = "a\n\nb";
    const rows = layoutRows(value, 10);
    expect(rows.map((row) => row.text)).toEqual(["a", "", "b"]);
    expect(cursorCell(rows, value, 2)).toEqual({ row: 1, col: 0 });
  });

  it("moves up and down by row, keeping the column, and reports the edges", () => {
    const state = fromText("first line\nsecond line\nthird");
    const up = moveVertical(state, 40, -1);
    expect(up?.cursor).toBe("first line\n".length + 5);
    const top = up && moveVertical(up, 40, -1);
    expect(top?.cursor).toBe(5);
    expect(top && moveVertical(top, 40, -1)).toBeUndefined();
    expect(moveVertical(state, 40, 1)).toBeUndefined();
  });
});

describe("pasted text", () => {
  it("collapses pastes of four or more lines, or over the character limit", () => {
    expect(shouldCollapse("a\nb\nc")).toBe(false);
    expect(shouldCollapse("a\nb\nc\nd")).toBe(true);
    expect(shouldCollapse("x".repeat(800))).toBe(false);
    expect(shouldCollapse("x".repeat(1200))).toBe(true);
  });

  it("labels a paste by number and extra lines and expands it on send", () => {
    const label = pasteLabel(2, "a\nb\nc\nd");
    expect(label).toBe("[Pasted text #2 +3 lines]");
    expect(pasteLabel(3, "x".repeat(1200))).toBe("[Pasted text #3]");
    expect(expandPastes(`${label} why?`, [{ id: 2, text: "a\nb\nc\nd", label }])).toBe("a\nb\nc\nd why?");
  });
});

describe("editField", () => {
  it("types, moves and deletes like the input box", () => {
    let state = editField(EMPTY_EDITOR, "Rust 2024", {}) ?? EMPTY_EDITOR;
    expect(state).toEqual(at("Rust 2024", 9));
    state = editField(state, "", { leftArrow: true }) ?? state;
    state = editField(state, "", { leftArrow: true }) ?? state;
    for (let i = 0; i < 3; i++) state = editField(state, "", { backspace: true }) ?? state;
    expect(state).toEqual(at("Rust24", 4));
    expect(editField(state, "a", { ctrl: true })).toEqual(at("Rust24", 0));
    expect(editField(state, "e", { ctrl: true })).toEqual(at("Rust24", 6));
    expect(editField(at("one two", 7), "w", { ctrl: true })).toEqual(at("one ", 4));
    expect(editField(at("one two", 3), "k", { ctrl: true })).toEqual(at("one", 3));
    expect(editField(at("one two", 3), "u", { ctrl: true })).toEqual(at(" two", 0));
  });

  it("keeps the answer on one line and ignores keys that are not edits", () => {
    expect(editField(EMPTY_EDITOR, "a\nb\r\nc", {})).toEqual(at("a b c", 5));
    expect(editField(at("x", 1), "", {})).toBeUndefined();
    expect(editField(at("x", 1), "z", { ctrl: true })).toBeUndefined();
  });
});
