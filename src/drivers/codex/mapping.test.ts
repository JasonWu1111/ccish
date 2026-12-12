import { describe, expect, it } from "vitest";
import { answersOfResponse, CodexTranslator, optionOfResponse } from "./events.ts";
import {
  changeDiffs,
  commandFields,
  configOptionsFor,
  diffHunks,
  mentionText,
  modeList,
  parseMention,
  parseModels,
  parseRequirements,
  presetOf,
  threadState,
  turnEndEvent,
  unwrapShell,
} from "./mapping.ts";

describe("unwrapShell", () => {
  it("takes the command out of the login shell Codex runs it in", () => {
    expect(unwrapShell("/bin/zsh -lc 'seq 1 5'")).toBe("seq 1 5");
    expect(unwrapShell(`/bin/zsh -lc "sed -n '1,240p' src/app.ts"`)).toBe("sed -n '1,240p' src/app.ts");
    expect(unwrapShell("bash -lc 'echo '\\''hi'\\'''")).toBe("echo 'hi'");
    expect(unwrapShell(`bash -c "echo \\"\\$HOME\\""`)).toBe('echo "$HOME"');
  });

  it("leaves other commands alone", () => {
    expect(unwrapShell("git status")).toBe("git status");
    expect(unwrapShell("shellcheck -c x")).toBe("shellcheck -c x");
  });
});

describe("commandFields", () => {
  const base = { type: "commandExecution", id: "c1", cwd: "/workspace", status: "completed" };

  it("shows a command that only reads files as a read of those files", () => {
    const fields = commandFields({
      ...base,
      command: `/bin/zsh -lc "sed -n '1,240p' src/app.ts"`,
      commandActions: [
        { type: "read", command: "sed -n '1,240p' src/app.ts", name: "app.ts", path: "/workspace/src/app.ts" },
      ],
      aggregatedOutput: "export function add() {}\n",
    });
    expect(fields.kind).toBe("read");
    expect(fields.locations).toEqual([{ path: "/workspace/src/app.ts" }]);
    expect(fields.summary).toBeUndefined();
  });

  it("shows a search as a search for its query", () => {
    const fields = commandFields({
      ...base,
      command: "/bin/zsh -lc 'rg -n add src'",
      commandActions: [{ type: "search", command: "rg -n add src", query: "add", path: "src" }],
    });
    expect(fields.kind).toBe("search");
    expect(fields.title).toBe("add");
  });

  it("shows anything else as a shell command with its output and exit code", () => {
    const fields = commandFields({
      ...base,
      command: "/bin/zsh -lc 'seq 1 3'",
      commandActions: [{ type: "unknown", command: "seq 1 3" }],
      aggregatedOutput: "1\n2\n3\n",
      exitCode: 0,
    });
    expect(fields.kind).toBe("execute");
    expect(fields.summary).toEqual({ label: "Bash", argument: "seq 1 3", exitCode: 0 });
    expect(fields.content).toEqual([{ type: "text", text: "1\n2\n3" }]);
  });

  it("marks a declined command as failed", () => {
    expect(commandFields({ ...base, status: "declined", command: "rm -rf build" }).status).toBe("failed");
  });
});

describe("diffHunks", () => {
  it("places each hunk at its line in the old file", () => {
    const diff = [
      "@@ -4,2 +4,6 @@",
      " ",
      "+export function sub(a: number, b: number): number {",
      "+  return a - b;",
      "+}",
      "+",
      " export function mul(a: number, b: number): number {",
      "@@ -20,1 +24,1 @@",
      "-old",
      "+new",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    expect(diffHunks("/workspace/src/app.ts", diff)).toEqual([
      {
        type: "diff",
        path: "/workspace/src/app.ts",
        oldText: "\nexport function mul(a: number, b: number): number {\n",
        newText:
          "\nexport function sub(a: number, b: number): number {\n  return a - b;\n}\n\nexport function mul(a: number, b: number): number {\n",
        startLine: 4,
      },
      { type: "diff", path: "/workspace/src/app.ts", oldText: "old\n", newText: "new\n", startLine: 20 },
    ]);
  });

  it("puts a pure insertion after the line its header names", () => {
    expect(diffHunks("a.ts", "@@ -3,0 +4,1 @@\n+added\n")[0]?.startLine).toBe(4);
  });

  it("treats added and deleted files as whole files", () => {
    expect(changeDiffs({ path: "/w/new.txt", kind: { type: "add" }, diff: "hello\n" })).toEqual([
      { type: "diff", path: "/w/new.txt", oldText: null, newText: "hello\n" },
    ]);
    expect(changeDiffs({ path: "/w/old.txt", kind: { type: "delete" }, diff: "bye\n" })).toEqual([
      { type: "diff", path: "/w/old.txt", oldText: "bye\n", newText: "", startLine: 1 },
    ]);
  });
});

describe("mentions", () => {
  it("wraps a mentioned file and reads it back with its line count", () => {
    const text = mentionText("file", "src/app.ts", "a\nb\n");
    expect(text).toBe('<file path="src/app.ts">\na\nb\n</file>');
    expect(parseMention(text)).toEqual({ kind: "file", label: "src/app.ts", lines: 2 });
    expect(parseMention(mentionText("directory", "src/", "x.ts\n"))).toMatchObject({ kind: "directory" });
    expect(parseMention("plain text")).toBeUndefined();
  });
});

describe("models and modes", () => {
  const models = parseModels([
    {
      id: "fast",
      displayName: "Fast",
      description: "Quick",
      hidden: false,
      isDefault: true,
      supportedReasoningEfforts: [
        { reasoningEffort: "low", description: "Light" },
        { reasoningEffort: "xhigh", description: "Deep" },
      ],
      defaultReasoningEffort: "low",
      inputModalities: ["text", "image"],
    },
    { id: "secret", displayName: "Secret", hidden: true, supportedReasoningEfforts: [], inputModalities: ["text"] },
  ]);

  it("offers the visible models and the current model's efforts", () => {
    const [model, effort] = configOptionsFor(models, "fast", undefined);
    expect(model?.category).toBe("model");
    expect(model?.values.map((value) => value.value)).toEqual(["fast"]);
    expect(effort).toMatchObject({ category: "thought_level", currentValue: "low" });
    expect(effort?.values.map((value) => value.name)).toEqual(["Low", "Extra high"]);
  });

  it("keeps a hidden or unknown current model in the list", () => {
    expect(configOptionsFor(models, "secret", undefined)[0]?.values.map((value) => value.value)).toEqual([
      "fast",
      "secret",
    ]);
    expect(configOptionsFor(models, "custom", undefined)[0]?.values[0]).toEqual({ value: "custom", name: "custom" });
  });

  it("names the preset of a sandbox and reviewer, and offers full access only when it is in use", () => {
    expect(presetOf({ type: "readOnly" })).toBe("read-only");
    expect(presetOf({ type: "workspaceWrite" }, "user")).toBe("auto");
    expect(presetOf({ type: "workspaceWrite" }, "auto_review")).toBe("auto-review");
    expect(presetOf({ type: "dangerFullAccess" })).toBe("full-access");
    expect(modeList(false).map((mode) => mode.id)).toEqual(["read-only", "auto", "auto-review", "plan"]);
    expect(modeList(true).map((mode) => mode.id)).toContain("full-access");
  });

  it("offers only the presets Codex's managed policy allows", () => {
    const requirements = parseRequirements({
      requirements: { allowedApprovalsReviewers: ["user"], allowedSandboxModes: ["read-only", "workspace-write"] },
    });
    expect(modeList(true, requirements).map((mode) => mode.id)).toEqual(["read-only", "auto", "plan"]);
    expect(modeList(false, parseRequirements({ requirements: null })).map((mode) => mode.id)).toContain("auto-review");
  });

  it("reads a thread's settings, plan mode included", () => {
    const state = threadState({
      thread: { id: "t1", name: "Fix the build" },
      model: "fast",
      reasoningEffort: "low",
      sandbox: { type: "readOnly" },
      collaborationMode: { mode: "plan" },
    });
    expect(state).toMatchObject({ threadId: "t1", preset: "read-only", planning: true, title: "Fix the build" });
  });
});

describe("turn ends", () => {
  it("maps the turn's status", () => {
    expect(turnEndEvent({ status: "completed" }, 5)).toEqual({ type: "turn_ended", stopReason: "end_turn", at: 5 });
    expect(turnEndEvent({ status: "interrupted" }, 5)).toMatchObject({ stopReason: "cancelled" });
    expect(
      turnEndEvent({ status: "failed", error: { message: "stream error", additionalDetails: "rate limited" } }, 5),
    ).toEqual({ type: "turn_failed", message: "stream error (rate limited)", at: 5 });
  });
});

describe("CodexTranslator", () => {
  it("streams messages once and keeps separate messages apart", () => {
    const translator = new CodexTranslator();
    translator.reset("t1");
    const delta = (itemId: string, value: string) =>
      translator.notification("item/agentMessage/delta", { threadId: "t1", itemId, delta: value });
    expect(delta("m1", "Hello")).toEqual([{ type: "message_chunk", role: "assistant", text: "Hello" }]);
    expect(translator.item({ type: "agentMessage", id: "m1", text: "Hello" }, "completed")).toEqual([]);
    expect(delta("m2", "Again")).toEqual([{ type: "message_chunk", role: "assistant", text: "\n\nAgain" }]);
  });

  it("shows Codex's plan as the task list", () => {
    const translator = new CodexTranslator();
    translator.reset("t1");
    expect(
      translator.notification("turn/plan/updated", {
        threadId: "t1",
        plan: [
          { step: "Read README.md", status: "completed" },
          { step: "Read src/app.ts", status: "inProgress" },
          { step: "Summarize", status: "pending" },
        ],
      }),
    ).toEqual([
      {
        type: "plan",
        entries: [
          { content: "Read README.md", status: "completed" },
          { content: "Read src/app.ts", status: "in_progress" },
          { content: "Summarize", status: "pending" },
        ],
      },
    ]);
  });

  it("notes what the automatic reviewer denies, and lets what it approves go ahead quietly", () => {
    const translator = new CodexTranslator();
    translator.reset("t1");
    const completed = (review: unknown) =>
      translator.notification("item/autoApprovalReview/completed", { threadId: "t1", review });
    expect(completed({ status: "approved", riskLevel: "low", rationale: "fine" })).toEqual([]);
    expect(
      completed({ status: "denied", riskLevel: "high", rationale: "Deletes files outside the workspace." }),
    ).toEqual([
      {
        type: "notice",
        tone: "warning",
        text: "Auto-review denied the request (risk: high): Deletes files outside the workspace.",
      },
    ]);
  });

  it("drops what other threads send", () => {
    const translator = new CodexTranslator();
    translator.reset("t1");
    expect(translator.notification("item/agentMessage/delta", { threadId: "t2", itemId: "m", delta: "x" })).toEqual([]);
  });

  it("shows each warning once", () => {
    const translator = new CodexTranslator();
    translator.reset("t1");
    const warn = () => translator.notification("warning", { threadId: "t1", message: "unknown setting" });
    expect(warn()).toEqual([{ type: "notice", tone: "warning", text: "unknown setting" }]);
    expect(warn()).toEqual([]);
  });

  it("asks for command approval with Codex's decisions and withdraws it with cancel", () => {
    const translator = new CodexTranslator();
    translator.reset("t1");
    const outcome = translator.serverRequest("7", "item/commandExecution/requestApproval", {
      threadId: "t1",
      itemId: "c1",
      command: "/bin/zsh -lc 'touch build.log'",
      proposedExecpolicyAmendment: ["touch"],
    });
    const request = outcome.events[0];
    expect(request).toMatchObject({ type: "permission_request", requestId: "7", toolCallId: "c1" });
    expect(request?.type === "permission_request" && request.options.map((option) => option.kind)).toEqual([
      "allow_once",
      "allow_always",
      "reject_once",
    ]);
    const respond = outcome.pending?.permissionResponse;
    expect(respond?.("accept")).toEqual({ decision: "accept" });
    expect(respond?.("acceptWithExecpolicyAmendment")).toEqual({
      decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["touch"] } },
    });
    expect(respond?.(undefined)).toEqual({ decision: "cancel" });
    expect(optionOfResponse({ decision: { acceptWithExecpolicyAmendment: {} } })).toBe("acceptWithExecpolicyAmendment");
    expect(optionOfResponse({ decision: "cancel" })).toBeUndefined();
  });

  it("puts questions on the card and sends the answers by question id", () => {
    const translator = new CodexTranslator();
    translator.reset("t1");
    const outcome = translator.serverRequest("9", "item/tool/requestUserInput", {
      threadId: "t1",
      itemId: "q",
      questions: [
        {
          id: "lang",
          header: "Language",
          question: "Which language?",
          isOther: true,
          isSecret: false,
          options: [{ label: "TypeScript", description: "Typed" }],
        },
      ],
    });
    expect(outcome.events.map((event) => event.type)).toEqual(["tool_call", "question_request"]);
    const pending = outcome.pending;
    if (!pending) throw new Error("no pending request");
    const answers = [{ question: "Which language?", answer: "TypeScript" }];
    const response = pending.questionsResponse?.(answers);
    expect(response).toEqual({ answers: { lang: { answers: ["TypeScript"] } } });
    expect(answersOfResponse(pending, response)).toEqual(answers);
    expect(translator.questionsClosed("9", pending, answers)[0]).toEqual({ type: "question_resolved", requestId: "9" });
  });

  it("declines MCP forms it cannot show, and asks about plain confirmations", () => {
    const translator = new CodexTranslator();
    translator.reset("t1");
    const form = translator.serverRequest("1", "mcpServer/elicitation/request", {
      threadId: "t1",
      serverName: "db",
      mode: "form",
      message: "Pick a table",
      requestedSchema: { type: "object", properties: { table: { type: "string" } } },
    });
    expect(form.reply).toEqual({ result: { action: "decline", content: null, _meta: null } });
    const confirm = translator.serverRequest("2", "mcpServer/elicitation/request", {
      threadId: "t1",
      serverName: "db",
      mode: "form",
      message: "Drop the table?",
      requestedSchema: { type: "object", properties: {} },
    });
    expect(confirm.events[0]).toMatchObject({ type: "permission_request", tool: { title: "Drop the table?" } });
  });
});
