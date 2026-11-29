/**
 * A scripted ACP agent for the monkey test. It speaks ACP v1 over stdio like `agy acp` and answers
 * each prompt with a seeded random mix of streamed Markdown, tool calls, permission requests, plans,
 * reasoning and errors. A prompt may name the behaviour it wants, for example `[[tools]]`.
 *
 * Installed by the monkey test as an `agy` executable ahead of the real one on PATH.
 */
import { createInterface } from "node:readline";
import { createRng, type Rng, randomMarkdown, randomOutput, randomText } from "../../src/testing/random.ts";

type Json = Record<string, unknown>;

const args = process.argv.slice(2);
if (args[0] === "--version") {
  process.stdout.write("1.5.18\n");
  process.exit(0);
}
// Print mode, as agy's: report-only slash commands print a table; others need the interface.
if (args[0] === "-p") {
  const command = args[1] ?? "";
  if (/^\/(?:usage|quota)\b/u.test(command)) {
    process.stdout.write("Fake Models\tWeekly Limit Remaining\t90%\nFake Models\tFive Hour Limit Remaining\t75%\n");
    process.exit(0);
  }
  process.stderr.write(`error: ${command.split(" ")[0]} is not available in print mode\n`);
  process.exit(2);
}

const seed = Number(process.env.FAKE_AGENT_SEED ?? 1);
const speed = Number(process.env.FAKE_AGENT_SPEED ?? 1);
const cwd = process.cwd();

let nextRequestId = 1;
const pendingRequests = new Map<number, (result: Json) => void>();
let sessionId = "";
let promptCount = 0;
let modeId = "default";
const config = {
  model: "fake-fast",
  thought_level: "medium",
};
interface Running {
  cancelled: boolean;
  wake?: () => void;
}
let running: Running | undefined;
const history: Json[] = [];

function send(message: Json): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

function update(update: Json): void {
  const params = { sessionId, update };
  history.push(update);
  send({ method: "session/update", params });
}

function request(method: string, params: Json): Promise<Json> {
  const id = nextRequestId++;
  send({ id, method, params });
  return new Promise((resolve) => pendingRequests.set(id, resolve));
}

function configOptions(): Json[] {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: config.model,
      options: [
        { value: "fake-fast", name: "Fake Fast" },
        { value: "fake-deep", name: "Fake Deep" },
        { value: "fake-long-name", name: "Fake Model With A Rather Long Display Name" },
      ],
    },
    {
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: config.thought_level,
      options: ["low", "medium", "high"].map((value) => ({ value, name: value })),
    },
  ];
}

function sessionSetup(): Json {
  return {
    sessionId,
    modes: {
      currentModeId: modeId,
      availableModes: ["default", "accept-edits", "auto", "plan"].map((id) => ({ id, name: id })),
    },
    configOptions: configOptions(),
  };
}

const sleep = (ms: number, run: Running) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms / speed);
    run.wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });

async function stream(rng: Rng, run: Running, kind: "agent_message_chunk" | "agent_thought_chunk", text: string) {
  let at = 0;
  const chars = [...text];
  while (at < chars.length && !run.cancelled) {
    const size = rng.int(1, 60);
    update({ sessionUpdate: kind, content: { type: "text", text: chars.slice(at, at + size).join("") } });
    at += size;
    await sleep(rng.int(5, 40), run);
  }
}

/** Asks for permission like agy: allow once or deny; a denial ends the turn. */
async function permission(toolCall: Json): Promise<"allow" | "deny" | "cancelled"> {
  const result = await request("session/request_permission", {
    sessionId,
    toolCall,
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  });
  const outcome = (result.outcome ?? {}) as Json;
  if (outcome.outcome === "selected") return outcome.optionId === "allow" ? "allow" : "deny";
  return "cancelled";
}

async function toolCalls(rng: Rng, run: Running): Promise<"done" | "denied" | "cancelled"> {
  const count = rng.int(1, 5);
  for (let i = 0; i < count && !run.cancelled; i++) {
    const id = `call_${promptCount}_${i}`;
    const kind = rng.weighted({ read: 3, search: 2, edit: 3, execute: 3, think: 1, fetch: 1, other: 1 });
    const path = `${cwd}/src/${rng.pick(["app.ts", "tokenizer.ts", "深层/文件.md", "a very long directory name/with spaces/file.json"])}`;
    const needsPermission = (kind === "edit" || kind === "execute") && modeId !== "auto" && rng.chance(0.7);
    const command = rng.pick([
      "npm test",
      "ls -la",
      `grep -rn "${randomText(rng, 2)}" src`,
      "cat package.json | jq '.scripts' && echo done && echo more output to make this command quite long indeed",
    ]);
    const base: Json = {
      toolCallId: id,
      title: kind === "execute" ? command : `${kind} ${path}`,
      kind,
      status: "pending",
      locations: kind === "read" || kind === "edit" ? [{ path }] : [],
      rawInput: kind === "execute" ? { command } : { path },
    };
    // File content has no escape sequences, unlike program output.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing escape characters is the point
    const oldText = randomOutput(rng, rng.int(0, 12)).replace(/\x1b/gu, "");
    const newText = `${oldText}\n${randomMarkdown(rng, 1)}\n`;
    if (kind === "edit") base.content = [{ type: "diff", path, oldText, newText }];
    update({ sessionUpdate: "tool_call", ...base });
    await sleep(rng.int(20, 300), run);
    if (needsPermission) {
      const answer = await permission({ ...base });
      if (answer === "cancelled" || run.cancelled) return "cancelled";
      if (answer === "deny") {
        update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "failed" });
        return "denied";
      }
    }
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress" });
    await sleep(rng.int(50, 600), run);
    const failed = rng.chance(0.15);
    const content =
      kind === "edit"
        ? [{ type: "diff", path, oldText, newText }]
        : [
            {
              type: "content",
              content: { type: "text", text: randomOutput(rng, rng.int(0, kind === "execute" ? 40 : 6)) },
            },
          ];
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: failed ? "failed" : "completed", content });
    if (rng.chance(0.3)) await stream(rng, run, "agent_message_chunk", `${randomMarkdown(rng, 1)}\n\n`);
  }
  return run.cancelled ? "cancelled" : "done";
}

async function plan(rng: Rng, run: Running): Promise<void> {
  const steps = Array.from({ length: rng.int(2, 6) }, () => randomText(rng, rng.int(2, 10)));
  for (let done = 0; done <= steps.length && !run.cancelled; done++) {
    update({
      sessionUpdate: "plan",
      entries: steps.map((content, index) => ({
        content,
        priority: "medium",
        status: index < done ? "completed" : index === done ? "in_progress" : "pending",
      })),
    });
    await sleep(rng.int(100, 500), run);
  }
}

type Behaviour =
  | "markdown"
  | "long"
  | "table"
  | "tools"
  | "plan"
  | "thinking"
  | "slow"
  | "error"
  | "short"
  | "agents"
  | "background"
  | "question";

/** agy-style question: an `ask_question` call left pending, its text echo, and the end of the turn. */
async function question(rng: Rng, run: Running): Promise<void> {
  const id = `question_${promptCount}`;
  const questions = Array.from({ length: rng.int(1, 2) }, () => ({
    question: `${randomText(rng, rng.int(2, 8))}？`,
    options: Array.from({ length: rng.int(2, 4) }, () => randomText(rng, rng.int(1, 4))),
    is_multi_select: rng.chance(0.4),
  }));
  update({
    sessionUpdate: "tool_call",
    toolCallId: id,
    title: "Run ask_question",
    kind: "other",
    status: "in_progress",
    rawInput: { questions },
  });
  await sleep(rng.int(50, 300), run);
  update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "pending", rawInput: { questions } });
  const echo = questions
    .map((q) => `\n${q.question}\n${q.options.map((option, index) => `- [${index + 1}] ${option}\n`).join("")}`)
    .join("");
  await stream(rng, run, "agent_message_chunk", echo);
}

/** agy-style subagent launches: `invoke_subagent` calls that complete as soon as the agent has started. */
async function agents(rng: Rng, run: Running): Promise<void> {
  for (let i = 0; i < rng.int(1, 3) && !run.cancelled; i++) {
    const id = `agent_${promptCount}_${i}`;
    const rawInput = { Role: `${randomText(rng, 2)} Reader`, Prompt: randomText(rng, 12), TypeName: "research" };
    update({
      sessionUpdate: "tool_call",
      toolCallId: id,
      title: "Run invoke_subagent",
      kind: "other",
      status: "in_progress",
      rawInput,
    });
    await sleep(rng.int(100, 800), run);
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: rng.chance(0.1) ? "failed" : "completed" });
  }
}

/**
 * A command left running in the background: the turn goes on while it runs, and it may finish only after
 * the turn has ended.
 */
async function background(rng: Rng, run: Running): Promise<void> {
  const id = `bg_${promptCount}`;
  const command = rng.pick(["npm run dev", "for i in 1 2 3; do echo tick $i; sleep 1; done", "tail -f build.log"]);
  update({
    sessionUpdate: "tool_call",
    toolCallId: id,
    title: command,
    kind: "execute",
    status: "in_progress",
    rawInput: {
      CommandLine: command,
      WaitMsBeforeAsync: 500,
      toolSummary: `Run ${command.split(" ")[0]} in background`,
    },
  });
  await sleep(rng.int(200, 600), run);
  await stream(rng, run, "agent_message_chunk", `${randomText(rng, rng.int(3, 15))}\n\n`);
  const finish = () =>
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: id,
      status: "completed",
      rawOutput: { output: `Command exited with code 0.\n\nCommand output:\n${randomOutput(rng, 4)}\n`, exit_code: 0 },
    });
  if (rng.chance(0.5)) {
    await sleep(rng.int(300, 1500), run);
    finish();
  } else setTimeout(finish, rng.int(1000, 6000) / speed);
}

async function respond(text: string): Promise<Json> {
  promptCount++;
  const rng = createRng(seed * 1000 + promptCount);
  const run: Running = { cancelled: false };
  running = run;
  const named = /\[\[(\w+)\]\]/u.exec(text)?.[1] as Behaviour | undefined;
  const behaviour: Behaviour =
    named ??
    rng.weighted({
      markdown: 3,
      long: 1,
      table: 2,
      tools: 3,
      plan: 1,
      thinking: 1,
      slow: 1,
      error: 0.5,
      short: 2,
      agents: 1,
      background: 1,
      question: 1.5,
    });
  try {
    if (behaviour === "error") {
      await sleep(rng.int(50, 400), run);
      throw Object.assign(new Error("simulated agent failure"), { code: -32603 });
    }
    if (behaviour === "thinking" || rng.chance(0.2))
      await stream(rng, run, "agent_thought_chunk", randomText(rng, rng.int(5, 60)));
    if (behaviour === "plan") await plan(rng, run);
    if (behaviour === "agents") await agents(rng, run);
    if (behaviour === "background") await background(rng, run);
    if (behaviour === "question") {
      await question(rng, run);
      return { stopReason: run.cancelled ? "cancelled" : "end_turn" };
    }
    if (behaviour === "tools" || behaviour === "plan") {
      const outcome = await toolCalls(rng, run);
      if (outcome === "denied") return { stopReason: "end_turn" };
    }
    const body =
      behaviour === "long"
        ? Array.from({ length: rng.int(60, 160) }, (_, i) => `第${i + 1}行：${randomText(rng, rng.int(2, 8))}`).join(
            "\n",
          )
        : behaviour === "table"
          ? randomMarkdown(createRng(rng.int(1, 1e9)), rng.int(1, 3)).replace(
              /^/u,
              "| 列一 | 列二 | 列三 |\n|---|:-:|--:|\n| a | 中文内容 | `code` |\n\n",
            )
          : behaviour === "short"
            ? randomText(rng, rng.int(1, 12))
            : randomMarkdown(rng, rng.int(1, 8));
    if (behaviour === "slow") {
      for (const line of body.split("\n")) {
        if (run.cancelled) break;
        await stream(rng, run, "agent_message_chunk", `${line}\n`);
        await sleep(400, run);
      }
    } else await stream(rng, run, "agent_message_chunk", body);
    if (rng.chance(0.5)) update({ sessionUpdate: "usage_update", used: rng.int(1000, 900000), size: 1048576 });
    return { stopReason: run.cancelled ? "cancelled" : "end_turn" };
  } finally {
    if (running === run) running = undefined;
  }
}

async function handle(message: Json): Promise<void> {
  const id = message.id as number | string | undefined;
  const method = message.method as string | undefined;
  const params = (message.params ?? {}) as Json;
  if (method === undefined) {
    // A response to one of our requests.
    const resolve = pendingRequests.get(id as number);
    pendingRequests.delete(id as number);
    resolve?.((message.result ?? {}) as Json);
    return;
  }
  const reply = (result: Json) => send({ id, result });
  try {
    switch (method) {
      case "initialize":
        reply({
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            sessionCapabilities: { list: {}, load: {}, resume: {}, close: {} },
          },
          agentInfo: { name: "Fake ACP Agent", version: "1.5.18" },
          authMethods: [],
        });
        return;
      case "session/new":
        sessionId = `fake-${seed}-${Date.now()}`;
        history.length = 0;
        reply(sessionSetup());
        update({
          sessionUpdate: "available_commands_update",
          availableCommands: [
            { name: "compact", description: "Compact the conversation" },
            { name: "goal", description: "Set a goal" },
          ],
        });
        return;
      case "session/load":
        sessionId = String(params.sessionId);
        reply(sessionSetup());
        return;
      case "session/list":
        reply({
          sessions: sessionId ? [{ sessionId, cwd, title: "fake session", updatedAt: new Date().toISOString() }] : [],
        });
        return;
      case "session/set_mode":
        modeId = String(params.modeId);
        reply({});
        update({ sessionUpdate: "current_mode_update", currentModeId: modeId });
        return;
      case "session/set_config_option":
        if (params.configId === "model") config.model = String(params.value);
        if (params.configId === "thought_level") config.thought_level = String(params.value);
        reply({ configOptions: configOptions() });
        return;
      case "session/prompt": {
        const blocks = (params.prompt ?? []) as Json[];
        const text = blocks.map((block) => String(block.text ?? "")).join("");
        reply(await respond(text));
        return;
      }
      case "session/cancel":
        if (running) {
          running.cancelled = true;
          running.wake?.();
        }
        return;
      case "session/close":
        reply({});
        return;
      default:
        if (id !== undefined) send({ id, error: { code: -32601, message: `method not found: ${method}` } });
    }
  } catch (error) {
    if (id !== undefined) {
      send({ id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } });
    }
  }
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  try {
    void handle(JSON.parse(line) as Json);
  } catch {
    process.stderr.write(`unparsable line: ${line}\n`);
  }
});
lines.on("close", () => process.exit(0));
