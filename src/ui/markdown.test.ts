import { describe, expect, it } from "vitest";
import { stripAnsi, visibleWidth } from "./ansi.ts";
import { renderDiff } from "./diff.ts";
import { renderMarkdown } from "./markdown.ts";

const plain = (lines: string[]) => lines.map(stripAnsi);

describe("renderMarkdown", () => {
  it("drops heading markers and keeps list markers", () => {
    expect(plain(renderMarkdown("## Title\n\n- a\n- b\n\n1. x\n2. y", 60))).toEqual([
      "Title",
      "",
      "- a",
      "- b",
      "",
      "1. x",
      "2. y",
    ]);
  });

  it("draws tables with a separator between every two rows and a centred header", () => {
    const lines = plain(renderMarkdown("| k | v |\n|---|---|\n| a | 1 |\n| bb | 22 |", 60));
    expect(lines).toEqual([
      "┌────┬────┐",
      "│ k  │ v  │",
      "├────┼────┤",
      "│ a  │ 1  │",
      "├────┼────┤",
      "│ bb │ 22 │",
      "└────┴────┘",
    ]);
  });

  it("colours inline code and drops the backticks", () => {
    const [line] = renderMarkdown("use `npm`", 60);
    expect(stripAnsi(line ?? "")).toBe("use npm");
    expect(line).toContain("38;2;177;185;249");
  });

  it("renders block quotes with a dim bar and italic text", () => {
    const [line] = renderMarkdown("> quiet", 60);
    expect(stripAnsi(line ?? "")).toBe("▎ quiet");
    expect(line).toContain("\x1b[2m▎");
    expect(line).toContain("\x1b[3m");
  });

  it("renders code blocks without fences and with palette colours", () => {
    const lines = renderMarkdown("```ts\nconst a = 1;\n```", 60);
    expect(plain(lines)).toEqual(["const a = 1;"]);
    expect(["\x1b[3", "\x1b[9"].some((prefix) => lines.join("").includes(prefix))).toBe(true);
  });

  it("wraps paragraphs to the width", () => {
    expect(renderMarkdown("word ".repeat(30).trim(), 20).every((line) => stripAnsi(line).length <= 20)).toBe(true);
  });
});

describe("tables (measured against Claude Code)", () => {
  const long =
    "把源代码切分成 token 序列，处理字符串转义、数字字面量、注释和 UTF-8 BOM，并在遇到非法字符时报告精确的行号与列号";
  const table = `| 名称 | 说明 | 状态 |\n|---|---|---|\n| tokenizer | ${long} | 已完成 |\n| parser | 递归下降 | 进行中 |`;

  it("caps the widest column and wraps its cells so the table fills the width", () => {
    const lines = plain(renderMarkdown(table, 62));
    expect(lines.map((line) => visibleWidth(line))).toEqual(Array(lines.length).fill(60));
    expect(lines.slice(3, 7)).toEqual([
      "│           │ 把源代码切分成 token 序列，处理字符 │        │",
      "│ tokenizer │ 串转义、数字字面量、注释和 UTF-8    │ 已完成 │",
      "│           │ BOM，并在遇到非法字符时报告精确的行 │        │",
      "│           │ 号与列号                            │        │",
    ]);
  });

  it("lists rows as `Header: value` records when a row would need more than four lines", () => {
    const lines = plain(renderMarkdown(table, 48));
    expect(lines).toEqual([
      "名称: tokenizer",
      "说明: 把源代码切分成 token",
      "  序列，处理字符串转义、数字字面量、注释和",
      "  UTF-8",
      "  BOM，并在遇到非法字符时报告精确的行号与列号",
      "状态: 已完成",
      "─".repeat(40),
      "名称: parser",
      "说明: 递归下降",
      "状态: 进行中",
    ]);
    expect(renderMarkdown(table, 48)[0]).toContain("\x1b[1m名称:");
  });

  it("aligns body cells as the delimiter row says and always centres the header", () => {
    const lines = plain(renderMarkdown("| aaaa | bbbb | cccc |\n|:--|:-:|--:|\n| x | y | z |", 60));
    expect(lines[1]).toBe("│ aaaa │ bbbb │ cccc │");
    expect(lines[3]).toBe("│ x    │  y   │    z │");
  });

  it("unescapes pipes and keeps empty cells", () => {
    const lines = plain(renderMarkdown("| a | b |\n|---|---|\n| x \\| y |  |", 60));
    expect(lines[3]).toBe("│ x | y │   │");
  });
});

describe("inline and block details (measured against Claude Code)", () => {
  it("shows links as text followed by the underlined address", () => {
    const [line] = renderMarkdown("see [docs](https://example.com/docs)", 60);
    expect(stripAnsi(line ?? "")).toBe("see docs (https://example.com/docs)");
    expect(line).toContain("\x1b[4mhttps://example.com/docs");
  });

  it("shows links to local files by their text, as a hyperlink without the line number", () => {
    for (const href of ["file:///repo/src/a.ts", "/repo/src/a.ts:12"]) {
      const [line] = renderMarkdown(`see [a.ts](${href})`, 60);
      expect(stripAnsi(line ?? "")).toBe("see a.ts");
      expect(line).toContain("\x1b]8;;file:///repo/src/a.ts\x1b\\");
    }
  });

  it("keeps strikethrough tildes, task boxes and thematic breaks as typed", () => {
    expect(plain(renderMarkdown("a ~~b~~ c", 60))).toEqual(["a ~~b~~ c"]);
    expect(plain(renderMarkdown("- [ ] todo\n- [x] done", 60))).toEqual(["- [ ] todo", "- [x] done"]);
    expect(plain(renderMarkdown("a\n\n---\n\nb", 60))).toEqual(["a", "", "---", "", "b"]);
  });

  it("numbers nested ordered lists 1. → a. → i.", () => {
    const source = "1. one\n   1. two\n      1. three\n         1. four";
    expect(plain(renderMarkdown(source, 60))).toEqual(["1. one", "   a. two", "      i. three", "         1. four"]);
  });

  it("separates blocks with a blank line only where the source has one", () => {
    expect(plain(renderMarkdown("1. a\n- b", 60))).toEqual(["1. a", "- b"]);
    expect(plain(renderMarkdown("para\n\n- b", 60))).toEqual(["para", "", "- b"]);
  });

  it("colours a code block without a language like inline code", () => {
    const [line] = renderMarkdown("```\nplain code\n```", 60);
    expect(line).toContain("38;2;177;185;249");
  });

  it("wraps long code lines instead of letting them run past the width", () => {
    const lines = renderMarkdown(`\`\`\`\n${"x".repeat(50)}\n\`\`\``, 20);
    expect(lines.length).toBe(3);
    expect(lines.every((line) => stripAnsi(line).length <= 20)).toBe(true);
  });
});

describe("renderDiff", () => {
  it("sizes the line-number gutter to the largest number plus one", () => {
    const old = Array.from({ length: 12 }, (_, i) => `l${i + 1}`).join("\n");
    const next = old.replace("l10", "changed");
    const rows = plain(renderDiff("a.txt", old, next, 1, { width: 60 }));
    expect(rows.some((row) => row.startsWith("      10 -l10"))).toBe(true);
    expect(rows.some((row) => row.startsWith("      10 +changed"))).toBe(true);
    expect(rows.some((row) => row.startsWith("       7  l7"))).toBe(true);
  });

  it("shows only three context lines around a change", () => {
    const old = Array.from({ length: 20 }, (_, i) => `l${i + 1}`).join("\n");
    const rows = plain(renderDiff("a.txt", old, old.replace("l10", "x"), 1, { width: 60 }));
    expect(rows.length).toBe(3 + 2 + 3);
  });

  it("highlights the changed words of a modified line", () => {
    const rows = renderDiff("a.txt", "one two three\n", "one TWO three\n", 1, { width: 60 });
    expect(rows.join("")).toContain("48;2;4;71;0");
    expect(rows.join("")).toContain("48;2;92;2;0");
  });

  it("dims a declined diff and skips word highlights", () => {
    const rows = renderDiff("a.txt", "one two\n", "one TWO\n", 1, { width: 60, declined: true });
    expect(rows.join("")).not.toContain("48;2;4;71;0");
    expect(rows.join("")).toContain("\x1b[2;");
  });
});
