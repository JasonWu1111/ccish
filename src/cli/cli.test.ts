import { describe, expect, it } from "vitest";
import { agy } from "../agents/agy/profile.ts";
import { BUILTIN_AGENTS } from "../agents/index.ts";
import type { SessionSummary } from "../core/events.ts";
import { parseShellRecord } from "../core/shell.ts";
import { initialTranscript } from "../core/transcript.ts";
import { builtinCommands } from "../ui/commands.ts";
import { ArgumentError, parseSessionArgs } from "./args.ts";
import { type ControlledSession, SessionController, type ShellRunner } from "./controller.ts";
import { launchArguments, UsageError } from "./interactive.tsx";
import type { ShellResult } from "./local-shell.ts";

describe("parseSessionArgs", () => {
  it("joins words into the prompt and reads options", () => {
    expect(parseSessionArgs(["fix", "the", "bug", "--model", "m1", "--add-dir=../x", "-c"])).toMatchObject({
      prompt: "fix the bug",
      model: "m1",
      addDirs: ["../x"],
      continue: true,
    });
  });

  it("treats --resume without a session id as a request for the list", () => {
    expect(parseSessionArgs(["--resume", "fix bug"]).resume).toBe(true);
    expect(parseSessionArgs(["--resume", "209458db-1da3-4f59-bc0e-d3bcb5b3e0ad"]).resume).toBe(
      "209458db-1da3-4f59-bc0e-d3bcb5b3e0ad",
    );
  });

  it("passes everything after -- to the agent", () => {
    expect(parseSessionArgs(["hi", "--", "--verbose", "x"])).toMatchObject({
      prompt: "hi",
      passthrough: ["--verbose", "x"],
    });
  });

  it("rejects unknown options and conflicting resume flags", () => {
    expect(() => parseSessionArgs(["--nope"])).toThrow(ArgumentError);
    expect(() => parseSessionArgs(["-c", "--resume"])).toThrow(ArgumentError);
  });
});

describe("launchArguments", () => {
  const base = {
    addDirs: [],
    skipPermissions: false,
    cwd: "/w",
    passthrough: [],
    print: false,
    version: "0",
    continue: false,
  };

  it("maps generic options to the agent's own flags", () => {
    expect(launchArguments(agy, { ...base, addDirs: ["lib"], skipPermissions: true })).toEqual([
      "--add-dir",
      "/w/lib",
      "--dangerously-skip-permissions",
    ]);
  });

  it("leaves directories to ACP when the agent has no launch flag for them", () => {
    const { addDir: _launchFlag, ...options } = agy.options;
    expect(launchArguments({ ...agy, options }, { ...base, addDirs: ["lib"] })).toEqual([]);
  });

  it("refuses options the agent does not support", () => {
    const bare = { ...agy, options: {} };
    expect(() => launchArguments(bare, { ...base, skipPermissions: true })).toThrow(UsageError);
  });
});

function fakeSession() {
  const calls: string[] = [];
  let finish: (() => void) | undefined;
  const session: ControlledSession = {
    prompt: ({ text }) => {
      calls.push(`prompt:${text}`);
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
    cancel: async () => {
      calls.push("cancel");
    },
    respondPermission: (id, option) => calls.push(`permission:${id}:${option}`),
    setMode: async (id) => {
      calls.push(`mode:${id}`);
    },
    setConfigOption: async (id, value) => {
      calls.push(`config:${id}=${value}`);
    },
    newSession: async () => {
      calls.push("new");
    },
  };
  return { session, calls, finish: () => finish?.() };
}

describe("SessionController", () => {
  it("queues messages sent during a turn and sends them after it", async () => {
    const controller = new SessionController();
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.submit("one");
    controller.dispatch({ type: "turn_started", prompt: "one", at: 0 });
    controller.submit("two");
    expect(controller.getState().queued).toEqual([{ kind: "prompt", text: "two", input: { text: "two" } }]);
    controller.dispatch({ type: "turn_ended", stopReason: "end_turn", at: 1 });
    fake.finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.calls).toEqual(["prompt:one", "prompt:two"]);
  });

  it("cancels at once, before the agent has sent anything, and again if the turn goes on", () => {
    const controller = new SessionController();
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.dispatch({ type: "turn_started", prompt: "one", at: 0 });
    controller.cancel();
    expect(fake.calls).toEqual(["cancel"]);
    controller.dispatch({ type: "message_chunk", role: "assistant", text: "hi" });
    controller.dispatch({ type: "message_chunk", role: "assistant", text: " there" });
    expect(fake.calls).toEqual(["cancel", "cancel"]);
  });

  it("cancels once when the agent ends the turn as asked", () => {
    const controller = new SessionController();
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.dispatch({ type: "turn_started", prompt: "one", at: 0 });
    controller.cancel();
    controller.cancel();
    controller.dispatch({ type: "turn_ended", stopReason: "cancelled", at: 1 });
    controller.dispatch({ type: "turn_started", prompt: "two", at: 2 });
    controller.dispatch({ type: "message_chunk", role: "assistant", text: "hi" });
    expect(fake.calls).toEqual(["cancel"]);
  });

  it("cycles to the next session mode", async () => {
    const controller = new SessionController();
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.dispatch({
      type: "session_ready",
      sessionId: "s",
      modes: {
        current: "b",
        available: [
          { id: "a", name: "A" },
          { id: "b", name: "B" },
        ],
      },
    });
    await controller.cycleMode();
    expect(fake.calls).toEqual(["mode:a"]);
  });

  it("refuses a handoff while a turn runs and omits the id of an unused session", () => {
    const controller = new SessionController();
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.dispatch({ type: "session_ready", sessionId: "s1" });
    expect(controller.requestHandoff("/usage")).toBe(true);
    expect(controller.handoff).toEqual({ text: "/usage" });
    controller.dispatch({ type: "turn_started", prompt: "hi", at: 0 });
    expect(controller.requestHandoff("/usage")).toBe(false);
    controller.dispatch({ type: "turn_ended", stopReason: "end_turn", at: 1 });
    expect(controller.requestHandoff("/mcp")).toBe(true);
    expect(controller.handoff).toEqual({ text: "/mcp", sessionId: "s1" });
  });

  it("starts a new session for /clear only when idle", async () => {
    const controller = new SessionController();
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.dispatch({ type: "turn_started", prompt: "hi", at: 0 });
    await controller.clearSession("/clear");
    expect(fake.calls).toEqual([]);
    controller.dispatch({ type: "turn_ended", stopReason: "end_turn", at: 1 });
    await controller.clearSession("/clear");
    expect(fake.calls).toEqual(["new"]);
  });

  it("replaces config value notes with fresh ones, keeping the rest when a read fails", async () => {
    const controller = new SessionController();
    controller.dispatch({
      type: "session_ready",
      sessionId: "s",
      config: [
        {
          id: "model",
          name: "Model",
          category: "model",
          currentValue: "fast",
          values: [
            { value: "fast", name: "Fast", note: { text: "load 30%" } },
            { value: "slow", name: "Slow", note: { text: "load 90%" } },
          ],
        },
        { id: "effort", name: "Effort", category: "thought_level", values: [{ value: "low", name: "Low" }] },
      ],
    });
    const categories: string[] = [];
    await controller.refreshOptionNotes("model", async (category) => {
      categories.push(category);
      return { fast: { text: "load 120%", tone: "warning" } };
    });
    expect(categories).toEqual(["model"]);
    const values = () => controller.getState().transcript.config.find((option) => option.id === "model")?.values;
    expect(values()).toEqual([
      { value: "fast", name: "Fast", note: { text: "load 120%", tone: "warning" } },
      { value: "slow", name: "Slow", note: { text: "load 90%" } },
    ]);
    await controller.refreshOptionNotes("model", async () => {
      throw new Error("offline");
    });
    await controller.refreshOptionNotes("model", async () => undefined);
    expect(values()?.[0]?.note).toEqual({ text: "load 120%", tone: "warning" });
    expect(controller.getState().transcript.config[1]?.values).toEqual([{ value: "low", name: "Low" }]);
  });
});

function fakeShell() {
  const commands: string[] = [];
  let finish: ((result: ShellResult) => void) | undefined;
  let interrupted = false;
  const shell: ShellRunner = {
    run: (command) => {
      commands.push(command);
      return new Promise<ShellResult>((resolve) => {
        finish = resolve;
      });
    },
    interrupt: () => {
      interrupted = true;
      finish?.({ output: "", stdout: "", stderr: "", exitCode: 130, interrupted: true });
    },
  };
  return {
    shell,
    commands,
    done: (output: string, exitCode = 0) =>
      finish?.({ output, stdout: output, stderr: "", exitCode, interrupted: false }),
    get interrupted() {
      return interrupted;
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("shell mode", () => {
  it("runs the command, shows its output, then passes the result to the agent", async () => {
    const runner = fakeShell();
    const controller = new SessionController(undefined, runner.shell);
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.runShell("ls");
    expect(controller.getState().shellRunning).toBe(true);
    expect(controller.getState().transcript.items.at(-1)).toMatchObject({ kind: "shell", status: "running" });
    runner.done("README.md\nsrc\n");
    await tick();
    expect(controller.getState().transcript.items.at(-1)).toMatchObject({
      kind: "shell",
      status: "done",
      output: "README.md\nsrc\n",
      exitCode: 0,
    });
    const prompt = fake.calls[0]?.replace(/^prompt:/u, "") ?? "";
    expect(parseShellRecord(prompt)).toEqual({ command: "ls", stdout: "README.md\nsrc", stderr: "", exitCode: 0 });
  });

  it("queues a shell command while a turn runs", async () => {
    const runner = fakeShell();
    const controller = new SessionController(undefined, runner.shell);
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.submit("hi");
    controller.dispatch({ type: "turn_started", prompt: "hi", at: 0 });
    controller.runShell("pwd");
    expect(controller.getState().queued).toEqual([{ kind: "shell", text: "pwd" }]);
    expect(runner.commands).toEqual([]);
    controller.dispatch({ type: "turn_ended", stopReason: "end_turn", at: 1 });
    fake.finish();
    await tick();
    expect(runner.commands).toEqual(["pwd"]);
  });

  it("sends queued input right after a cancel instead of dropping it", async () => {
    const controller = new SessionController();
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.submit("one");
    controller.dispatch({ type: "turn_started", prompt: "one", at: 0 });
    controller.dispatch({ type: "message_chunk", role: "assistant", text: "…" });
    controller.submit("two");
    controller.cancel();
    expect(fake.calls).toEqual(["prompt:one", "cancel"]);
    controller.dispatch({ type: "turn_ended", stopReason: "cancelled", at: 1 });
    fake.finish();
    await tick();
    expect(fake.calls).toEqual(["prompt:one", "cancel", "prompt:two"]);
  });

  it("hands queued input back for editing", () => {
    const controller = new SessionController();
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.submit("one");
    controller.dispatch({ type: "turn_started", prompt: "one", at: 0 });
    controller.submit("two");
    expect(controller.takeQueued()).toEqual([{ kind: "prompt", text: "two", input: { text: "two" } }]);
    expect(controller.getState().queued).toEqual([]);
  });

  it("stops a running command on cancel and does not message the agent", async () => {
    const runner = fakeShell();
    const controller = new SessionController(undefined, runner.shell);
    const fake = fakeSession();
    controller.attach(fake.session);
    controller.runShell("sleep 100");
    controller.cancel();
    await tick();
    expect(runner.interrupted).toBe(true);
    expect(controller.getState().transcript.items.at(-1)).toMatchObject({ kind: "shell", status: "interrupted" });
    expect(fake.calls).toEqual([]);
  });
});

describe("messages during a turn", () => {
  function steerable(accept: boolean) {
    const fake = fakeSession();
    const steered: string[] = [];
    const controller = new SessionController();
    controller.attach({
      ...fake.session,
      canSteer: true,
      steer: async ({ text }) => {
        steered.push(text);
        if (accept) controller.dispatch({ type: "prompt_steered", prompt: text });
        return accept;
      },
    });
    controller.submit("run the tests");
    controller.dispatch({ type: "turn_started", prompt: "run the tests", at: 0 });
    controller.dispatch({
      type: "tool_call",
      id: "t1",
      fields: { title: "npm test", kind: "execute", status: "in_progress" },
    });
    return { controller, fake, steered };
  }
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("waits in the queue until a tool call finishes, then joins the running turn", async () => {
    const { controller, fake, steered } = steerable(true);
    controller.submit("also check the lint");
    controller.submit("/compact", { command: true });
    expect(controller.getState().queued.map((entry) => entry.text)).toEqual(["also check the lint", "/compact"]);
    expect(steered).toEqual([]);
    controller.dispatch({ type: "tool_call_update", id: "t1", fields: { status: "completed" } });
    await flush();
    expect(steered).toEqual(["also check the lint"]);
    // A command waits for the end of the turn.
    expect(controller.getState().queued.map((entry) => entry.text)).toEqual(["/compact"]);
    const items = controller.getState().transcript.items;
    expect(items.at(-1)).toMatchObject({ kind: "user", text: "also check the lint", steered: true });
    expect(fake.calls).toEqual(["prompt:run the tests"]);
  });

  it("sends a message the agent did not take after the turn, as a prompt of its own", async () => {
    const { controller, fake, steered } = steerable(false);
    controller.submit("also check the lint");
    controller.dispatch({ type: "tool_call_update", id: "t1", fields: { status: "completed" } });
    await flush();
    expect(steered).toEqual(["also check the lint"]);
    expect(controller.getState().queued.map((entry) => entry.text)).toEqual(["also check the lint"]);
    controller.dispatch({ type: "turn_ended", stopReason: "end_turn", at: 1 });
    fake.finish();
    await flush();
    expect(fake.calls).toEqual(["prompt:run the tests", "prompt:also check the lint"]);
  });

  it("keeps the queue as it is for agents without steering", async () => {
    const fake = fakeSession();
    const controller = new SessionController();
    controller.attach(fake.session);
    controller.submit("one");
    controller.dispatch({ type: "turn_started", prompt: "one", at: 0 });
    controller.dispatch({
      type: "tool_call",
      id: "t1",
      fields: { title: "ls", kind: "execute", status: "in_progress" },
    });
    controller.submit("two");
    controller.dispatch({ type: "tool_call_update", id: "t1", fields: { status: "completed" } });
    await flush();
    expect(controller.getState().queued.map((entry) => entry.text)).toEqual(["two"]);
  });
});

describe("resuming a saved session", () => {
  it("starts the screen over and loads the chosen session", async () => {
    const fake = fakeSession();
    const loaded: string[] = [];
    const controller = new SessionController();
    controller.attach({
      ...fake.session,
      listSessions: async () => [{ sessionId: "s1", title: "earlier" }],
      loadSession: async (id) => {
        loaded.push(id);
      },
    });
    controller.dispatch({ type: "local_command", command: "/help", output: "…", tone: "info" });
    expect(await controller.listSessions()).toEqual([{ sessionId: "s1", title: "earlier" }]);
    await controller.resumeSession("s1", "/resume");
    expect(loaded).toEqual(["s1"]);
    const { transcript } = controller.getState();
    expect(transcript.items).toEqual([]);
    expect(transcript.generation).toBe(1);
  });

  it("refuses while a turn runs", async () => {
    const fake = fakeSession();
    const controller = new SessionController();
    controller.attach({ ...fake.session, loadSession: async () => {} });
    controller.submit("busy");
    controller.dispatch({ type: "turn_started", prompt: "busy", at: 0 });
    await controller.resumeSession("s1", "/resume");
    expect(controller.getState().transcript.items.at(-1)).toMatchObject({ kind: "local_command", tone: "error" });
  });
});

describe("native commands run without the interface", () => {
  it("records what the command printed, its columns aligned", async () => {
    const fake = fakeSession();
    const controller = new SessionController();
    controller.attach(fake.session);
    const done = await controller.runPrinted("/usage", async () => ({
      exitCode: 0,
      output: "Gemini Models\tWeekly Limit Remaining\t88%\nClaude and GPT models\tFive Hour Limit Remaining\t100%\n",
      needsInterface: false,
    }));
    expect(done).toBe(true);
    expect(controller.getState().transcript.items.at(-1)).toMatchObject({
      kind: "local_command",
      command: "/usage",
      tone: "info",
      output:
        "Gemini Models          Weekly Limit Remaining     88%\nClaude and GPT models  Five Hour Limit Remaining  100%",
    });
    expect(controller.getState().waiting).toBe(false);
  });

  it("hands the command to the interface when the agent says it needs it, and reports failures", async () => {
    const fake = fakeSession();
    const controller = new SessionController();
    controller.attach(fake.session);
    expect(
      await controller.runPrinted("/plugin", async () => ({ exitCode: 2, output: "error: …", needsInterface: true })),
    ).toBe(false);
    expect(controller.getState().transcript.items).toEqual([]);
    await controller.runPrinted("/credits", async () => ({
      exitCode: 1,
      output: "not signed in",
      needsInterface: false,
    }));
    expect(controller.getState().transcript.items.at(-1)).toMatchObject({ tone: "error", output: "not signed in" });
    await controller.runPrinted("/agents", async () => ({ exitCode: 0, output: "", needsInterface: false }));
    expect(controller.getState().transcript.items.at(-1)).toMatchObject({ output: "(no output)" });
  });

  it("waits while a turn runs", async () => {
    const fake = fakeSession();
    const controller = new SessionController();
    controller.attach(fake.session);
    controller.submit("busy");
    controller.dispatch({ type: "turn_started", prompt: "busy", at: 0 });
    let ran = false;
    await controller.runPrinted("/usage", async () => {
      ran = true;
      return { exitCode: 0, output: "x", needsInterface: false };
    });
    expect(ran).toBe(false);
    expect(controller.getState().transcript.items.at(-1)).toMatchObject({ kind: "local_command", tone: "error" });
  });
});

describe("stopping a command run without the interface", () => {
  it("stops it with Esc and says it was interrupted", async () => {
    const fake = fakeSession();
    const controller = new SessionController();
    controller.attach(fake.session);
    const running = controller.runPrinted(
      "/usage",
      (_command, signal) =>
        new Promise((resolve) =>
          signal.addEventListener("abort", () => resolve({ exitCode: 1, output: "", needsInterface: false })),
        ),
    );
    expect(controller.busy).toBe(true);
    controller.cancel();
    expect(await running).toBe(true);
    expect(controller.getState().transcript.items.at(-1)).toMatchObject({ command: "/usage", output: "Interrupted" });
    expect(controller.busy).toBe(false);
  });
});

describe("resume hint", () => {
  it("tells how to come back to a session that had messages, and nothing for an unused one", async () => {
    const { resumeHint } = await import("./interactive.tsx");
    const { initialTranscript, reduce } = await import("../core/transcript.ts");
    let state = reduce(initialTranscript(), { type: "session_ready", sessionId: "s-1" });
    expect(resumeHint(agy, state)).toBeUndefined();
    state = reduce(state, { type: "turn_started", prompt: "hi", at: 0 });
    expect(resumeHint(agy, state)).toBe("Resume this session with:\nccish agy --resume s-1");
  });
});

describe("remembered mode", () => {
  function withModes(preferred: string | undefined) {
    const fake = fakeSession();
    const saved: (string | undefined)[] = [];
    const controller = new SessionController(undefined, undefined, {
      mode: () => preferred,
      setMode: (mode) => saved.push(mode),
      sessionName: () => undefined,
      setSessionName: () => {},
    });
    controller.attach(fake.session);
    controller.dispatch({
      type: "session_ready",
      sessionId: "s",
      modes: {
        current: "default",
        available: [
          { id: "default", name: "Default" },
          { id: "auto", name: "Auto" },
        ],
      },
    });
    return { controller, fake, saved };
  }

  it("keeps the mode chosen with Shift+Tab", async () => {
    const { controller, saved } = withModes(undefined);
    await controller.cycleMode();
    expect(saved).toEqual(["auto"]);
  });

  it("puts a new session back in the remembered mode, if the agent offers it", async () => {
    const { controller, fake } = withModes("auto");
    await controller.applyPreferredMode();
    expect(fake.calls).toContain("mode:auto");
    const other = withModes("yolo");
    await other.controller.applyPreferredMode();
    expect(other.fake.calls.some((call) => call.startsWith("mode:"))).toBe(false);
  });
});

describe("native-interface commands", () => {
  // /resume and /add-dir may stay: ccish offers its own only when the agent can list sessions or add directories.
  it("leave out the commands ccish always runs itself", () => {
    const builtin = new Set(builtinCommands(initialTranscript()).map((command) => command.name));
    for (const profile of BUILTIN_AGENTS) {
      const names = (profile.native?.commands ?? []).flatMap((command) => [command.name, ...(command.aliases ?? [])]);
      expect(
        names.filter((name) => builtin.has(name)),
        profile.id,
      ).toEqual([]);
    }
  });
});

describe("renaming", () => {
  function ready(list: SessionSummary[] = [], names: Record<string, string> = {}) {
    const fake = fakeSession();
    const controller = new SessionController(undefined, undefined, {
      mode: () => undefined,
      setMode: () => {},
      sessionName: (id) => names[id],
      setSessionName: (id, name) => {
        names[id] = name;
      },
    });
    controller.attach({ ...fake.session, listSessions: async () => list });
    controller.dispatch({ type: "session_ready", sessionId: "s1" });
    return controller;
  }
  const lastLocal = (controller: SessionController) => {
    const item = controller.getState().transcript.items.at(-1);
    return item?.kind === "local_command" ? item : undefined;
  };

  it("takes the new name once the agent has it, and keeps it for the session", async () => {
    const names: Record<string, string> = {};
    const controller = ready([], names);
    await controller.renameSession("/rename Terminal layout", "Terminal layout", async () => true, "Could not rename");
    expect(controller.getState().transcript.title).toBe("Terminal layout");
    expect(controller.getState().transcript.name).toBe("Terminal layout");
    expect(names).toEqual({ s1: "Terminal layout" });
    expect(lastLocal(controller)?.output).toBe("Session renamed to: Terminal layout");
  });

  it("says so when the agent does not have it", async () => {
    const controller = ready();
    await controller.renameSession("/rename x", "x", async () => false, "Could not rename");
    expect(controller.getState().transcript.title).toBeUndefined();
    expect(lastLocal(controller)).toMatchObject({ output: "Could not rename", tone: "error" });
  });

  it("waits for the turn", async () => {
    const controller = ready();
    controller.dispatch({ type: "turn_started", prompt: "p", at: 0 });
    let ran = false;
    await controller.renameSession("/rename x", "x", async () => (ran = true), "Could not rename");
    expect(ran).toBe(false);
  });

  it("finds a loaded session's title in the session list", async () => {
    const controller = ready([{ sessionId: "s1", title: "From the list" }]);
    await controller.lookUpTitle();
    expect(controller.getState().transcript.title).toBe("From the list");
  });
});

describe("session names", () => {
  it("come back with a loaded session, and stay through a new one in its place", () => {
    const controller = new SessionController(undefined, undefined, {
      mode: () => undefined,
      setMode: () => {},
      sessionName: (id) => (id === "s1" ? "Terminal layout" : undefined),
      setSessionName: () => {},
    });
    controller.attach(fakeSession().session);
    controller.dispatch({ type: "session_ready", sessionId: "s1" });
    controller.restoreName();
    expect(controller.getState().transcript.name).toBe("Terminal layout");
    controller.dispatch({ type: "session_ready", sessionId: "s2" });
    expect(controller.getState().transcript.name).toBe("Terminal layout");
    controller.dispatch({ type: "session_switched" });
    expect(controller.getState().transcript.name).toBeUndefined();
  });
});
