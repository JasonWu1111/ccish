import { describe, expect, it } from "vitest";
import { stripAnsi, visibleWidth } from "./ansi.ts";
import {
  renderAddDirConfirm,
  renderAddDirInput,
  renderDiffPanel,
  renderHandoffConfirm,
  renderTasksPanel,
  type TaskView,
  taskRows,
} from "./panels.ts";

const plain = (text: string) => stripAnsi(text).split("\n");
const fg = (hex: string) => {
  const value = Number.parseInt(hex.slice(1), 16);
  return `38;2;${(value >> 16) & 255};${(value >> 8) & 255};${value & 255}`;
};

describe("/tasks panel", () => {
  const running: TaskView = {
    id: "a",
    title: "sleep 40",
    kind: "shell",
    status: "running",
    runtime: "21s",
    command: "sleep 40",
  };
  const done: TaskView = { id: "b", title: "npm test", kind: "shell", status: "completed", output: "ok" };

  it("lays out the measured empty list", () => {
    expect(plain(renderTasksPanel([done], { selected: 0, earlierOpen: false }, 60, 30))).toEqual([
      "─".repeat(60),
      "  Background",
      "",
      "  No tasks currently running",
      "",
      "  ❯ Earlier in this session (1)",
      "",
      "  Esc to close",
    ]);
  });

  it("lists running tasks before the earlier ones and opens a task's details", () => {
    expect(taskRows([running, done], true).map((row) => row.task?.id ?? "earlier")).toEqual(["a", "earlier", "b"]);
    const detail = plain(renderTasksPanel([running], { selected: 0, earlierOpen: false, detail: "a" }, 60, 30));
    expect(detail.slice(1, 11)).toEqual([
      "  sleep 40",
      "  shell",
      "",
      "  Status:   running",
      "  Runtime:  21s",
      "  Command:  sleep 40",
      "",
      "  Output",
      "  No output yet",
      "",
    ]);
    expect(detail.at(-1)).toBe("  ← to go back · Esc to close");
  });
});

describe("/diff panel", () => {
  const files = [
    { path: "README.md", added: 0, removed: 2 },
    { path: "src/app.ts", added: 2, removed: 2 },
  ];

  it("boxes the file list with the summary and right-aligned counts", () => {
    const text = renderDiffPanel({ files, selected: 0 }, 60, 30);
    const lines = plain(text);
    expect(lines[0]).toBe(`╭${"─".repeat(56)}✕─╮`);
    expect(lines[1]?.startsWith("│ Uncommitted changes (git diff HEAD)")).toBe(true);
    expect(lines[3]?.startsWith("│ 2 files changed +2 -4")).toBe(true);
    expect(lines[5]?.endsWith("-2 │")).toBe(true);
    expect(lines[6]?.endsWith("+2 -2 │")).toBe(true);
    expect(lines.every((line) => visibleWidth(line) === 60)).toBe(true);
    expect(text).toContain(fg("#38a660"));
    expect(text).toContain(fg("#b3596b"));
    expect(text).toContain("\x1b[7m");
  });

  it("shows a file's diff with its name and the scrolling hint", () => {
    const rows = ["  1  a", "  2 +b", "  3  c"];
    const lines = plain(renderDiffPanel({ files, selected: 1, view: { path: "src/app.ts", rows, scroll: 1 } }, 60, 30));
    expect(lines[5]?.startsWith("│ src/app.ts")).toBe(true);
    expect(lines.some((line) => line.includes("  2 +b"))).toBe(true);
    expect(lines.some((line) => line.includes("  1  a"))).toBe(false);
    expect(lines.at(-2)?.startsWith("│ ↑/↓ to scroll · Esc to back")).toBe(true);
  });

  it("says when there is nothing to show", () => {
    expect(plain(renderDiffPanel({ files: [], selected: 0, message: "Not a git repository" }, 60, 30))[3]).toContain(
      "Not a git repository",
    );
  });
});

describe("/add-dir dialogs", () => {
  it("asks for a path in a box and puts the cursor in it", () => {
    const view = renderAddDirInput("Antigravity", "", 0, 60);
    const lines = plain(view.text);
    expect(lines[1]).toBe("  Add directory to workspace");
    expect(lines.some((line) => line.startsWith("  Antigravity will be able to read files"))).toBe(true);
    expect(lines[view.cursor.row]?.startsWith("  │ ../other-project")).toBe(true);
    expect(view.cursor.col).toBe(4);
    expect(lines.at(-1)).toBe("  Enter to add · Esc to cancel");
  });

  it("confirms a path with the two choices", () => {
    const lines = plain(renderAddDirConfirm("Antigravity", "/tmp", 0, 60));
    expect(lines[3]).toBe("  /tmp");
    expect(lines.filter((line) => /^ {2}(?:❯| ) \d\./u.test(line))).toEqual([
      "  ❯ 1. Yes, for this session",
      "    2. No",
    ]);
  });
});

describe("opening the agent's interface", () => {
  it("asks first, naming the command and how to come back", () => {
    const text = renderHandoffConfirm("Antigravity", "/rename", 0, 60);
    const lines = plain(text);
    expect(lines[1]).toBe("  Open Antigravity's own interface?");
    const body = lines.join(" ").replace(/\s+/gu, " ");
    expect(body).toContain("/rename is only available in Antigravity's own interface");
    expect(body).toContain("enter /exit there");
    expect(lines).toContain("  ❯ 1. Yes, open Antigravity");
    expect(text).toContain(fg("#ffc107"));
  });
});

describe("renderHandoffConfirm without typing", () => {
  it("asks the user to enter the command there", () => {
    const text = stripAnsi(renderHandoffConfirm("Example CLI", "/rename", 0, 80, false)).replace(/\s+/gu, " ");
    expect(text).toContain("opens it on this session; enter /rename there, then /exit to come back here.");
    expect(text).not.toContain("typed in");
  });
});
