import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../core/events.ts";
import { formatShellRecord } from "../core/shell.ts";
import { initialTranscript, reduce, type Transcript } from "../core/transcript.ts";
import { settledCount, toBlocks } from "./blocks.ts";
import { backspace, commandQuery, continuesLine, EMPTY_EDITOR, insert, moveCursor } from "./input.ts";

function run(events: AgentEvent[]): Transcript {
  return events.reduce(reduce, initialTranscript());
}

describe("toBlocks", () => {
  it("hides reasoning and groups consecutive reads", () => {
    const transcript = run([
      { type: "turn_started", prompt: "hi", at: 0 },
      { type: "thought_chunk", text: "hmm" },
      { type: "tool_call", id: "r1", fields: { kind: "read", status: "completed" } },
      { type: "tool_call", id: "r2", fields: { kind: "search", status: "completed" } },
      { type: "message_chunk", role: "assistant", text: "done" },
    ]);
    expect(toBlocks(transcript.items).map((block) => block.kind)).toEqual(["user", "reads", "assistant"]);
  });
});

describe("questions asked within a turn", () => {
  const asked: AgentEvent[] = [
    { type: "turn_started", prompt: "hi", at: 0 },
    {
      type: "tool_call",
      id: "q1",
      fields: {
        kind: "other",
        status: "pending",
        summary: {
          label: "Question",
          questions: [{ question: "Which language?", options: [{ label: "TypeScript" }], multiSelect: false }],
        },
      },
    },
    { type: "question_request", requestId: "7", toolCallId: "q1" },
  ];
  const answered = (answers: { question: string; answer: string }[]): AgentEvent[] => [
    { type: "question_resolved", requestId: "7" },
    {
      type: "tool_call_update",
      id: "q1",
      fields: {
        status: "completed",
        summary: {
          label: "Question",
          questions: [{ question: "Which language?", options: [{ label: "TypeScript" }], multiSelect: false }],
          answers,
        },
      },
    },
  ];

  it("keeps the request open until it is answered, or the turn ends", () => {
    const waiting = run(asked);
    expect(waiting.asking).toEqual({ requestId: "7", toolCallId: "q1" });
    expect(run([...asked, ...answered([])]).asking).toBeUndefined();
    expect(reduce(waiting, { type: "turn_ended", stopReason: "cancelled", at: 1 }).asking).toBeUndefined();
  });

  it("shows the answers as the answer record, and withdrawn questions not at all", () => {
    const record = toBlocks(
      run([...asked, ...answered([{ question: "Which language?", answer: "TypeScript" }])]).items,
    );
    expect(record.map((block) => block.kind)).toEqual(["user", "answers"]);
    expect(toBlocks(run([...asked, ...answered([])]).items).map((block) => block.kind)).toEqual(["user"]);
  });
});

describe("settledCount", () => {
  it("keeps the streaming reply and open tools out of the scrollback while the turn runs", () => {
    const transcript = run([
      { type: "turn_started", prompt: "hi", at: 0 },
      { type: "message_chunk", role: "assistant", text: "partial" },
    ]);
    const blocks = toBlocks(transcript.items);
    expect(settledCount(blocks, transcript)).toBe(1);
    const withTool = reduce(transcript, {
      type: "tool_call",
      id: "e1",
      fields: { kind: "edit", status: "in_progress" },
    });
    expect(settledCount(toBlocks(withTool.items), withTool)).toBe(2);
  });

  it("settles everything once the turn ends", () => {
    const transcript = run([
      { type: "turn_started", prompt: "hi", at: 0 },
      { type: "tool_call", id: "e1", fields: { kind: "edit", status: "in_progress" } },
      { type: "turn_ended", stopReason: "end_turn", at: 1 },
    ]);
    const blocks = toBlocks(transcript.items);
    expect(settledCount(blocks, transcript)).toBe(blocks.length);
    expect(transcript.items.find((item) => item.kind === "tool")).toMatchObject({
      status: "failed",
      interrupted: true,
    });
  });
});

describe("line editor", () => {
  it("inserts, moves and deletes by code point", () => {
    let state = insert(EMPTY_EDITOR, "你好");
    state = moveCursor(state, -1);
    state = insert(state, "a");
    expect(state).toEqual({ value: "你a好", cursor: 2 });
    expect(backspace(state)).toEqual({ value: "你好", cursor: 1 });
  });

  it("turns a trailing backslash into a newline", () => {
    expect(continuesLine(insert(EMPTY_EDITOR, "line\\"))).toEqual({ value: "line\n", cursor: 5 });
    expect(continuesLine(insert(EMPTY_EDITOR, "line"))).toBeUndefined();
  });

  it("recognises a bare slash command", () => {
    expect(commandQuery("/com")).toBe("com");
    expect(commandQuery("/compact now")).toBeUndefined();
    expect(commandQuery("hello")).toBeUndefined();
  });
});

describe("shell blocks", () => {
  const record = formatShellRecord({ command: "ls", stdout: "a\n", stderr: "", exitCode: 0 });

  it("keeps a running command live and hides the message that carried its result to the agent", () => {
    let state = run([{ type: "shell_started", command: "ls" }]);
    expect(settledCount(toBlocks(state.items), state)).toBe(0);
    state = reduce(state, { type: "shell_finished", output: "a\n", exitCode: 0 });
    state = reduce(state, { type: "turn_started", prompt: record, at: 0 });
    expect(toBlocks(state.items).map((block) => block.kind)).toEqual(["shell"]);
  });

  it("shows a replayed shell message as the command and its output", () => {
    const state = run([{ type: "message_chunk", role: "user", text: record }]);
    const blocks = toBlocks(state.items);
    expect(blocks[0]).toMatchObject({ kind: "shell", command: "ls", output: "a" });
  });
});

describe("background commands", () => {
  const start: AgentEvent[] = [
    { type: "turn_started", prompt: "run it", at: 0 },
    { type: "tool_call", id: "b1", fields: { kind: "execute", status: "in_progress", title: "npm run dev" } },
  ];

  it("counts a command as backgrounded once the agent moves on, and keeps it through the turn end", () => {
    let state = run([...start, { type: "message_chunk", role: "assistant", text: "started" }]);
    expect(state.items[1]).toMatchObject({ kind: "tool", background: true, status: "in_progress" });
    // The backgrounded command moves to the scrollback; only the streaming reply after it stays live.
    expect(settledCount(toBlocks(state.items), state)).toBe(toBlocks(state.items).length - 1);
    state = reduce(state, { type: "turn_ended", stopReason: "end_turn", at: 1000 });
    expect(state.items.find((item) => item.kind === "tool")).toMatchObject({
      status: "in_progress",
      interrupted: false,
    });
    expect(state.items.at(-1)).toMatchObject({ kind: "turn_end", background: 1 });
    state = reduce(state, { type: "tool_call_update", id: "b1", fields: { status: "completed" } });
    expect(toBlocks(state.items).at(-1)).toMatchObject({ kind: "background_done", failed: false });
  });

  it("does not count a command the agent is still waiting on", () => {
    const state = run(start);
    expect(state.items[1]).toMatchObject({ kind: "tool", status: "in_progress" });
    expect(state.items[1]).not.toHaveProperty("background", true);
    const ended = reduce(state, { type: "turn_ended", stopReason: "end_turn", at: 1 });
    expect(ended.items[1]).toMatchObject({ status: "failed", interrupted: true });
  });

  it("stops background commands when the agent exits", () => {
    let state = run([...start, { type: "message_chunk", role: "assistant", text: "started" }]);
    state = reduce(state, { type: "agent_exited", message: "gone" });
    expect(state.items[1]).toMatchObject({ status: "failed", interrupted: true });
  });
});

describe("subagent launches", () => {
  it("groups consecutive launches into one block", () => {
    const agent = (id: string, name: string): AgentEvent => ({
      type: "tool_call",
      id,
      fields: { kind: "other", status: "completed", summary: { label: "Agent", argument: name, agent: { name } } },
    });
    const state = run([{ type: "turn_started", prompt: "go", at: 0 }, agent("a1", "Reader"), agent("a2", "Writer")]);
    const blocks = toBlocks(state.items);
    expect(blocks.map((block) => block.kind)).toEqual(["user", "agents"]);
  });
});
