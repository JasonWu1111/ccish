import { describe, expect, it } from "vitest";
import type { ToolItem } from "../core/transcript.ts";
import { stripAnsi, visibleWidth } from "./ansi.ts";
import {
  assistantParts,
  formatAge,
  joinParts,
  questionCardView,
  renderAnswers,
  renderAssistant,
  renderFooter,
  renderHeader,
  renderInput,
  renderMentionMenu,
  renderPermission,
  renderPlan,
  renderQuestionCard,
  renderQueued,
  renderReads,
  renderSessionPicker,
  renderShell,
  renderTool,
  renderTurnEnd,
  renderUser,
  renderWorking,
} from "./render.ts";

const CONNECTOR = "  ⎿  ";
const context = { cwd: "/workspace", width: 80, agentName: "Antigravity", tick: 0 };
const fg = (hex: string) => {
  const value = Number.parseInt(hex.slice(1), 16);
  return `38;2;${(value >> 16) & 255};${(value >> 8) & 255};${value & 255}`;
};
const plain = (text: string) => stripAnsi(text).split("\n");

function tool(overrides: Partial<ToolItem>): ToolItem {
  return {
    kind: "tool",
    id: "t1",
    title: "",
    toolKind: "other",
    status: "completed",
    content: [],
    locations: [],
    rejected: false,
    interrupted: false,
    ...overrides,
  };
}

describe("renderUser", () => {
  it("starts with the prompt glyph and fills every line with the message background", () => {
    const text = renderUser("第一行\n第二行", 40);
    expect(plain(text)[0]?.startsWith("❯ 第一行")).toBe(true);
    expect(plain(text)[1]?.startsWith("  第二行")).toBe(true);
    for (const line of plain(text)) expect(visibleWidth(line)).toBe(40);
    expect(text).toContain("48;2;55;55;55");
  });
});

describe("renderAssistant", () => {
  it("puts the bullet at column 0 and the body from column 2", () => {
    const lines = plain(renderAssistant("hello\n\n- a\n- b", 60));
    expect(lines).toEqual(["⏺ hello", "", "  - a", "  - b"]);
  });
});

describe("renderTool", () => {
  it("shows a completed edit as Update(path) with the change count and indented diff rows", () => {
    const item = tool({
      toolKind: "edit",
      locations: [{ path: "/workspace/src/app.ts" }],
      content: [{ type: "diff", path: "/workspace/src/app.ts", oldText: "a\nb\n", newText: "a\nx\nb\n", startLine: 1 }],
    });
    const lines = plain(renderTool(item, context, { awaiting: false }));
    expect(lines[0]).toBe("⏺ Update(src/app.ts)");
    expect(lines[1]).toBe(`${CONNECTOR}Added 1 line`);
    expect(lines[2]?.startsWith("      1  a")).toBe(true);
    expect(lines[3]?.startsWith("      2 +x")).toBe(true);
  });

  it("folds command output after three lines", () => {
    const output = Array.from({ length: 60 }, (_, i) => String(i + 1)).join("\n");
    const item = tool({
      toolKind: "execute",
      summary: { label: "Bash", argument: "seq 1 60", exitCode: 0 },
      content: [{ type: "text", text: output }],
    });
    expect(plain(renderTool(item, context, { awaiting: false }))).toEqual([
      "⏺ Bash(seq 1 60)",
      `${CONNECTOR}1`,
      "     2",
      "     3",
      "     … +57 lines (ctrl+o to expand)",
    ]);
  });

  it("shows the full output when expanded", () => {
    const item = tool({
      toolKind: "execute",
      summary: { label: "Bash", argument: "seq" },
      content: [{ type: "text", text: "1\n2\n3\n4\n5" }],
    });
    expect(plain(renderTool(item, context, { awaiting: false, expanded: true })).at(-1)).toBe("     5");
  });

  it("marks a call waiting for permission and colours its dot as pending", () => {
    const item = tool({ toolKind: "edit", status: "pending", locations: [{ path: "/workspace/a.ts" }] });
    const text = renderTool(item, context, { awaiting: true });
    expect(plain(text)).toEqual(["⏺ Update(a.ts)", `${CONNECTOR}Waiting…`]);
    expect(text).toContain(fg("#999999"));
  });

  it("colours a rejected call's dot and says it was rejected", () => {
    const item = tool({
      toolKind: "execute",
      status: "failed",
      rejected: true,
      summary: { label: "Bash", argument: "ls" },
    });
    const text = renderTool(item, context, { awaiting: false });
    expect(plain(text)).toEqual(["⏺ Bash(ls)", `${CONNECTOR}Rejected`]);
    expect(text).toContain(fg("#ff6b80"));
  });
});

describe("renderReads", () => {
  it("summarises read and search calls on one line at column 2", () => {
    const items = [
      tool({ id: "a", toolKind: "read" }),
      tool({ id: "b", toolKind: "read" }),
      tool({ id: "c", toolKind: "search" }),
    ];
    expect(stripAnsi(renderReads(items))).toBe("  Read 2 files, searched for 1 pattern (ctrl+o to expand)");
  });
});

describe("renderTurnEnd", () => {
  it("prints the elapsed time and clock for a finished turn", () => {
    const block = {
      kind: "turn_end" as const,
      key: "k",
      item: {
        kind: "turn_end" as const,
        id: "turn-1",
        stopReason: "end_turn" as const,
        elapsedMs: 12_400,
        at: Date.UTC(2026, 0, 1, 15, 4),
      },
    };
    expect(stripAnsi(renderTurnEnd(block, context))).toMatch(/^✻ \S+ for 12s · done \d{1,2}:04 (AM|PM)$/u);
  });

  it("prints the interruption line for a cancelled turn", () => {
    const block = {
      kind: "turn_end" as const,
      key: "k",
      item: { kind: "turn_end" as const, id: "turn-2", stopReason: "cancelled" as const, elapsedMs: 0, at: 0 },
    };
    expect(stripAnsi(renderTurnEnd(block, context))).toBe(
      `${CONNECTOR}Interrupted · What should Antigravity do instead?`,
    );
  });
});

describe("renderPermission", () => {
  it("lays out an edit request like the measured panel", () => {
    const item = tool({
      toolKind: "edit",
      status: "pending",
      locations: [{ path: "/workspace/src/app.ts" }],
      content: [{ type: "diff", path: "/workspace/src/app.ts", oldText: "a\n", newText: "a\nb\n", startLine: 1 }],
    });
    const options = [
      { id: "allow", name: "Allow", kind: "allow_once" as const },
      { id: "deny", name: "Deny", kind: "reject_once" as const },
    ];
    const lines = plain(renderPermission(item, options, 0, context));
    expect(lines[0]).toBe("─".repeat(80));
    expect(lines.slice(1, 3)).toEqual([" Edit file", " src/app.ts"]);
    expect(lines[3]).toBe("╌".repeat(80));
    expect(lines.slice(-4)).toEqual([
      " Do you want to make this edit to app.ts?",
      " ❯ 1. Yes",
      "   2. No",
      " Esc to cancel",
    ]);
  });
});

describe("renderFooter", () => {
  it("shows the mode label in its colour and the model on the right", () => {
    const text = renderFooter({ mode: "acceptEdits", canCycle: true, working: false, right: "Gemini" }, 60);
    expect(stripAnsi(text).startsWith("  ⏵⏵ accept edits on (shift+tab to cycle)")).toBe(true);
    expect(stripAnsi(text).trimEnd().endsWith("Gemini")).toBe(true);
    expect(text).toContain(fg("#af87ff"));
  });

  it("adds the interrupt hint while a turn runs", () => {
    expect(stripAnsi(renderFooter({ mode: "manual", canCycle: true, working: true }, 60))).toContain(
      "· esc to interrupt",
    );
  });
});

describe("renderWorking", () => {
  it("animates the spinner frames forward and back", () => {
    const frames = Array.from(
      { length: 10 },
      (_, tick) => stripAnsi(renderWorking({ seed: "s", elapsedMs: 0, outputChars: 0, thinking: false }, tick))[0],
    );
    expect(frames.join("")).toBe("·✢✳✶✻✽✻✶✳✢");
  });

  it("adds elapsed time, tokens and the thinking marker after a second", () => {
    const text = stripAnsi(renderWorking({ seed: "s", elapsedMs: 3200, outputChars: 300, thinking: true }, 0));
    expect(text).toMatch(/^· \S+… \(3s · ↓ 100 tokens · thinking\)$/u);
  });
});

describe("renderPlan", () => {
  it("hangs the first task off the connector and styles each status", () => {
    const text = renderPlan([
      { content: "one", status: "completed" },
      { content: "two", status: "in_progress" },
      { content: "three", status: "pending" },
    ]);
    expect(plain(text)).toEqual([`${CONNECTOR}✔ one`, "     ◼ two", "     ◻ three"]);
    expect(text).toContain(fg("#d77757"));
    expect(text).toContain(fg("#4eba65"));
  });
});

describe("renderInput", () => {
  const view = { value: "", cursor: 0, placeholder: "Message Antigravity", busy: false };

  it("places the terminal cursor after the prompt and shows the placeholder when empty", () => {
    const input = renderInput(view, 40);
    expect(plain(input.text)).toEqual(["─".repeat(40), "❯ Message Antigravity", "─".repeat(40)]);
    expect(input.cursor).toEqual({ row: 1, col: 2 });
    expect(input.text).not.toContain("\x1b[7m");
  });

  it("wraps long text with a two-column hang and follows the cursor onto the wrapped row", () => {
    const value = "alpha beta gamma delta epsilon";
    const input = renderInput({ ...view, value, cursor: value.length }, 20);
    expect(plain(input.text).slice(1, -1)).toEqual(["❯ alpha beta gamma ", "  delta epsilon"]);
    expect(input.cursor).toEqual({ row: 2, col: 15 });
  });

  it("scrolls long input inside the box so the cursor row stays visible", () => {
    const value = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n");
    const atEnd = renderInput({ ...view, value, cursor: [...value].length, maxRows: 4 }, 40);
    expect(plain(atEnd.text).slice(1, -1)).toEqual(["  line 8", "  line 9", "  line 10", "  line 11"]);
    expect(atEnd.cursor).toEqual({ row: 4, col: 9 });
    const atStart = renderInput({ ...view, value, cursor: 0, maxRows: 4 }, 40);
    expect(plain(atStart.text).slice(1, -1)).toEqual(["❯ line 0", "  line 1", "  line 2", "  line 3"]);
    expect(atStart.cursor).toEqual({ row: 1, col: 2 });
  });

  it("dims the prompt while busy and shows no placeholder unless given one", () => {
    const { placeholder: _placeholder, ...noPlaceholder } = view;
    const input = renderInput({ ...noPlaceholder, busy: true }, 40);
    expect(plain(input.text)[1]).toBe("❯ ");
    expect(input.text).toContain(fg("#999999"));
  });

  it("labels the top rule while browsing history", () => {
    const top = plain(renderInput({ ...view, value: "hi", cursor: 2, ruleLabel: "History 1/3" }, 40).text)[0];
    expect(top).toBe(`─── History 1/3 ${"─".repeat(24)}`);
  });

  it("colours the rules and prompt in shell mode", () => {
    const input = renderInput({ ...view, value: "ls", cursor: 2, shell: true }, 40);
    expect(plain(input.text)[1]).toBe("! ls");
    expect(input.text).toContain(fg("#fd5db1"));
    expect(input.cursor).toEqual({ row: 1, col: 4 });
  });
});

describe("renderQueued", () => {
  it("dims queued messages on the message background and hints how to send them now", () => {
    const text = renderQueued(
      [
        { kind: "prompt", text: "second" },
        { kind: "shell", text: "ls" },
      ],
      40,
    );
    expect(plain(text).map((line) => line.trimEnd())).toEqual([
      "❯ second",
      "",
      "! ls",
      `${CONNECTOR}Queued · ctrl+x ctrl+s to send now`,
    ]);
    expect(text).toContain("48;2;55;55;55");
    expect(text).toContain(fg("#999999"));
  });
});

describe("renderUser inline Markdown", () => {
  it("colours inline code, drops the markers and wraps at spaces", () => {
    const text = renderUser("run `npm test` now please", 20);
    expect(plain(text).map((line) => line.trimEnd())).toEqual(["❯ run npm test now", "  please"]);
    expect(text).toContain(fg("#b1b9f9"));
  });
});

describe("renderShell", () => {
  const block = {
    kind: "shell" as const,
    key: "s",
    command: "ls",
    status: "done" as const,
    output: "a\nb\n",
    exitCode: 0,
  };

  it("shows the command on its own background and the output under the connector", () => {
    const text = renderShell(block, 40);
    expect(plain(text).map((line) => line.trimEnd())).toEqual(["! ls", `${CONNECTOR}a`, "     b"]);
    expect(text).toContain("48;2;65;60;65");
    expect(text).toContain(fg("#fd5db1"));
  });

  it("colours the output of a failed command and names an empty result", () => {
    expect(renderShell({ ...block, output: "boom", exitCode: 3 }, 40)).toContain(fg("#ff6b80"));
    expect(plain(renderShell({ ...block, output: "" }, 40))[1]).toBe(`${CONNECTOR}(Bash completed with no output)`);
    expect(plain(renderShell({ ...block, status: "running", output: "" }, 40))[1]).toBe(`${CONNECTOR}Running…`);
  });
});

describe("tool output safety", () => {
  it("strips escape sequences, resolves carriage returns and wraps long lines at the result column", () => {
    const item = tool({
      toolKind: "execute",
      summary: { label: "Bash", argument: "build" },
      content: [{ type: "text", text: `\x1b[32mok\x1b[0m\n10%\r100%\n${"x".repeat(100)}` }],
    });
    const lines = plain(renderTool(item, context, { awaiting: false, expanded: true }));
    expect(lines.slice(1, 3)).toEqual([`${CONNECTOR}ok`, "     100%"]);
    expect(lines.every((line) => visibleWidth(line) <= 80)).toBe(true);
  });

  it("shortens a tall permission preview so the question and options stay on screen", () => {
    const newText = Array.from({ length: 80 }, (_, i) => `line ${i}`).join("\n");
    const item = tool({
      toolKind: "edit",
      status: "pending",
      locations: [{ path: "/workspace/a.ts" }],
      content: [{ type: "diff", path: "/workspace/a.ts", oldText: "", newText, startLine: 1 }],
    });
    const options = [
      { id: "allow", name: "Allow", kind: "allow_once" as const },
      { id: "deny", name: "Deny", kind: "reject_once" as const },
    ];
    const lines = plain(renderPermission(item, options, 0, { ...context, rows: 30 }));
    expect(lines.length).toBeLessThanOrEqual(30);
    expect(lines.some((line) => /… \+\d+ lines/u.test(line))).toBe(true);
    expect(lines.at(-1)).toBe(" Esc to cancel");
  });
});

describe("assistantParts", () => {
  it("splits a message at its top-level blocks and joins back to the whole", () => {
    const text = "intro\n\n- a\n- b\n\n```js\nx\n```";
    const parts = assistantParts("m", text, 60);
    expect(parts.map((part) => part.key)).toEqual(["m", "m#1", "m#2"]);
    expect(joinParts(parts)).toBe(renderAssistant(text, 60));
    expect(plain(parts[0]?.text ?? "")[0]).toBe("⏺ intro");
  });
});

describe("background status", () => {
  it("adds the running shell count to the turn end line and the footer", () => {
    const block = {
      kind: "turn_end" as const,
      key: "t",
      item: {
        kind: "turn_end" as const,
        id: "turn-1",
        stopReason: "end_turn" as const,
        elapsedMs: 3000,
        at: 0,
        background: 1,
      },
    };
    expect(plain(renderTurnEnd(block, context))[0]).toMatch(/ · 1 shell still running$/u);
    const footer = renderFooter({ mode: "auto", canCycle: true, working: false, background: 2 }, 80);
    expect(stripAnsi(footer).trim()).toBe("⏵⏵ auto mode on · 2 shells");
    expect(footer).toContain(fg("#00cccc"));
  });
});

describe("renderQuestionCard", () => {
  const single = {
    question: "Which language?",
    options: [{ label: "TypeScript", description: "typed" }, { label: "JavaScript" }],
    multiSelect: false,
  };
  const state = { questions: [single], index: 0, cursor: 0, ticked: [[]], answered: [false] };

  it("lays out the measured single-choice card", () => {
    const lines = plain(renderQuestionCard(state, 60));
    expect(lines).toEqual([
      "─".repeat(60),
      " ☐ Question ",
      "",
      "Which language?",
      "",
      "❯ 1. TypeScript",
      "     typed",
      "  2. JavaScript",
      "  3. Type something.",
      "─".repeat(60),
      "  4. Chat about this",
      "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ]);
    // Narrower than the footer, it wraps instead of running past the edge.
    expect(plain(renderQuestionCard(state, 40)).every((line) => visibleWidth(line) <= 40)).toBe(true);
  });

  it("shows ticks, the Submit row and the tab bar for a multi-select question", () => {
    const multi = { ...single, multiSelect: true };
    const lines = plain(renderQuestionCard({ ...state, questions: [multi], ticked: [[1]], cursor: 1 }, 40));
    expect(lines[1]).toBe("←  ☒ Question  ✔ Submit  →");
    expect(lines).toContain("❯ 2. [✔] JavaScript");
    expect(lines).toContain("     Submit");
    expect(lines).toContain("  4. Chat about this");
  });

  it("makes the selected Type something row a field: a dim placeholder and the cursor at column 5", () => {
    const view = questionCardView({ ...state, cursor: 2 }, 40);
    const lines = plain(view.text);
    const row = lines.indexOf("❯ 3. Type something.");
    expect(row).toBeGreaterThan(0);
    expect(view.text.split("\n")[row]).toContain("\u001b[2mType something.");
    expect(view.cursor).toEqual({ row, col: 5 });
    expect(questionCardView(state, 40).cursor).toBeUndefined();
  });

  it("shows the typed answer in the default color with the cursor where it was typed", () => {
    const typed = [{ value: "Rust 2024", cursor: 7 }];
    const view = questionCardView({ ...state, cursor: 2, typed }, 40);
    const lines = plain(view.text);
    const row = lines.indexOf("❯ 3. Rust 2024");
    expect(view.text.split("\n")[row]?.endsWith("Rust 2024")).toBe(true);
    expect(view.cursor).toEqual({ row, col: 12 });
    // Moved away, the answer stays and the cursor goes.
    const away = questionCardView({ ...state, cursor: 0, typed }, 40);
    expect(plain(away.text)).toContain("  3. Rust 2024");
    expect(away.cursor).toBeUndefined();
  });

  it("ticks the typed answer of a multi-select question and counts wide characters for the cursor", () => {
    const multi = { ...single, multiSelect: true };
    const typed = [{ value: "格式化", cursor: 3 }];
    const view = questionCardView({ ...state, questions: [multi], ticked: [[2]], cursor: 2, typed }, 40);
    const lines = plain(view.text);
    const row = lines.indexOf("❯ 3. [✔] 格式化");
    expect(row).toBeGreaterThan(0);
    expect(view.cursor).toEqual({ row, col: 15 });
    expect(lines[1]).toBe("←  ☒ Question  ✔ Submit  →");
    const empty = questionCardView({ ...state, questions: [multi], cursor: 2 }, 40);
    expect(plain(empty.text)).toContain("❯ 3. [ ] Type something");
    expect(empty.cursor?.col).toBe(9);
  });

  it("wraps a long typed answer under its first character, within the width", () => {
    const value = "word ".repeat(16).trim();
    const typed = [{ value, cursor: [...value].length }];
    const view = questionCardView({ ...state, cursor: 2, typed }, 40);
    const lines = plain(view.text);
    const first = lines.findIndex((line) => line.startsWith("❯ 3. word"));
    // As in the input box, the space at a break is kept, at the start of the next row.
    expect(lines[first + 1]).toMatch(/^ {5} ?word/u);
    expect(lines.every((line) => visibleWidth(line) <= 40)).toBe(true);
    expect(view.cursor?.row).toBeGreaterThan(first);
    expect(view.cursor?.col).toBeLessThan(40);
  });
});

describe("renderAnswers", () => {
  it("shows the answers under the connector", () => {
    const lines = plain(renderAnswers([{ question: "Which language?", answer: "TypeScript" }], context));
    expect(lines).toEqual(["⏺ Answered Antigravity's questions:", `${CONNECTOR}· Which language? → TypeScript`]);
  });
});

describe("plan approval panel", () => {
  it("shows the plan and the agent's own choices", () => {
    const item = tool({
      toolKind: "switch_mode",
      status: "pending",
      title: "Implement this plan?",
      content: [{ type: "text", text: "### Steps\n\n1. add `sub`" }],
    });
    const options = [
      { id: "implement", name: "Yes, implement this plan", kind: "allow_once" as const },
      { id: "stay", name: "No, stay in Plan mode", kind: "reject_once" as const },
    ];
    const lines = plain(renderPermission(item, options, 0, context));
    expect(lines[1]).toBe(" Plan");
    expect(lines).toContain(" Steps");
    expect(lines).toContain(" 1. add sub");
    expect(lines.slice(-4)).toEqual([
      " Implement this plan?",
      " ❯ 1. Yes, implement this plan",
      "   2. No, stay in Plan mode",
      " Esc to cancel",
    ]);
  });
});

describe("attachments under a user message", () => {
  it("lists images by placeholder, files with their line count and directories as listed", () => {
    const text = renderUser("[Image #2] @src/app.ts @src/utils/ what are these?", 80, [
      { kind: "image", label: "[Image #2]" },
      { kind: "file", label: "src/app.ts", lines: 7 },
      { kind: "directory", label: "src/utils/" },
    ]);
    expect(plain(text).slice(1)).toEqual([
      `${CONNECTOR}[Image #2]`,
      `${CONNECTOR}Read src/app.ts (7 lines)`,
      `${CONNECTOR}Listed directory src/utils/`,
    ]);
    expect(text).toContain("\x1b[1;38;2;153;153;153msrc/app.ts");
  });
});

describe("renderMentionMenu", () => {
  it("prefixes paths with + and highlights only the chosen row", () => {
    const none = renderMentionMenu(["src/", "src/app.ts"], -1, 60);
    expect(plain(none)).toEqual(["    + src/", "    + src/app.ts"]);
    expect(none).not.toContain(fg("#b1b9f9"));
    const chosen = renderMentionMenu(["src/", "src/app.ts"], 1, 60);
    expect(plain(chosen)).toEqual(["    + src/", "  ❯ + src/app.ts"]);
    expect(chosen).toContain(fg("#b1b9f9"));
  });

  it("shows a directory's entries without +", () => {
    const rows = renderMentionMenu(["../lib/", "../notes.md"], 0, 60, false);
    expect(plain(rows)).toEqual(["  ❯ ../lib/", "    ../notes.md"]);
    expect(rows).toContain(fg("#b1b9f9"));
    const path = `/${"deep/".repeat(20)}final-name.md`;
    const [row = ""] = plain(renderMentionMenu([path], 0, 50, false));
    expect(visibleWidth(row)).toBeLessThanOrEqual(50);
    expect(row.endsWith("…/final-name.md")).toBe(true);
  });

  it("shortens long paths in the middle so the file name stays", () => {
    const path = `${"deep/".repeat(20)}final-name.md`;
    const [row = ""] = plain(renderMentionMenu([path], -1, 50));
    expect(visibleWidth(row)).toBeLessThanOrEqual(50);
    expect(row.endsWith("…/final-name.md")).toBe(true);
  });
});

describe("history search display", () => {
  it("paints the matched text in the input and puts the query before the mode", () => {
    const input = renderInput(
      { value: "show the table now", cursor: 9, busy: false, highlight: { start: 9, end: 14 } },
      40,
    );
    expect(plain(input.text)[1]).toBe("❯ show the table now");
    expect(input.text).toContain(`${fg("#ffc107")}mtable`);
    const footer = renderFooter({ mode: "auto", canCycle: true, working: false, search: "search prompts: table" }, 80);
    expect(plain(footer)[0]?.startsWith("  search prompts: table  ⏵⏵ auto mode on")).toBe(true);
  });
});

describe("renderSessionPicker", () => {
  const entries = [
    { title: "Fix the parser", detail: "17 seconds ago · 0198a2b4" },
    { title: "Table output", detail: "2 hours ago · 0198a2b5" },
  ];

  it("lays out the measured list: rule, title with position, search box, project, entries, hints", () => {
    const view = renderSessionPicker({ entries, total: 2, query: "", selected: 0, project: "demo" }, 60, 30);
    const lines = plain(view.text);
    expect(lines[0]).toBe("─".repeat(60));
    expect(lines[1]).toBe("  Resume session (1 of 2)");
    expect(lines[2]).toBe(`  ╭${"─".repeat(54)}╮`);
    expect(lines[3]?.startsWith("  │ ⌕ Search…")).toBe(true);
    expect(lines[3]?.endsWith("│")).toBe(true);
    expect(visibleWidth(lines[3] ?? "")).toBe(58);
    expect(lines.slice(5, 12)).toEqual([
      "    demo",
      "",
      "  ❯ Fix the parser",
      "    17 seconds ago · 0198a2b4",
      "",
      "    Table output",
      "    2 hours ago · 0198a2b5",
    ]);
    expect(lines.at(-1)).toBe("  Type to search · Enter to resume · Esc to close");
    expect(view.cursor).toBeUndefined();
  });

  it("focuses the search box while a query is typed and puts the cursor after it", () => {
    const view = renderSessionPicker({ entries, total: 2, query: "表格", selected: 0, project: "demo" }, 60, 30);
    const lines = plain(view.text);
    expect(lines[1]).toBe("  Resume session");
    expect(lines[3]?.startsWith("  │ ⌕ 表格")).toBe(true);
    expect(view.cursor).toEqual({ row: 3, col: 10 });
    expect(lines.at(-1)).toBe("  Type to search · Enter to select · Esc to clear");
  });

  it("scrolls a long list and says how many are hidden", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ title: `session ${i}`, detail: "now" }));
    const lines = plain(
      renderSessionPicker({ entries: many, total: 30, query: "", selected: 0, project: "p" }, 60, 30).text,
    );
    expect(lines.some((line) => /↓ \d+ more/u.test(line))).toBe(true);
    expect(lines.length).toBeLessThanOrEqual(30);
  });
});

describe("formatAge", () => {
  it("counts in the largest whole unit", () => {
    expect(formatAge(0, 17_000)).toBe("17 seconds ago");
    expect(formatAge(0, 60_000)).toBe("1 minute ago");
    expect(formatAge(0, 2 * 3600_000 + 5)).toBe("2 hours ago");
    expect(formatAge(0, 3 * 86400_000)).toBe("3 days ago");
  });
});

describe("question card option wrapping", () => {
  it("wraps a long option under its own first character", () => {
    const question = {
      question: "Pick one",
      options: [{ label: "x".repeat(70) }, { label: "short" }],
      multiSelect: false,
    };
    const text = renderQuestionCard(
      { questions: [question], index: 0, cursor: 1, ticked: [[]], answered: [false] },
      40,
    );
    const lines = plain(text);
    const first = lines.findIndex((line) => line.startsWith("  1. x"));
    expect(lines[first + 1]).toBe(`     ${"x".repeat(35)}`);
    expect(lines.slice(first, first + 3).every((line) => visibleWidth(line) <= 40)).toBe(true);
  });
});

describe("renderHeader", () => {
  const logo = [
    [{ text: "  ▄▄", fg: "#dbb131" }],
    [{ text: " ▀▀▀▀", fg: "#86c64e", bg: "#75b45e" }],
    [{ text: "▀▀▀▀▀▀", fg: "#4097de" }],
  ];

  it("puts the agent's mark on the left and name, model and folder beside it", () => {
    const text = renderHeader({
      agent: "Antigravity",
      version: "1.5.19",
      subtitle: "Gemini 4 Neon with high effort · Google AI Ultra",
      cwd: "~/demo",
      logo,
      width: 80,
    });
    expect(plain(text)).toEqual([
      "  ▄▄    Antigravity v1.5.19",
      " ▀▀▀▀   Gemini 4 Neon with high effort · Google AI Ultra",
      "▀▀▀▀▀▀  ~/demo",
    ]);
    expect(text).toContain("\x1b[1mAntigravity");
    expect(text).toContain(fg("#dbb131"));
  });

  it("centres the text on a taller mark and drops the mark when the terminal is too narrow", () => {
    const tall = [...logo, [{ text: "▀▀" }], [{ text: "▀▀" }]];
    const lines = plain(renderHeader({ agent: "A", version: "1", cwd: "~", logo: tall, width: 80 }));
    expect(lines[1]?.endsWith("A v1")).toBe(true);
    expect(lines[2]?.endsWith("~")).toBe(true);
    expect(plain(renderHeader({ agent: "Antigravity", version: "1.5.19", cwd: "~/demo", logo, width: 20 }))).toEqual([
      "Antigravity v1.5.19",
      "~/demo",
    ]);
  });
});

describe("renderInput with a session name", () => {
  const top = (name: string, width = 100, label?: string) =>
    stripAnsi(
      renderInput(
        { value: "", cursor: 0, busy: false, name, ...(label ? { ruleLabel: label } : {}) },
        width,
      ).text.split("\n")[0] ?? "",
    );

  it("ends the top rule with the name and one more rule character, as Claude Code does", () => {
    const line = top("终端排版测试");
    expect(line).toBe(`${"─".repeat(85)} 终端排版测试 ─`);
    expect(visibleWidth(line)).toBe(100);
  });

  it("cuts a long name with an ellipsis and gives it the whole rule", () => {
    const line = top("一个很长的会话名称用来观察截断方式".repeat(4));
    expect(line.startsWith(" 一个很长")).toBe(true);
    expect(line.endsWith("… ─")).toBe(true);
    expect(visibleWidth(line)).toBe(100);
  });

  it("keeps the history label at the start", () => {
    const line = top("名字", 60, "history 1/3");
    expect(line.startsWith("─── history 1/3 ─")).toBe(true);
    expect(line.endsWith(" 名字 ─")).toBe(true);
    expect(visibleWidth(line)).toBe(60);
  });
});
