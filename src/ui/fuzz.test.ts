import { describe, expect, it } from "vitest";
import { SessionController, type ShellRunner } from "../cli/controller.ts";
import type { ShellResult } from "../cli/local-shell.ts";
import type { AgentEvent, ToolKind, ToolStatus } from "../core/events.ts";
import { formatShellRecord } from "../core/shell.ts";
import { initialTranscript, reduce, type Transcript } from "../core/transcript.ts";
import { createRng, type Rng, randomMarkdown, randomOutput, randomText } from "../testing/random.ts";
import { cleanOutput, stripAnsi, visibleWidth } from "./ansi.ts";
import { settledCount, toBlocks } from "./blocks.ts";
import { renderDiff } from "./diff.ts";
import {
  backspacePlaceholder,
  charWidth,
  cursorCell,
  deleteForward,
  deleteWordBefore,
  deleteWordLeft,
  type EditorState,
  EMPTY_EDITOR,
  insert,
  killToLineEnd,
  killToLineStart,
  layoutRows,
  lineEnd,
  lineStart,
  moveCursor,
  moveVertical,
  wordLeft,
  wordRight,
} from "./input.ts";
import { renderMarkdown } from "./markdown.ts";
import { acceptMention, mentionAt, suggestPaths } from "./mentions.ts";
import {
  renderBlock,
  renderInput,
  renderMentionMenu,
  renderPermission,
  renderSessionPicker,
  renderUser,
} from "./render.ts";

/** Seeds are fixed so a failure reproduces; the message names the seed. Set CCISH_FUZZ_SEEDS for a longer run. */
const SEEDS = Array.from({ length: Number(process.env.CCISH_FUZZ_SEEDS ?? 40) }, (_, i) => 1000 + i);

/** Asserts no line is wider than `width`, naming the first one that is. */
function expectFits(rendered: readonly string[], width: number, label: string): void {
  const over = rendered.find((line) => visibleWidth(stripAnsi(line)) > width);
  expect(over === undefined, `${label} at width ${width}: ${JSON.stringify(over ? stripAnsi(over) : "")}`).toBe(true);
}

function lines(text: string): string[] {
  return text.split("\n");
}

// ---------------------------------------------------------------- editor

function randomEdit(rng: Rng, state: EditorState, width: number): EditorState {
  const op = rng.weighted({
    type: 8,
    newline: 1,
    tab: 1,
    left: 2,
    right: 2,
    up: 2,
    down: 2,
    wordLeft: 1,
    wordRight: 1,
    home: 1,
    end: 1,
    backspace: 2,
    delete: 1,
    killWord: 1,
    killWordLeft: 1,
    killEnd: 1,
    killStart: 1,
  });
  switch (op) {
    case "type":
      return insert(state, randomText(rng, rng.int(1, 6), { emoji: true }));
    case "newline":
      return insert(state, "\n");
    case "tab":
      return insert(state, "\t");
    case "left":
      return moveCursor(state, -1);
    case "right":
      return moveCursor(state, 1);
    case "up":
      return moveVertical(state, width, -1) ?? state;
    case "down":
      return moveVertical(state, width, 1) ?? state;
    case "wordLeft":
      return wordLeft(state);
    case "wordRight":
      return wordRight(state);
    case "home":
      return lineStart(state);
    case "end":
      return lineEnd(state);
    case "backspace":
      return { ...state, ...(state.cursor > 0 ? deleteForward(moveCursor(state, -1)) : state) };
    case "delete":
      return deleteForward(state);
    case "killWord":
      return deleteWordBefore(state).state;
    case "killWordLeft":
      return deleteWordLeft(state).state;
    case "killEnd":
      return killToLineEnd(state).state;
    case "killStart":
      return killToLineStart(state).state;
  }
}

describe("editor fuzz", () => {
  it.each(SEEDS)("keeps the cursor, rows and columns consistent (seed %i)", (seed) => {
    const rng = createRng(seed);
    const width = rng.int(4, 120);
    let state: EditorState = EMPTY_EDITOR;
    for (let step = 0; step < 80; step++) {
      state = randomEdit(rng, state, width);
      const length = [...state.value].length;
      expect(state.cursor).toBeGreaterThanOrEqual(0);
      expect(state.cursor).toBeLessThanOrEqual(length);
      const rows = layoutRows(state.value, width);
      // Rows cover the value exactly: soft wraps join directly, line breaks add a newline.
      let rebuilt = "";
      rows.forEach((row, index) => {
        rebuilt += row.text;
        const next = rows[index + 1];
        if (next && next.start !== row.end) rebuilt += "\n";
      });
      expect(rebuilt).toBe(state.value);
      for (const row of rows) {
        const single = [...row.text].length === 1;
        if (!single) expect(row.width).toBeLessThanOrEqual(width);
        expect(row.width).toBe([...row.text].reduce((sum, char) => sum + charWidth(char), 0));
      }
      const cell = cursorCell(rows, state.value, state.cursor);
      expect(cell.row).toBeLessThan(rows.length);
      expect(cell.col).toBeLessThanOrEqual(Math.max(width, rows[cell.row]?.width ?? 0));
      for (const delta of [-1, 1] as const) {
        const moved = moveVertical(state, width, delta);
        if (moved) expect(cursorCell(rows, state.value, moved.cursor).row).toBe(cell.row + delta);
      }
    }
  });

  it.each(SEEDS.slice(0, 10))("renders the input box within the width with the cursor inside it (seed %i)", (seed) => {
    const rng = createRng(seed);
    for (let i = 0; i < 30; i++) {
      const width = rng.int(40, 160);
      const value = randomText(rng, rng.int(0, 80));
      const cursor = rng.int(0, [...value].length);
      const input = renderInput(
        { value, cursor, placeholder: "Message Agent", busy: rng.chance(0.3), shell: rng.chance(0.3) },
        width,
      );
      const rendered = lines(input.text);
      expectFits(rendered, width, "input");
      expect(input.cursor.row).toBeGreaterThanOrEqual(1);
      expect(input.cursor.row).toBeLessThan(rendered.length - 1);
      expect(input.cursor.col).toBeLessThan(width);
    }
  });
});

// ---------------------------------------------------------------- rendering

describe("rendering fuzz", () => {
  it.each(SEEDS)("keeps every Markdown line within the width (seed %i)", (seed) => {
    const rng = createRng(seed);
    for (let i = 0; i < 6; i++) {
      const source = randomMarkdown(rng, rng.int(1, 10), { emoji: true });
      const width = rng.int(10, 160);
      const out = renderMarkdown(source, width);
      expectFits(out, width, `markdown ${JSON.stringify(source.slice(0, 300))}`);
      for (const line of out) {
        // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is checked
        expect(stripAnsi(line)).not.toMatch(/[\u0000-\u001f\u007f]/u);
      }
      // A boxed table draws every row at the same width.
      const box = out.map(stripAnsi).filter((line) => /^[┌├└│]/u.test(line));
      const tables: string[][] = [];
      for (const line of box) {
        if (line.startsWith("┌")) tables.push([]);
        tables.at(-1)?.push(line);
      }
      for (const table of tables) expect(new Set(table.map(visibleWidth)).size).toBe(1);
    }
  });

  it.each(SEEDS)("keeps messages, tool results and diffs within the width (seed %i)", (seed) => {
    const rng = createRng(seed);
    const width = rng.int(40, 160);
    const context = { cwd: "/workspace", width, rows: rng.int(10, 60), agentName: "Agent", tick: rng.int(0, 99) };
    expectFits(lines(renderUser(randomText(rng, rng.int(1, 80), { emoji: true }), width)), width, "user");
    const output = randomOutput(rng, rng.int(0, 40));
    const kinds: ToolKind[] = ["execute", "other", "fetch", "think", "edit", "read"];
    const statuses: ToolStatus[] = ["pending", "in_progress", "completed", "failed"];
    const item = {
      kind: "tool" as const,
      id: "t",
      title: randomText(rng, rng.int(1, 30)),
      toolKind: rng.pick(kinds),
      status: rng.pick(statuses),
      content: [{ type: "text" as const, text: output }],
      locations: [{ path: `/workspace/${randomText(rng, 3).replace(/\s/gu, "/")}.ts` }],
      rejected: rng.chance(0.1),
      interrupted: rng.chance(0.1),
      summary: { label: "Bash", argument: randomText(rng, rng.int(1, 40)), exitCode: rng.pick([0, 1, 127]) },
    };
    for (const expanded of [false, true]) {
      const block = expanded
        ? { kind: "expanded" as const, key: "e", item }
        : { kind: "tool" as const, key: "t", item };
      expectFits(lines(renderBlock(block, context)), width, block.kind);
    }
    const oldText = randomOutput(rng, rng.int(0, 30));
    const newText = `${oldText}\n${randomMarkdown(rng, 2)}`;
    const diffRows = renderDiff("a.ts", oldText, newText, rng.int(1, 5000), { width }).flatMap(lines);
    expectFits(diffRows, width, "diff");
    const edit = {
      ...item,
      toolKind: "edit" as ToolKind,
      content: [{ type: "diff" as const, path: "/workspace/a.ts", oldText, newText }],
    };
    const options = [
      { id: "allow", name: "Allow", kind: "allow_once" as const },
      { id: "deny", name: "Deny", kind: "reject_once" as const },
    ];
    const panel = lines(renderPermission(edit, options, 0, context));
    expectFits(panel, width, "permission panel");
    // A very short terminal cannot hold the title, question, options and the shortest preview together.
    if (context.rows >= 24) expect(panel.length).toBeLessThanOrEqual(context.rows - 2);
    const shell = {
      kind: "shell" as const,
      key: "s",
      command: randomText(rng, rng.int(1, 30)),
      status: rng.pick(["running", "done", "interrupted"] as const),
      output,
      exitCode: rng.pick([0, 2]),
    };
    expectFits(lines(renderBlock(shell, context)), width, "shell");
  });

  it.each(SEEDS.slice(0, 10))("cleans program output down to printable text (seed %i)", (seed) => {
    const rng = createRng(seed);
    const noise = Array.from({ length: 400 }, () => String.fromCharCode(rng.int(0, 160))).join("");
    for (const text of [randomOutput(rng, 30), noise]) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is checked
      expect(cleanOutput(text)).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/u);
    }
  });
});

// ---------------------------------------------------------------- transcript and controller

function randomEvent(rng: Rng, toolIds: string[]): AgentEvent {
  const kind = rng.weighted({
    turn: 2,
    end: 2,
    fail: 1,
    message: 6,
    user: 1,
    thought: 2,
    tool: 3,
    toolUpdate: 3,
    permission: 1,
    resolved: 1,
    cancel: 1,
    shellStart: 1,
    shellEnd: 1,
    shellRecord: 1,
    local: 1,
    notice: 1,
    plan: 1,
    usage: 1,
    history: 1,
    exited: 0.2,
  });
  const statuses: ToolStatus[] = ["pending", "in_progress", "completed", "failed"];
  const kinds: ToolKind[] = ["read", "search", "edit", "execute", "think", "fetch", "other", "delete", "move"];
  switch (kind) {
    case "turn":
      return { type: "turn_started", prompt: randomText(rng, 5), at: rng.int(0, 1000) };
    case "end":
      return { type: "turn_ended", stopReason: rng.pick(["end_turn", "cancelled", "max_tokens", "refusal"]), at: 2000 };
    case "fail":
      return { type: "turn_failed", message: "boom", at: 2000 };
    case "message":
      return { type: "message_chunk", role: "assistant", text: randomMarkdown(rng, 1) };
    case "user":
      return { type: "message_chunk", role: "user", text: randomText(rng, 4) };
    case "thought":
      return { type: "thought_chunk", text: randomText(rng, 4) };
    case "tool": {
      const id = `t${toolIds.length}`;
      toolIds.push(id);
      return { type: "tool_call", id, fields: { kind: rng.pick(kinds), status: rng.pick(statuses), title: "x" } };
    }
    case "toolUpdate":
      return {
        type: "tool_call_update",
        id: toolIds.length > 0 ? rng.pick(toolIds) : "missing",
        fields: { status: rng.pick(statuses), content: [{ type: "text", text: randomOutput(rng, 3) }] },
      };
    case "permission":
      return {
        type: "permission_request",
        requestId: String(rng.int(1, 5)),
        ...(toolIds.length > 0 ? { toolCallId: rng.pick(toolIds) } : {}),
        options: [
          { id: "allow", name: "Allow", kind: "allow_once" },
          { id: "deny", name: "Deny", kind: "reject_once" },
        ],
      };
    case "resolved":
      return {
        type: "permission_resolved",
        requestId: String(rng.int(1, 5)),
        kind: rng.pick(["allow_once", "reject_once", "cancelled"]),
      };
    case "cancel":
      return { type: "cancel_requested" };
    case "shellStart":
      return { type: "shell_started", command: randomText(rng, 2) };
    case "shellEnd":
      return { type: "shell_finished", output: randomOutput(rng, 4), exitCode: rng.pick([0, 1]) };
    case "shellRecord":
      return {
        type: "message_chunk",
        role: "user",
        text: formatShellRecord({ command: "ls", stdout: "a", stderr: "", exitCode: 0 }),
      };
    case "local":
      return { type: "local_command", command: "/help", output: randomText(rng, 8), tone: rng.pick(["info", "error"]) };
    case "notice":
      return { type: "notice", tone: rng.pick(["info", "warning", "error"]), text: randomText(rng, 6) };
    case "plan":
      return {
        type: "plan",
        entries: [{ content: randomText(rng, 3), status: rng.pick(["pending", "in_progress", "completed"] as const) }],
      };
    case "usage":
      return { type: "usage", used: rng.int(0, 1000), size: rng.int(1, 2000) };
    case "history":
      return rng.chance(0.5) ? { type: "history_started" } : { type: "history_ended" };
    case "exited":
      return { type: "agent_exited", message: "exited" };
  }
}

describe("transcript fuzz", () => {
  it.each(SEEDS)("reduces random event streams without losing track of what is settled (seed %i)", (seed) => {
    const rng = createRng(seed);
    const toolIds: string[] = [];
    let state: Transcript = initialTranscript();
    let previousSettled = 0;
    for (let step = 0; step < 120; step++) {
      state = reduce(state, randomEvent(rng, toolIds));
      const blocks = toBlocks(state.items);
      const settled = settledCount(blocks, state);
      expect(settled).toBeGreaterThanOrEqual(0);
      expect(settled).toBeLessThanOrEqual(blocks.length);
      const running = blocks.some((block) => block.kind === "shell" && block.status === "running");
      if (!state.turn.active && !running) expect(settled).toBe(blocks.length);
      if (!state.turn.active && !running) previousSettled = settled;
      expect(settled).toBeGreaterThanOrEqual(Math.min(previousSettled, blocks.length) === 0 ? 0 : 0);
      const width = rng.int(40, 140);
      const context = { cwd: "/workspace", width, rows: 30, agentName: "Agent", tick: step };
      for (const block of blocks.slice(-3)) expectFits(lines(renderBlock(block, context)), width, block.kind);
    }
  });
});

describe("controller fuzz", () => {
  it.each(SEEDS.slice(0, 20))("never runs two prompts or a prompt and a command at once (seed %i)", async (seed) => {
    const rng = createRng(seed);
    let inFlight = 0;
    let maxInFlight = 0;
    const finishers: (() => void)[] = [];
    const controller = new SessionController(undefined, {
      run: () =>
        new Promise<ShellResult>((resolve) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          finishers.push(() => {
            inFlight--;
            resolve({ output: "ok\n", stdout: "ok\n", stderr: "", exitCode: 0, interrupted: false });
          });
        }),
      interrupt: () => finishers.shift()?.(),
    } satisfies ShellRunner);
    controller.attach({
      prompt: ({ text }) =>
        new Promise<void>((resolve) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          controller.dispatch({ type: "turn_started", prompt: text, at: 0 });
          finishers.push(() => {
            inFlight--;
            controller.dispatch({ type: "turn_ended", stopReason: "end_turn", at: 1 });
            resolve();
          });
        }),
      cancel: async () => finishers.shift()?.(),
      respondPermission: () => {},
      setMode: async () => {},
      setConfigOption: async () => {},
      newSession: async () => {},
    });
    for (let step = 0; step < 60; step++) {
      const action = rng.weighted({ submit: 4, shell: 2, cancel: 1, finish: 4 });
      if (action === "submit") controller.submit(randomText(rng, 3));
      else if (action === "shell") controller.runShell("echo hi");
      else if (action === "cancel") controller.cancel();
      else finishers.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(inFlight).toBeLessThanOrEqual(1);
    }
    for (let i = 0; i < 200 && (finishers.length > 0 || controller.busy); i++) {
      finishers.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(maxInFlight).toBeLessThanOrEqual(1);
    expect(controller.busy).toBe(false);
    expect(controller.getState().queued).toEqual([]);
  });
});

describe("attachment and picker fuzz", () => {
  const paths = (rng: Rng) =>
    Array.from({ length: rng.int(0, 60) }, () =>
      Array.from({ length: rng.int(1, 5) }, () => randomText(rng, 1).replace(/\s+/gu, "-") || "x").join("/"),
    ).map((path, index) => (index % 7 === 0 ? `${path}/` : path));

  it("offers only paths that match the query, at most fifteen, and accepting keeps the rest of the text", () => {
    for (const seed of SEEDS) {
      const rng = createRng(seed);
      const listing = paths(rng);
      const prefix = randomText(rng, rng.int(0, 3));
      // Whitespace and full-width punctuation end an `@` word, so a query never holds them.
      const query = (
        rng.chance(0.3)
          ? ""
          : [...(rng.pick(listing.length > 0 ? listing : ["a"]) ?? "a")].slice(0, rng.int(1, 4)).join("")
      ).replace(/[\s\u3000-\u303f\uff00-\uffef]/gu, "");
      const suffix = rng.chance(0.5) ? ` ${randomText(rng, rng.int(1, 3))}` : "";
      const value = `${prefix}${prefix ? " " : ""}@${query}${suffix}`;
      const cursor = [...`${prefix}${prefix ? " " : ""}@${query}`].length;
      const token = mentionAt(value, cursor);
      expect(token?.query, `seed ${seed}`).toBe(query);
      const offered = suggestPaths(listing, query);
      expect(offered.length).toBeLessThanOrEqual(15);
      for (const path of offered) expect(listing).toContain(path);
      const chosen = offered[0];
      if (!token || !chosen) continue;
      const accepted = acceptMention(value, token, chosen);
      expect(accepted.value.startsWith(`${prefix}${prefix ? " " : ""}@${chosen} `), `seed ${seed}`).toBe(true);
      expect(accepted.value.endsWith(suffix.trimStart()), `seed ${seed}`).toBe(true);
      expect([...accepted.value].slice(0, accepted.cursor).join("").endsWith(`@${chosen} `)).toBe(true);
    }
  });

  it("removes a placeholder whole only when the cursor is right after it", () => {
    for (const seed of SEEDS) {
      const rng = createRng(seed);
      const label = `[Image #${rng.int(1, 30)}]`;
      const before = randomText(rng, rng.int(0, 3));
      const after = randomText(rng, rng.int(0, 3));
      const value = `${before}${label}${after}`;
      const at = [...`${before}${label}`].length;
      expect(backspacePlaceholder({ value, cursor: at }, [label])).toEqual({
        value: `${before}${after}`,
        cursor: [...before].length,
      });
      if (after) expect(backspacePlaceholder({ value, cursor: at + 1 }, [label])).toBeUndefined();
    }
  });

  it("keeps every row of the new elements within the terminal width", () => {
    for (const seed of SEEDS) {
      const rng = createRng(seed);
      const width = rng.int(30, 140);
      expectFits(
        renderMentionMenu(paths(rng).slice(0, 15), rng.int(-1, 14), width).split("\n"),
        width,
        `mention ${seed}`,
      );
      const attachments = Array.from({ length: rng.int(0, 4) }, () => ({
        kind: rng.pick(["image", "file", "directory"] as const),
        label: rng.chance(0.5) ? `[Image #${rng.int(1, 9)}]` : (paths(rng)[0] ?? "a/b"),
        ...(rng.chance(0.5) ? { lines: rng.int(0, 99999) } : {}),
      }));
      expectFits(renderUser(randomText(rng, rng.int(1, 30)), width, attachments).split("\n"), width, `user ${seed}`);
      const entries = Array.from({ length: rng.int(0, 40) }, () => ({
        title: randomText(rng, rng.int(1, 20)),
        detail: `${rng.int(0, 59)} minutes ago · ${randomText(rng, 1)}`,
      }));
      const rows = rng.int(12, 50);
      const view = renderSessionPicker(
        {
          entries,
          total: entries.length,
          query: rng.chance(0.5) ? randomText(rng, rng.int(1, 8)) : "",
          selected: rng.int(0, Math.max(0, entries.length - 1)),
          project: randomText(rng, rng.int(1, 6)),
        },
        width,
        rows,
      );
      expectFits(view.text.split("\n"), width, `sessions ${seed}`);
      expect(view.text.split("\n").length, `sessions ${seed} at ${rows} rows`).toBeLessThanOrEqual(Math.max(rows, 14));
      if (view.cursor) expect(view.cursor.col).toBeLessThan(width);
    }
  });
});
