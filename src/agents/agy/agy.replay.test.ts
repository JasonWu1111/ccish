import { describe, expect, it } from "vitest";
import { summarizeTool } from "../../core/tool-summary.ts";
import type { ToolItem } from "../../core/transcript.ts";
import { FIXTURE_CWD, replay } from "../../testing/replay.ts";
import { stripAnsi } from "../../ui/ansi.ts";
import { toBlocks } from "../../ui/blocks.ts";
import { renderBlock } from "../../ui/render.ts";
import { parseCommandOutput } from "./normalize.ts";
import { agy } from "./profile.ts";

const tools = (items: { kind: string }[]) => items.filter((item): item is ToolItem => item.kind === "tool");
const blocks = (transcript: { items: Parameters<typeof toBlocks>[0] }) => toBlocks(transcript.items);

describe("agy markdown reply", () => {
  const { transcript } = replay(agy, "markdown");

  it("joins streamed chunks into one user message and one reply", () => {
    const kinds = transcript.items.map((item) => item.kind);
    expect(kinds.filter((kind) => kind === "user")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "assistant")).toHaveLength(1);
    const reply = transcript.items.find((item) => item.kind === "assistant");
    expect(reply?.kind === "assistant" && reply.text).toMatch(/^## /u);
  });

  it("keeps reasoning separate from the reply and ends the turn", () => {
    expect(transcript.items.some((item) => item.kind === "thought")).toBe(true);
    expect(transcript.items.at(-1)).toMatchObject({ kind: "turn_end", stopReason: "end_turn" });
    expect(transcript.turn.active).toBe(false);
  });

  it("reads session modes, model config, commands, title and usage", () => {
    expect(transcript.modes?.current).toBe("default");
    expect(transcript.modes?.available.map((mode) => mode.id)).toEqual(["default", "accept-edits", "auto", "plan"]);
    expect(transcript.config.find((option) => option.id === "model")?.currentValue).toBeTruthy();
    expect(transcript.commands.length).toBeGreaterThan(0);
    expect(transcript.title).toBeTruthy();
    expect(transcript.usage?.size).toBeGreaterThan(0);
  });
});

describe("agy read", () => {
  const { transcript } = replay(agy, "read");

  it("shows both reads as completed read calls with relative paths", () => {
    const reads = tools(transcript.items);
    expect(reads.map((item) => [item.toolKind, item.status])).toEqual([
      ["read", "completed"],
      ["read", "completed"],
    ]);
    expect(reads.map((item) => summarizeTool(item, FIXTURE_CWD))).toEqual([
      { label: "Read", argument: "README.md" },
      { label: "Read", argument: "src/app.ts" },
    ]);
  });
});

describe("agy edit, approved", () => {
  const { events, transcript } = replay(agy, "edit-approve");

  it("asks for permission with a diff placed in the whole file", () => {
    const request = events.find((event) => event.type === "permission_request");
    expect(request?.type === "permission_request" && request.options.map((o) => o.kind)).toEqual([
      "allow_once",
      "reject_once",
    ]);
    const diff = request?.type === "permission_request" ? request.tool?.content?.[0] : undefined;
    expect(diff).toMatchObject({ type: "diff", path: "/workspace/src/app.ts", startLine: 1 });
    expect(diff?.type === "diff" && diff.newText).toContain("export function sub");
    expect(diff?.type === "diff" && diff.newText).toContain("export function mul");
  });

  it("completes the edit and labels it as an update of the file", () => {
    const edit = tools(transcript.items).find((item) => item.toolKind === "edit");
    expect(edit?.status).toBe("completed");
    expect(edit?.rejected).toBe(false);
    expect(edit && summarizeTool(edit, FIXTURE_CWD)).toEqual({ label: "Update", argument: "src/app.ts" });
    expect(transcript.permission).toBeUndefined();
  });
});

describe("agy edit, rejected", () => {
  const { transcript } = replay(agy, "edit-reject");

  it("marks the declined call as rejected and ends the turn", () => {
    const declined = tools(transcript.items).filter((item) => item.rejected);
    expect(declined).toHaveLength(1);
    expect(declined[0]?.status).toBe("failed");
    expect(transcript.items.at(-1)).toMatchObject({ kind: "turn_end" });
  });
});

describe("agy command", () => {
  const { transcript } = replay(agy, "bash");

  it("shows the command line, the cleaned output and the exit code", () => {
    const command = tools(transcript.items).find((item) => item.toolKind === "execute");
    expect(command?.summary).toMatchObject({ label: "Bash", argument: "seq 1 60", exitCode: 0 });
    const output = command?.content[0];
    expect(output?.type === "text" && output.text.split("\n")).toEqual(
      Array.from({ length: 60 }, (_, i) => String(i + 1)),
    );
  });
});

describe("agy plan", () => {
  const { events, transcript } = replay(agy, "plan");

  it("turns update_steps calls into plan updates instead of tool rows", () => {
    const plans = events.filter((event) => event.type === "plan");
    expect(plans.length).toBeGreaterThanOrEqual(3);
    expect(plans[0]?.type === "plan" && plans[0].entries.map((entry) => entry.status)).toEqual([
      "in_progress",
      "pending",
      "pending",
    ]);
    expect(plans.at(-1)?.type === "plan" && plans.at(-1)?.entries.every((e) => e.status === "completed")).toBe(true);
    expect(tools(transcript.items).every((item) => item.title !== "Run update_steps")).toBe(true);
  });
});

describe("agy cancel", () => {
  const { events, transcript } = replay(agy, "cancel");

  it("ends the turn as cancelled after the cancel request", () => {
    const types = events.map((event) => event.type);
    expect(types.indexOf("cancel_requested")).toBeLessThan(types.lastIndexOf("turn_ended"));
    expect(transcript.items.at(-1)).toMatchObject({ kind: "turn_end", stopReason: "cancelled" });
  });
});

describe("agy cancel before any output", () => {
  const { events } = replay(agy, "cancel-early");

  it("ends a turn cancelled before the agent sent anything, and the next turn still answers", () => {
    const ends = events.flatMap((event) => (event.type === "turn_ended" ? [event.stopReason] : []));
    expect(ends.slice(0, 3)).toEqual(["cancelled", "cancelled", "end_turn"]);
    const first = events.findIndex((event) => event.type === "turn_ended");
    const before = events.slice(0, first);
    expect(before.some((event) => event.type === "message_chunk" || event.type === "tool_call")).toBe(false);
  });

  it("keeps the cancelled prompts and joins them to the next one, as loading the session shows", () => {
    const start = events.findIndex((event) => event.type === "history_started");
    const replayed = events.slice(start).filter((event) => event.type === "message_chunk" && event.role === "user");
    const text = replayed.map((event) => (event.type === "message_chunk" ? event.text : "")).join("");
    expect(text).toContain("about the cursor in a terminal.Do not call any tools. Write a 2000-word essay about tabs");
    expect(text.endsWith("Reply only: OK")).toBe(true);
  });
});

describe("agy resume", () => {
  const { events, transcript } = replay(agy, "resume");

  it("replays the loaded history between history markers", () => {
    const start = events.findIndex((event) => event.type === "history_started");
    const end = events.findIndex((event) => event.type === "history_ended");
    expect(start).toBeGreaterThan(-1);
    const replayed = events.slice(start, end).filter((event) => event.type === "message_chunk");
    expect(replayed.map((event) => event.type === "message_chunk" && event.role)).toEqual(["user", "assistant"]);
    expect(transcript.replaying).toBe(false);
  });
});

describe("parseCommandOutput", () => {
  it("strips the header and CRLF endings and reads the exit code", () => {
    const raw = "Created At: x\nCompleted At: y\nCommand exited with code 2.\n\nCommand output:\na\r\nb\r\n";
    expect(parseCommandOutput(raw)).toEqual({ text: "a\nb", exitCode: 2 });
  });
});

describe("agy subagents", () => {
  const { transcript } = replay(agy, "subagent");

  it("shows the invoke_subagent calls as one group of launched agents named by role", () => {
    const blocks = toBlocks(transcript.items);
    const agents = blocks.find((block) => block.kind === "agents");
    expect(agents?.kind === "agents" && agents.items.map((item) => item.summary?.agent?.name)).toEqual([
      "README Reader",
      "App Exports Analyzer",
    ]);
    const text = stripAnsi(
      renderBlock(agents as NonNullable<typeof agents>, {
        cwd: FIXTURE_CWD,
        width: 80,
        agentName: "Antigravity",
        tick: 0,
      }),
    );
    expect(text.split("\n")).toEqual([
      "⏺ 2 background agents launched",
      "   ├ README Reader · research",
      "   └ App Exports Analyzer · research",
    ]);
  });

  it("shows links to local files by their text alone", () => {
    const reply = blocks(transcript)
      .filter((block) => block.kind === "assistant")
      .at(-1);
    const text = stripAnsi(
      renderBlock(reply as NonNullable<typeof reply>, {
        cwd: FIXTURE_CWD,
        width: 100,
        agentName: "Antigravity",
        tick: 0,
      }),
    );
    expect(text).toContain("README.md");
    expect(text).not.toContain("file://");
  });
});

describe("agy background command", () => {
  const { transcript } = replay(agy, "background");
  const context = { cwd: FIXTURE_CWD, width: 100, agentName: "Antigravity", tick: 0 };

  it("marks the command as running in the background once agy moves on, and reports when it ends", () => {
    const command = tools(transcript.items).find((item) => item.toolKind === "execute");
    expect(command).toMatchObject({ background: true, status: "completed" });
    const list = blocks(transcript);
    const done = list.find((block) => block.kind === "background_done");
    expect(done && stripAnsi(renderBlock(done, context))).toBe(
      '⏺ Background command "Run background tick loop" completed (exit code 0)',
    );
    const tool = list.find((block) => block.kind === "tool" && block.item.toolKind === "execute");
    expect(tool && stripAnsi(renderBlock(tool, context)).split("\n")[0]).toMatch(/^⏺ Bash\(for i in 1 2 3/u);
  });

  it("names agy's schedule and manage_task tools", () => {
    const labels = tools(transcript.items).map((item) => summarizeTool(item, FIXTURE_CWD).label);
    expect(labels).toContain("Schedule");
    expect(labels).toContain("Task");
  });
});

describe("agy question", () => {
  const { transcript } = replay(agy, "question");

  it("reads ask_question as a question with its options and drops agy's text copy of it", () => {
    const question = tools(transcript.items).find((item) => item.summary?.questions);
    expect(question?.summary?.questions).toEqual([
      {
        // The question as agy asked it in the recorded fixture.
        question: "这个项目要用 TypeScript 还是 JavaScript？",
        options: [{ label: "(Recommended) TypeScript" }, { label: "JavaScript" }],
        multiSelect: false,
      },
    ]);
    const replies = transcript.items.filter((item) => item.kind === "assistant");
    expect(replies.map((item) => (item.kind === "assistant" ? item.text : ""))).not.toContainEqual(
      expect.stringContaining("- [1]"),
    );
    expect(blocks(transcript).map((block) => block.kind)).toEqual(["user", "turn_end"]);
  });
});

describe("agy attachments", () => {
  const { transcript } = replay(agy, "attachments");
  const users = transcript.items.filter((item) => item.kind === "user");

  it("keeps the replayed message text clean and lists the files under it", () => {
    const replayed = users.at(-1);
    // The end of the prompt text the fixture was recorded with.
    expect(replayed?.kind === "user" && replayed.text.endsWith("说明这个项目。")).toBe(true);
    expect(replayed?.kind === "user" && replayed.attachments?.map((attachment) => attachment.label)).toEqual([
      `${FIXTURE_CWD}/src/app.ts`,
      `${FIXTURE_CWD}/README.md`,
    ]);
  });
});

describe("agy session details", () => {
  it("names the user's plan from the session response", () => {
    expect(replay(agy, "markdown").transcript.subscription).toBe("Google AI Ultra");
  });
});
