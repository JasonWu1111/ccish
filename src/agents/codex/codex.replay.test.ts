import { describe, expect, it } from "vitest";
import { pick } from "../../core/json.ts";
import { summarizeTool } from "../../core/tool-summary.ts";
import type { ToolItem, Transcript } from "../../core/transcript.ts";
import { FIXTURE_CWD, readFixture, replay } from "../../testing/replay.ts";
import { toBlocks } from "../../ui/blocks.ts";
import { codex } from "./profile.ts";

const tools = (transcript: Transcript) => transcript.items.filter((item): item is ToolItem => item.kind === "tool");
const replies = (transcript: Transcript) =>
  transcript.items.flatMap((item) => (item.kind === "assistant" ? [item.text] : []));

describe("codex markdown reply", () => {
  const { transcript } = replay(codex, "markdown");

  it("streams one reply after the reasoning and ends the turn", () => {
    expect(transcript.items.map((item) => item.kind)).toEqual(["user", "thought", "assistant", "turn_end"]);
    expect(replies(transcript)[0]).toMatch(/^## /u);
    expect(transcript.items.at(-1)).toMatchObject({ kind: "turn_end", stopReason: "end_turn" });
    expect(transcript.turn.active).toBe(false);
  });

  it("reads the session's modes, models and commands", () => {
    expect(transcript.sessionId).toBeTruthy();
    expect(transcript.modes?.available.map((mode) => mode.id)).toEqual(["read-only", "auto", "auto-review", "plan"]);
    // The thread's model comes from a provider of the user's config, not from Codex's catalog: it is
    // kept first in the list, and without known efforts there is no effort option.
    expect(transcript.config.map((option) => option.category)).toEqual(["model"]);
    const model = transcript.config[0];
    expect(model?.values[0]?.value).toBe(model?.currentValue);
    expect(model?.values.length).toBeGreaterThan(1);
    expect(transcript.commands.map((command) => command.name)).toEqual(["compact", "review"]);
    expect(transcript.usage?.size).toBeGreaterThan(0);
  });
});

describe("codex bash", () => {
  const { transcript } = replay(codex, "bash");

  it("shows the command without its shell wrapper, with output and exit code", () => {
    const [command] = tools(transcript);
    expect(command && summarizeTool(command, FIXTURE_CWD)).toEqual({
      label: "Bash",
      argument: "seq 1 60",
      exitCode: 0,
    });
    expect(command?.status).toBe("completed");
    const output = command?.content[0];
    expect(output?.type === "text" && output.text.split("\n")).toHaveLength(60);
    expect(replies(transcript).join("")).toContain("60");
  });
});

describe("codex read", () => {
  const { transcript } = replay(codex, "read");

  it("folds commands that only read into the read summary, with relative paths", () => {
    const reads = tools(transcript).filter((item) => item.toolKind === "read");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((item) => item.status === "completed")).toBe(true);
    const paths = reads.flatMap((item) =>
      item.locations.map((location) => summarizeTool({ ...item, locations: [location] }, FIXTURE_CWD).argument),
    );
    expect(paths).toEqual(expect.arrayContaining(["README.md", "src/app.ts"]));
  });
});

describe("codex edit, approved", () => {
  const { events, transcript } = replay(codex, "edit-approve");

  it("asks with Codex's decisions, the diff placed at its line", () => {
    const request = events.find((event) => event.type === "permission_request");
    expect(request?.type === "permission_request" && request.options.map((option) => option.kind)).toEqual([
      "allow_once",
      "allow_always",
      "reject_once",
    ]);
    const edit = tools(transcript).find((item) => item.toolKind === "edit");
    const diff = edit?.content[0];
    expect(diff).toMatchObject({ type: "diff", path: "/workspace/src/app.ts" });
    expect(diff?.type === "diff" && diff.startLine).toBeGreaterThan(0);
    expect(diff?.type === "diff" && diff.newText).toContain("export function sub");
  });

  it("completes the edit as an update of the file", () => {
    const edit = tools(transcript).find((item) => item.toolKind === "edit");
    expect(edit?.status).toBe("completed");
    expect(edit?.rejected).toBe(false);
    expect(edit && summarizeTool(edit, FIXTURE_CWD)).toEqual({ label: "Update", argument: "src/app.ts" });
    expect(transcript.permission).toBeUndefined();
  });
});

describe("codex edit, rejected", () => {
  const { events, transcript } = replay(codex, "edit-reject");

  it("marks the declined edit rejected and the agent stops", () => {
    expect(events).toContainEqual(expect.objectContaining({ type: "permission_resolved", kind: "reject_once" }));
    const edit = tools(transcript).find((item) => item.toolKind === "edit");
    expect(edit).toMatchObject({ rejected: true, status: "failed" });
    expect(transcript.turn.active).toBe(false);
  });
});

describe("codex command that needs approval", () => {
  const { events, transcript } = replay(codex, "bash-approve");

  it("offers to allow commands with the same prefix, as Codex proposes", () => {
    const request = events.find((event) => event.type === "permission_request");
    expect(request?.type === "permission_request" && request.options[1]).toEqual({
      id: "acceptWithExecpolicyAmendment",
      name: "Yes, and don't ask again for `touch` commands",
      kind: "allow_always",
    });
    const approved = tools(transcript)
      .filter((item) => item.summary?.argument === "touch build.log")
      .at(-1);
    expect(approved?.status).toBe("completed");
  });
});

describe("codex interrupt", () => {
  it("ends a turn interrupted mid-reply as cancelled", () => {
    const { transcript } = replay(codex, "cancel");
    expect(transcript.items.at(-1)).toMatchObject({ kind: "turn_end", stopReason: "cancelled" });
  });

  it("interrupts a turn cancelled before it started, and keeps its prompt apart in history", () => {
    const { events, transcript } = replay(codex, "cancel-early");
    const ends = transcript.items.filter((item) => item.kind === "turn_end");
    expect(ends.map((item) => item.kind === "turn_end" && item.stopReason)).toEqual(["cancelled", "end_turn"]);
    const history = events.slice(events.findIndex((event) => event.type === "history_started"));
    expect(history).toContainEqual({ type: "notice", tone: "info", text: "Interrupted" });
  });
});

describe("codex reasoning", () => {
  it("streams reasoning as thoughts before the reply", () => {
    const { transcript } = replay(codex, "thinking");
    const kinds = transcript.items.map((item) => item.kind);
    expect(kinds).toContain("thought");
    expect(kinds.indexOf("thought")).toBeLessThan(kinds.indexOf("assistant"));
  });
});

describe("codex plan mode", () => {
  const { transcript } = replay(codex, "plan-mode");

  it("shows the proposed plan as a document and asks whether to implement it", () => {
    const plan = tools(transcript).find((item) => item.summary?.label === "Plan");
    expect(plan?.status).toBe("completed");
    expect(plan?.summary?.document?.markdown).toMatch(/sub/u);
    expect(plan?.summary?.questions?.[0]?.question).toBe("Implement this plan?");
    expect(plan?.summary?.answers).toBeUndefined();
  });
});

describe("codex question", () => {
  const { events, transcript } = replay(codex, "question");

  it("waits on the card within the turn and sends the answer back to it", () => {
    const asked = events.findIndex((event) => event.type === "question_request");
    const resolved = events.findIndex((event) => event.type === "question_resolved");
    expect(asked).toBeGreaterThan(-1);
    expect(resolved).toBeGreaterThan(asked);
    expect(transcript.asking).toBeUndefined();
    const question = tools(transcript).find((item) => item.summary?.label === "Question");
    expect(question?.summary?.answers?.[0]?.answer).toBeTruthy();
  });

  it("records the answer the way answered questions show", () => {
    const answers = toBlocks(transcript.items).find((block) => block.kind === "answers");
    expect(answers?.kind === "answers" && answers.answers).toHaveLength(1);
  });
});

describe("codex attachments", () => {
  const entries = readFixture("codex", "attachments");
  const start = entries.find((entry) => entry.dir === "out" && entry.msg.method === "turn/start");
  const input = pick(start?.msg.params, "input");
  const parts = Array.isArray(input) ? (input as { type?: string; url?: string; text?: string }[]) : [];

  it("sends images as data URLs and mentioned files as text inputs of their own", () => {
    expect(parts.map((part) => part.type)).toEqual(["text", "image", "text"]);
    expect(parts[1]?.url).toMatch(/^data:image\/png;base64,/u);
    expect(parts[2]?.text).toMatch(/^<file path="src\/app\.ts">\nexport function add/u);
  });

  it("shows them again as attachments in the resumed session", () => {
    const { transcript } = replay(codex, "attachments");
    const resumed = transcript.items.filter((item) => item.kind === "user").at(-1);
    expect(resumed?.kind === "user" && resumed.attachments).toEqual([
      { kind: "image", label: "[Image #1]" },
      { kind: "file", label: "src/app.ts", lines: 7 },
    ]);
    expect(resumed?.kind === "user" && resumed.text).not.toContain("<file");
  });
});

describe("codex steering", () => {
  const { events, transcript } = replay(codex, "steering");

  it("joins a message to the running turn after the command, before the reply", () => {
    const kinds = transcript.items.map((item) => (item.kind === "user" && item.steered ? "steered" : item.kind));
    expect(kinds.filter((kind) => kind === "turn_end")).toHaveLength(1);
    expect(kinds.indexOf("steered")).toBeGreaterThan(kinds.indexOf("tool"));
    expect(kinds.lastIndexOf("assistant")).toBeGreaterThan(kinds.indexOf("steered"));
    expect(events.filter((event) => event.type === "prompt_steered")).toHaveLength(1);
    expect(replies(transcript).at(-1)).toMatch(/banana/iu);
  });
});

describe("codex resume", () => {
  const { events, transcript } = replay(codex, "resume");

  it("replays the loaded thread between history markers", () => {
    const started = events.findIndex((event) => event.type === "history_started");
    const ended = events.findIndex((event) => event.type === "history_ended");
    expect(started).toBeGreaterThan(-1);
    expect(ended).toBeGreaterThan(started);
    const history = events.slice(started, ended);
    expect(history).toContainEqual(expect.objectContaining({ type: "message_chunk", role: "user" }));
    expect(history).toContainEqual(expect.objectContaining({ type: "message_chunk", role: "assistant" }));
    expect(transcript.replaying).toBe(false);
  });
});

describe("codex commands", () => {
  it("compacts the context with /compact", () => {
    const { transcript } = replay(codex, "compact");
    const users = transcript.items.flatMap((item) => (item.kind === "user" ? [item.text] : []));
    expect(users.at(-1)).toBe("/compact");
    expect(transcript.items).toContainEqual(expect.objectContaining({ kind: "notice", text: "Context compacted" }));
    expect(transcript.items.at(-1)).toMatchObject({ kind: "turn_end", stopReason: "end_turn" });
  });

  it("reviews the uncommitted changes with /review", () => {
    const { transcript } = replay(codex, "review");
    expect(transcript.items).toContainEqual(
      expect.objectContaining({ kind: "notice", text: expect.stringMatching(/^Code review started/u) }),
    );
    expect(replies(transcript).at(-1)).toMatch(/add/u);
    expect(transcript.items.at(-1)).toMatchObject({ kind: "turn_end", stopReason: "end_turn" });
  });
});

describe("codex subagent", () => {
  const { transcript } = replay(codex, "subagent");

  it("groups the launch as a background agent named by its task, and reports its end", () => {
    const blocks = toBlocks(transcript.items);
    const agents = blocks.find((block) => block.kind === "agents");
    expect(agents?.kind === "agents" && agents.items[0]?.summary?.agent?.name).toMatch(/^Read README\.md/u);
    const done = blocks.find((block) => block.kind === "subagent_done");
    expect(done).toMatchObject({ kind: "subagent_done", failed: false });
  });
});

describe("codex subagents (multi-agent v2)", () => {
  const blocks = toBlocks(replay(codex, "subagents").transcript.items);

  it("groups agents started together, named by their path", () => {
    const first = blocks.find((block) => block.kind === "agents");
    expect(first?.kind === "agents" && first.items.map((item) => item.summary?.agent?.name)).toEqual([
      "readme_summary",
      "app_exports_list",
    ]);
  });

  it("reports each end once, though Codex reports it twice", () => {
    // An agent ends only after it was started or given more work, and only once each time.
    const working = new Set<string>();
    let ends = 0;
    for (const block of blocks) {
      if (block.kind === "agents") for (const item of block.items) working.add(item.summary?.agent?.name ?? "");
      if (block.kind === "tool" && block.item.summary?.label === "Message agent")
        working.add(block.item.summary.argument ?? "");
      if (block.kind === "subagent_done") {
        expect(working.has(block.name)).toBe(true);
        working.delete(block.name);
        ends++;
      }
    }
    expect(ends).toBeGreaterThan(1);
  });
});

describe("codex Approve for me", () => {
  const entries = readFixture("codex", "auto-review");
  const { events, transcript } = replay(codex, "auto-review");

  it("sends Codex's automatic reviewer with the turn, and the reviewer answers in the user's place", () => {
    const start = entries.find((entry) => entry.dir === "out" && entry.msg.method === "turn/start");
    expect(pick(start?.msg.params, "approvalsReviewer")).toBe("auto_review");
    expect(entries.some((entry) => entry.msg.method === "item/autoApprovalReview/completed")).toBe(true);
    expect(events.some((event) => event.type === "permission_request")).toBe(false);
    const command = tools(transcript).find((item) => item.summary?.label === "Bash");
    expect(command?.status).toBe("completed");
  });
});
