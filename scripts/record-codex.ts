import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { codex } from "../src/agents/codex/profile.ts";
import { detect } from "../src/agents/detect.ts";
import type { AgentEvent, PermissionOptionKind, Question } from "../src/core/events.ts";
import type { PromptInput } from "../src/core/prompt.ts";
import { startSession } from "../src/drivers/index.ts";
import type { DriverSession } from "../src/drivers/types.ts";
import { resetWorkspace } from "./capture-claude/workspace.ts";
import { cleanCodexHome } from "./codex-home.ts";
import { sanitizeEntries } from "./fixture-sanitize.ts";
import { solidPng } from "./solid-png.ts";

/**
 * Records Codex app-server sessions into `fixtures/codex/`, driving the real Codex driver, so a
 * recording holds exactly what ccish sends. Usage:
 * `npx tsx scripts/record-codex.ts [scenario ...] [--clean-home] [--out <dir>]`.
 *
 * `--clean-home` records with a temporary Codex home made by `cleanCodexHome` (`scripts/codex-home.ts`),
 * so the user's hooks, MCP servers, plugins and personal instructions stay out of the recording.
 */

type PermissionPolicy = "approve" | "reject";

interface Step {
  prompt: string;
  /** Interrupts the turn this many milliseconds after the prompt. */
  cancelAfterMs?: number;
  images?: boolean;
  /** Files and directories mentioned with `@`, relative to the workspace. */
  mentions?: string[];
  /** Adds a message to the running turn. */
  steer?: { afterMs: number; text: string };
}

interface Scenario {
  name: string;
  permission: PermissionPolicy;
  steps: Step[];
  /** Restarts the app-server and loads the thread after the steps. */
  reload?: boolean;
  /** Mode set before the first prompt. */
  mode?: string;
  /** Files written into the workspace before the steps, besides the usual ones. */
  files?: Record<string, string>;
}

const ENGLISH = "Reply in English.";

const SCENARIOS: Scenario[] = [
  {
    name: "markdown",
    permission: "approve",
    steps: [
      {
        prompt: `Do not call any tools. ${ENGLISH} Reply directly in Markdown with: a level-2 heading; a paragraph containing **bold** and \`inline code\`; a bulleted list of 3 items; a numbered list of 3 items; a table with 2 columns and 3 rows; a 5-line TypeScript code block; a one-sentence quote.`,
      },
    ],
  },
  {
    name: "read",
    permission: "approve",
    steps: [{ prompt: `${ENGLISH} Read README.md and src/app.ts and summarize this project in one sentence.` }],
  },
  {
    name: "edit-approve",
    permission: "approve",
    mode: "read-only",
    steps: [
      {
        prompt: `${ENGLISH} In src/app.ts, add a function sub(a: number, b: number) that returns a - b, below the add function. Edit the file directly with your patch tool.`,
      },
    ],
  },
  {
    name: "edit-reject",
    permission: "reject",
    mode: "read-only",
    steps: [
      {
        prompt: `${ENGLISH} Rename the mul function in src/app.ts to multiply. Edit the file directly with your patch tool. If the edit is declined, stop and say so.`,
      },
    ],
  },
  {
    name: "bash",
    permission: "approve",
    steps: [{ prompt: `${ENGLISH} Run the command \`seq 1 60\`, then tell me what the last line of output is.` }],
  },
  {
    name: "bash-approve",
    permission: "approve",
    mode: "read-only",
    steps: [
      {
        prompt: `${ENGLISH} Run the shell command \`touch build.log\` in the workspace (it needs write access, so ask for approval if the sandbox blocks it), then say whether it worked.`,
      },
    ],
  },
  {
    // Approve for me: Codex's automatic reviewer answers the request for more access, not the user.
    name: "auto-review",
    permission: "reject",
    mode: "auto-review",
    steps: [
      {
        prompt: `${ENGLISH} Run exactly this shell command: touch ~/.ccish/record-auto-review.txt (it is outside the workspace, so request escalated permissions for it). Then say whether it worked.`,
      },
    ],
  },
  {
    name: "plan",
    permission: "approve",
    steps: [
      {
        prompt: `${ENGLISH} Do this in 3 steps: 1) read README.md; 2) read src/app.ts; 3) summarize how the two relate. Before you start, record these 3 steps with your update_plan tool, and call it again to update their status as each step is done.`,
      },
    ],
  },
  {
    name: "cancel",
    permission: "approve",
    steps: [
      {
        prompt: `Do not call any tools. ${ENGLISH} Write a 2000-word essay about the cursor in a terminal.`,
        cancelAfterMs: 8000,
      },
    ],
  },
  {
    name: "cancel-early",
    permission: "approve",
    reload: true,
    steps: [
      {
        prompt: `Do not call any tools. ${ENGLISH} Write a 2000-word essay about the cursor in a terminal.`,
        cancelAfterMs: 0,
      },
      { prompt: `Do not call any tools. ${ENGLISH} Reply only: OK` },
    ],
  },
  {
    name: "thinking",
    permission: "approve",
    steps: [
      {
        prompt: `Do not call any tools. ${ENGLISH} Think it through carefully, then answer: how many numbers from 1 to 300 are multiples of 7 and contain the digit 3 when written in decimal?`,
      },
    ],
  },
  {
    name: "plan-mode",
    permission: "approve",
    mode: "plan",
    steps: [
      {
        prompt: `${ENGLISH} In src/app.ts, add a function sub(a: number, b: number) that returns a - b, below the add function. Do not ask me any questions: propose the plan right away.`,
      },
    ],
  },
  {
    name: "question",
    permission: "approve",
    mode: "plan",
    steps: [
      {
        prompt: `${ENGLISH} I want to add a hello-world script to this project. Before planning, use your tool for asking the user questions to ask me one multiple-choice question: TypeScript or JavaScript? Then propose a short plan for the language I chose.`,
      },
    ],
  },
  {
    name: "attachments",
    permission: "approve",
    reload: true,
    steps: [
      {
        prompt: `Do not call any tools. ${ENGLISH} What colour is the attached image? And which functions does the attached @src/app.ts export? Answer in one line.`,
        images: true,
        mentions: ["src/app.ts"],
      },
    ],
  },
  {
    name: "steering",
    permission: "approve",
    steps: [
      {
        prompt: `${ENGLISH} Run the command \`sleep 8 && echo first\`, then tell me the output in one sentence.`,
        steer: { afterMs: 4000, text: "Also, end your reply with one more word: banana." },
      },
    ],
  },
  {
    name: "resume",
    permission: "approve",
    reload: true,
    steps: [{ prompt: `${ENGLISH} Remember these words: blue whale. Reply only "OK".` }],
  },
  {
    name: "compact",
    permission: "approve",
    steps: [{ prompt: `Do not call any tools. ${ENGLISH} Reply only: OK` }, { prompt: "/compact" }],
  },
  {
    name: "review",
    permission: "approve",
    files: {
      "src/app.ts": [
        "export function add(a: number, b: number): number {",
        "  return a - b;",
        "}",
        "",
        "export function mul(a: number, b: number): number {",
        "  return a * b;",
        "}",
        "",
      ].join("\n"),
    },
    steps: [{ prompt: "/review" }],
  },
  {
    name: "subagent",
    permission: "approve",
    steps: [
      {
        prompt: `${ENGLISH} Spawn one subagent to read README.md and summarize it in one sentence. Wait for it, then repeat its summary.`,
      },
    ],
  },
  {
    name: "subagents",
    permission: "approve",
    steps: [
      {
        prompt: `${ENGLISH} Start two subagents that work in parallel: one reads README.md and summarizes it, the other reads src/app.ts and lists the exported functions. Once both subagents have finished, combine their results in two sentences.`,
      },
    ],
  },
];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string", default: "fixtures" }, "clean-home": { type: "boolean", default: false } },
});

const codexHome = values["clean-home"] ? cleanCodexHome() : undefined;
const env = codexHome ? { ...process.env, CODEX_HOME: codexHome } : process.env;
// The clean home is removed on exit, which Ctrl+C would otherwise skip.
process.on("SIGINT", () => process.exit(130));
const detection = await detect(codex);
if (!detection.path) {
  console.error("codex not found");
  process.exit(1);
}
const selected = positionals.length === 0 ? SCENARIOS : SCENARIOS.filter((s) => positionals.includes(s.name));
const home = homedir();

interface Entry {
  t: number;
  dir: string;
  msg: unknown;
}

const PREFERRED: Record<PermissionPolicy, PermissionOptionKind[]> = {
  approve: ["allow_once", "allow_always"],
  reject: ["reject_once", "reject_always"],
};

async function runSession(
  scenario: Scenario,
  cwd: string,
  entries: Entry[],
  started: number,
  threadToLoad?: string,
): Promise<string | undefined> {
  const file = join(tmpdir(), `ccish-record-codex-${process.pid}.ndjson`);
  const offset = Math.round(performance.now() - started);
  const note = (msg: unknown) => entries.push({ t: Math.round(performance.now() - started), dir: "note", msg });
  const questions = new Map<string, Question[]>();
  let session: DriverSession | undefined;
  const onEvent = (event: AgentEvent) => {
    if (event.type === "tool_call" && event.fields.summary?.questions)
      questions.set(event.id, event.fields.summary.questions);
    if (event.type === "permission_request") {
      const option = event.options.find((o) => PREFERRED[scenario.permission].includes(o.kind)) ?? event.options[0];
      setTimeout(() => session?.respondPermission(event.requestId, option?.id), 200);
    }
    if (event.type === "question_request") {
      const asked = questions.get(event.toolCallId) ?? [];
      const answers = asked.map((q) => ({ question: q.question, answer: q.options[0]?.label ?? "TypeScript" }));
      setTimeout(() => session?.answerQuestions?.(event.requestId, answers), 500);
    }
    if (event.type === "turn_failed" || event.type === "agent_exited") note({ error: event.message });
  };
  let threadId: string | undefined;
  try {
    session = await startSession(
      {
        profile: codex,
        executable: detection.path as string,
        cwd,
        env,
        logFile: join(home, ".ccish", "logs", `record-codex-${scenario.name}.log`),
        clientVersion: "0.0.0",
        recordFile: file,
      },
      onEvent,
    );
    if (threadToLoad) {
      await session.listSessions();
      await session.loadSession(threadToLoad);
      return threadToLoad;
    }
    await session.newSession();
    threadId = session.sessionId;
    if (scenario.mode) await session.setMode(scenario.mode);
    for (const step of scenario.steps) {
      note({ step: step.prompt.slice(0, 40) });
      const input: PromptInput = {
        text: step.prompt,
        ...(step.mentions
          ? {
              mentions: step.mentions.map((label) => ({
                path: join(cwd, label),
                label,
                directory: label.endsWith("/"),
              })),
            }
          : {}),
        ...(step.images
          ? {
              images: [
                {
                  mimeType: "image/png",
                  data: solidPng(48, 32, [220, 40, 40]).toString("base64"),
                  label: "[Image #1]",
                },
              ],
            }
          : {}),
      };
      const turn = session.prompt(input);
      if (step.cancelAfterMs !== undefined) setTimeout(() => void session?.cancel(), step.cancelAfterMs);
      if (step.steer) {
        const { afterMs, text } = step.steer;
        setTimeout(() => {
          session
            ?.steer({ text })
            .then((steered) => note({ steered }))
            .catch((error: unknown) => note({ steerError: String(error) }));
        }, afterMs);
      }
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        turn,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("turn timed out")), 300_000);
        }),
      ]).finally(() => clearTimeout(timer));
      note({ turnEnded: true });
    }
  } catch (error) {
    note({ error: error instanceof Error ? error.message : String(error), stderr: session?.stderrTail() });
  } finally {
    await session?.close();
    try {
      for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
        const entry = JSON.parse(line) as Entry;
        entries.push({ ...entry, t: entry.t + offset });
      }
      rmSync(file, { force: true });
    } catch {}
    entries.sort((a, b) => a.t - b.t);
  }
  return threadId;
}

for (const scenario of selected) {
  const cwd = resetWorkspace();
  if (scenario.files) {
    // The files change what is committed, so there is something to review.
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=ccish", "-c", "user.email=ccish@example.com", ...args], { cwd });
    git("add", "-A");
    git("commit", "-q", "-m", "initial");
  }
  for (const [relative, content] of Object.entries(scenario.files ?? {})) {
    const path = join(cwd, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const entries: Entry[] = [];
  const started = performance.now();
  const threadId = await runSession(scenario, cwd, entries, started);
  if (scenario.reload && threadId) {
    entries.push({ t: Math.round(performance.now() - started), dir: "note", msg: { reload: true } });
    await runSession(scenario, cwd, entries, started, threadId);
  }
  const out = join(values.out, codex.id, `${scenario.name}.ndjson`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${sanitizeEntries(entries).join("\n")}\n`);
  const errors = entries.filter((e) => e.dir === "note" && JSON.stringify(e.msg).includes('"error"'));
  console.log(`${errors.length ? "FAIL" : "ok  "} ${scenario.name.padEnd(14)} ${entries.length} messages → ${out}`);
}
