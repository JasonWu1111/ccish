import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { client, methods } from "@agentclientprotocol/sdk";
import { detect } from "../src/agents/detect.ts";
import { BUILTIN_AGENTS } from "../src/agents/index.ts";
import type { AgentProfile } from "../src/agents/types.ts";
import { startAgentProcess } from "../src/drivers/acp/process.ts";
import { type Direction, tapStream } from "../src/drivers/acp/recording.ts";
import { resetWorkspace } from "./capture-claude/workspace.ts";
import { sanitizeEntries } from "./fixture-sanitize.ts";
import { solidPng } from "./solid-png.ts";

type PermissionPolicy = "approve" | "reject";

interface Step {
  prompt: string;
  /** Sends `session/cancel` this many milliseconds after the prompt. */
  cancelAfterMs?: number;
  /** Content blocks after the prompt text, such as images and files. */
  content?(cwd: string): unknown[];
  /** Adds a message to the running turn through the profile's steering extension. */
  steer?: { afterMs: number; text: string };
}

interface Scenario {
  name: string;
  permission: PermissionPolicy;
  steps: Step[];
  /** Restarts the agent and loads the session after the steps. */
  reload?: boolean;
  /** Session mode set before the first prompt, such as `plan`. */
  mode?: string;
  /** Recorded only for agents with this profile extension. */
  requires?: "steer";
}

const SCENARIOS: Scenario[] = [
  {
    name: "markdown",
    permission: "approve",
    steps: [
      {
        prompt:
          "Do not call any tools. Reply directly in Markdown with: a level-2 heading; a paragraph containing **bold** and `inline code`; a bulleted list of 3 items; a numbered list of 3 items; a table with 2 columns and 3 rows; a 5-line TypeScript code block; a one-sentence quote.",
      },
    ],
  },
  {
    name: "read",
    permission: "approve",
    steps: [{ prompt: "Read README.md and src/app.ts and summarize this project in one sentence." }],
  },
  {
    name: "edit-approve",
    permission: "approve",
    steps: [
      {
        prompt:
          "In src/app.ts, add a function sub(a: number, b: number) that returns a - b, below the add function. Edit the file directly.",
      },
    ],
  },
  {
    name: "edit-reject",
    permission: "reject",
    steps: [{ prompt: "Rename the mul function in src/app.ts to multiply. Edit the file directly." }],
  },
  {
    name: "bash",
    permission: "approve",
    steps: [{ prompt: "Run the command `seq 1 60`, then tell me what the last line of output is." }],
  },
  {
    name: "plan",
    permission: "approve",
    steps: [
      {
        prompt:
          "Do this in 3 steps: 1) read README.md; 2) read src/app.ts; 3) summarize how the two relate. Before you start, record these 3 steps with your task planning tool, and update their status as each step is done.",
      },
    ],
  },
  {
    name: "cancel",
    permission: "approve",
    steps: [
      { prompt: "Do not call any tools. Write a 2000-word essay about the cursor in a terminal.", cancelAfterMs: 8000 },
    ],
  },
  {
    // Cancels before the agent sends anything for the turn: right after the prompt, and a moment later;
    // then a plain turn shows the session still answers, and loading the session shows what it kept.
    name: "cancel-early",
    permission: "approve",
    reload: true,
    steps: [
      { prompt: "Do not call any tools. Write a 2000-word essay about the cursor in a terminal.", cancelAfterMs: 0 },
      { prompt: "Do not call any tools. Write a 2000-word essay about tabs in a terminal.", cancelAfterMs: 1500 },
      { prompt: "Do not call any tools. Reply only: OK" },
    ],
  },
  {
    name: "thinking",
    permission: "approve",
    steps: [
      {
        prompt:
          "Do not call any tools. Think it through carefully, then answer: how many numbers from 1 to 300 are multiples of 7 and contain the digit 3 when written in decimal?",
      },
    ],
  },
  {
    name: "subagent",
    permission: "approve",
    steps: [
      {
        prompt:
          "Start two subagents working in parallel: one reads README.md and summarizes it, the other reads src/app.ts and lists the exported functions. When both subagents are done, sum up their results in two sentences.",
      },
    ],
  },
  {
    name: "background",
    permission: "approve",
    steps: [
      {
        prompt:
          "Run the command `for i in 1 2 3 4 5 6; do echo tick $i; sleep 2; done` in the background. Do not wait for it to finish: first tell me it has started, then after a while check the background command's status and output, and once it has finished tell me its last line of output.",
      },
    ],
  },
  {
    name: "question",
    permission: "approve",
    steps: [
      {
        prompt:
          "Before you start, use your tool for asking the user questions to ask me a multiple-choice question: should this project use TypeScript or JavaScript? Give me two options to choose from. Once I answer, reply with only one line of hello world code in the language I chose, and do not modify any files.",
      },
    ],
  },
  {
    name: "plan-mode",
    permission: "approve",
    mode: "plan",
    steps: [
      {
        prompt:
          "In src/app.ts, add a function sub(a: number, b: number) that returns a - b, below the add function. Give a plan first, and make the change only after I confirm.",
      },
    ],
  },
  {
    name: "attachments",
    permission: "approve",
    steps: [
      {
        prompt:
          "Do not call any tools. What colour is the attached image? Then, from the attached src/app.ts content and the README.md link, describe this project in one sentence.",
        content: (cwd) => [
          { type: "image", mimeType: "image/png", data: solidPng(48, 32, [220, 40, 40]).toString("base64") },
          {
            type: "resource",
            resource: {
              uri: pathToFileURL(join(cwd, "src/app.ts")).href,
              text: readFileSync(join(cwd, "src/app.ts"), "utf8"),
            },
          },
          { type: "resource_link", uri: pathToFileURL(join(cwd, "README.md")).href, name: "README.md" },
        ],
      },
    ],
    reload: true,
  },
  {
    name: "steering",
    permission: "approve",
    requires: "steer",
    steps: [
      {
        prompt: "Run the command `sleep 10 && echo first`, then tell me the output in one sentence.",
        steer: { afterMs: 9000, text: "Also, end your reply with one more word: banana." },
      },
    ],
  },
  {
    name: "resume",
    permission: "approve",
    steps: [{ prompt: 'Remember these words: blue whale. Reply only "OK".' }],
    reload: true,
  },
];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string", default: "fixtures" }, agents: { type: "string" } },
});
/**
 * A module of a distribution that adds agents: `agents`, and optionally `streamOf`, by agent id, to
 * tell apart the text streams an agent interleaves in its recordings.
 */
interface AgentsModule {
  agents?: readonly AgentProfile[];
  streamOf?: Record<string, (params: Record<string, unknown>) => string | undefined>;
}
const extra: AgentsModule = values.agents ? await import(pathToFileURL(resolve(values.agents)).href) : {};
const [agentId, ...names] = positionals;
const profile = [...BUILTIN_AGENTS, ...(extra.agents ?? [])].find((candidate) => candidate.id === agentId);
if (!profile) {
  console.error(`usage: tsx scripts/record-acp.ts <agent> [scenario ...] [--agents <module>] [--out <dir>]`);
  process.exit(2);
}
const detection = await detect(profile);
if (!detection.path) {
  console.error(`${profile.id} not found`);
  process.exit(1);
}
const selected = (names.length === 0 ? SCENARIOS : SCENARIOS.filter((s) => names.includes(s.name))).filter(
  (scenario) => !scenario.requires || profile.extensions?.[scenario.requires],
);

const home = homedir();

interface Entry {
  t: number;
  dir: Direction | "note";
  msg: unknown;
}

async function runSession(
  scenario: Scenario,
  cwd: string,
  entries: Entry[],
  started: number,
  sessionToLoad?: string,
): Promise<string | undefined> {
  const agent = startAgentProcess({
    command: detection.path as string,
    args: profile?.launchArgs ?? [],
    cwd,
    env: process.env,
    logFile: join(home, ".ccish", "logs", `record-${profile?.id}-${scenario.name}.log`),
  });
  const note = (msg: unknown) => entries.push({ t: Math.round(performance.now() - started), dir: "note", msg });
  const stream = tapStream(agent.stream, (dir, msg) =>
    entries.push({ t: Math.round(performance.now() - started), dir, msg }),
  );
  const app = client({ name: "ccish-recorder" })
    .onNotification(methods.client.session.update, () => {})
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      const wanted =
        scenario.permission === "approve" ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
      const option = params.options.find((o) => wanted.includes(o.kind)) ?? params.options[0];
      if (!option) return { outcome: { outcome: "cancelled" } };
      return { outcome: { outcome: "selected", optionId: option.optionId } };
    })
    .onRequest(methods.client.fs.readTextFile, ({ params }) => {
      const lines = readFileSync(params.path, "utf8").split("\n");
      const start = Math.max((params.line ?? 1) - 1, 0);
      const end = params.limit ? start + params.limit : lines.length;
      return { content: lines.slice(start, end).join("\n") };
    })
    .onRequest(methods.client.fs.writeTextFile, ({ params }) => {
      mkdirSync(dirname(params.path), { recursive: true });
      writeFileSync(params.path, params.content);
      return {};
    });

  let sessionId: string | undefined;
  try {
    await app.connectWith(stream, async (ctx) => {
      await ctx.request(methods.agent.initialize, {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
        clientInfo: { name: "ccish-recorder", version: "0.0.0" },
      });
      if (sessionToLoad) {
        await ctx.request(methods.agent.session.list, { cwd });
        await ctx.request(methods.agent.session.load, { sessionId: sessionToLoad, cwd, mcpServers: [] });
        sessionId = sessionToLoad;
        return;
      }
      const created = await ctx.request(methods.agent.session.new, { cwd, mcpServers: [] });
      sessionId = created.sessionId;
      if (scenario.mode) await ctx.request(methods.agent.session.setMode, { sessionId, modeId: scenario.mode });
      for (const step of scenario.steps) {
        note({ step: step.prompt.slice(0, 40) });
        const prompt = ctx.request(methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text: step.prompt }, ...((step.content?.(cwd) ?? []) as [])],
        });
        if (step.cancelAfterMs !== undefined) {
          const id = sessionId;
          setTimeout(() => void ctx.notify(methods.agent.session.cancel, { sessionId: id }), step.cancelAfterMs);
        }
        const steer = profile?.extensions?.steer;
        if (step.steer && steer) {
          const { afterMs, text } = step.steer;
          const id = sessionId;
          setTimeout(() => {
            ctx
              .request(steer.method, steer.params(id, [{ type: "text", text }]))
              .then((result) => note({ steered: steer.accepted(result) }))
              .catch((error: unknown) => note({ steerError: error instanceof Error ? error.message : String(error) }));
          }, afterMs);
        }
        const result = await Promise.race([
          prompt,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("prompt timed out")), 240_000)),
        ]);
        note({ stopReason: result.stopReason });
      }
    });
  } catch (error) {
    note({ error: error instanceof Error ? error.message : String(error), stderr: agent.stderrTail() });
  } finally {
    await agent.stop();
  }
  return sessionId;
}

for (const scenario of selected) {
  const cwd = resetWorkspace();
  const entries: Entry[] = [];
  const started = performance.now();
  const sessionId = await runSession(scenario, cwd, entries, started);
  if (scenario.reload && sessionId) {
    entries.push({ t: Math.round(performance.now() - started), dir: "note", msg: { reload: true } });
    await runSession(scenario, cwd, entries, started, sessionId);
  }
  const file = join(values.out, profile.id, `${scenario.name}.ndjson`);
  mkdirSync(dirname(file), { recursive: true });
  const streamOf = extra.streamOf?.[profile.id];
  writeFileSync(file, `${sanitizeEntries(entries, streamOf ? { streamOf } : {}).join("\n")}\n`);
  const errors = entries.filter((e) => e.dir === "note" && JSON.stringify(e.msg).includes('"error"'));
  console.log(`${errors.length ? "FAIL" : "ok  "} ${scenario.name.padEnd(14)} ${entries.length} messages → ${file}`);
}
