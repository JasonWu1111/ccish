import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import stringWidth from "string-width";
import tokens from "../../src/ui/style-tokens.json" with { type: "json" };
import { CaptureSession, captureEnv, sleep } from "../capture-claude/driver.ts";
import {
  bufferLines,
  type CellStyle,
  type CursorState,
  createTerminal,
  cursorOf,
  formatCursor,
  formatRuns,
  type GridLine,
  writeAsync,
} from "../capture-claude/grid.ts";
import { resetWorkspace, WORKSPACE_DIR, WORKSPACE_FILES } from "../capture-claude/workspace.ts";
import { cleanCodexHome, resetCodexHome } from "../codex-home.ts";
import { clipboard } from "../macos-clipboard.ts";
import { solidPng } from "../solid-png.ts";
import { DEV_PROJECT, EXPECTED_TABLES_50, EXPECTED_TABLES_100, STACK_TRACE, TABLE_PROMPT } from "./fixtures.ts";
import type { Target } from "./target.ts";

const CLI = new URL("../../dist/cli.js", import.meta.url).pathname;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    agent: { type: "string", default: "agy" },
    report: { type: "string" },
    targets: { type: "string" },
    "clean-home": { type: "boolean", default: false },
  },
});

/** The /help line that introduces the agent's own-interface commands, whichever kinds the agent has. */
const NATIVE_HELP_HEADING = /^ +(?:Run by .+ and shown here:|Opened in .+'s own interface)/u;

const TARGETS: Record<string, Target> = {
  agy: {
    id: "agy",
    name: "Antigravity",
    model: { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
    modeCycle: [
      { text: "⏵⏵ accept edits on", role: "mode.acceptEdits" },
      { text: "⏵⏵ auto mode on", role: "mode.auto" },
      { text: "⏸ plan mode on", role: "mode.plan" },
      { text: "⏸ manual mode on", role: "mode.manual" },
    ],
    planShiftTabs: 3,
    planReview: "document",
    skip: {},
    asksBeforeCommands: true,
    nativeCommands: true,
    native: { command: "/changelog", shown: /Navigate · esc Cancel/u },
    reportsTitle: true,
    renames: true,
    rejectEdit: {
      prompt: "Do not run any commands. Edit src/app.ts directly: rename the mul function to multiply.",
      changed: /multiply/u,
    },
    steering: false,
    differences: [
      '- The permission panel\'s options come from the agent: agy offers only "allow once" and "reject", with no "don\'t ask again" kind of option; the panel has no Tab to amend at the bottom.',
      "- Commands that exist only in agy's own interface: those that only report a result (such as /usage and /credits) show the output of agy's headless mode in place in ccish; the others (such as /mcp, /rewind and /rename) open agy's own interface on the alternate screen after a confirmation and run there, styled as agy styles them, and quitting there returns to ccish. agy's own interface uses its own global settings (model, mode).",
      "- agy runs commands in its own process; ccish shows a command's output once the command has finished, not as it runs.",
      '- agy\'s subagents are visible only when they start: ACP does not carry their inner steps or their end, so there is no Claude Code `Agent "…" finished` row and no subagent management panel; background commands have no Claude Code ↓ management panel.',
      "- agy's plan mode has no protocol for leaving the plan: the plan is a document agy writes for the user, and the choice on the review card goes to agy as the next message.",
      "- agy has no extension for adding messages during a turn: a message sent while a turn runs is queued and goes out as a new turn once the turn ends, instead of joining the current turn after a tool call ends as in Claude Code.",
      "- In a resumed session, agy replays the files sent with a message but not the images.",
    ],
  },
  codex: {
    id: "codex",
    name: "Codex",
    model: codexModel(),
    // The capture workspace is not a trusted project, so Codex starts read-only (manual mode).
    modeCycle: [
      { text: "⏵⏵ accept edits on", role: "mode.acceptEdits" },
      { text: "⏵⏵ auto mode on", role: "mode.auto" },
      { text: "⏸ plan mode on", role: "mode.plan" },
      { text: "⏸ manual mode on", role: "mode.manual" },
    ],
    planShiftTabs: 3,
    planReview: "document",
    planTitle: /^⏺ Plan$/u,
    skip: {
      "native-print": "Codex has no command that only prints a result: its own-interface commands all open it",
      ...(process.env.CCISH_CODEX_MODEL
        ? {
            plan: "the model of the provider this run uses is not given Codex's update_plan tool, so no task list comes; turn/plan/updated is covered by the replay and unit tests",
          }
        : {}),
    },
    asksBeforeCommands: false,
    nativeCommands: true,
    native: { command: "/status" },
    // With --clean-home, trusting the capture workspace is saved only in the temporary Codex home.
    nativeInterface: {
      ready: /\? for shortcuts|Ask Codex to do anything/u,
      loading: /Resuming session…/u,
      dialogs: [{ pattern: /Trust this folder\?/u, keys: ["enter"] }],
    },
    reportsTitle: false,
    renames: true,
    rejectEdit: {
      prompt: "Do not run any commands. Edit src/app.ts directly: rename the mul function to multiply.",
      changed: /multiply/u,
    },
    steering: true,
    // Codex asks questions only in plan mode, and only single-choice ones.
    questions: { shiftTabs: 3, multiSelect: false },
    cleanHome: () => {
      const home = cleanCodexHome();
      return { env: { CODEX_HOME: home }, reset: () => resetCodexHome(home) };
    },
    differences: [
      "- Codex speaks its own app-server protocol rather than ACP; ccish has a driver for it, so the session reads and handles the same way.",
      "- Modes follow Codex's permission presets: Read Only (manual mode), Default (accept edits: Codex edits the workspace and runs sandboxed commands without asking), Approve for me (auto mode: Codex's automatic reviewer answers requests for more access) and Plan; Full Access shows as bypass mode only in a session started with `--dangerously-skip-permissions`. Codex asks only when a command or edit needs more than its sandbox allows, so ordinary read-only commands run without a permission panel.",
      "- Codex asks questions (`request_user_input`) only in plan mode, and only single-choice ones; the turn waits for the answer, which goes back to that turn rather than as a new message.",
      "- A proposed plan is a document with no file name; choosing Yes, implement this plan leaves plan mode, as Codex's own interface does.",
      "- `/compact` and `/review` run Codex's own requests for them. Commands that exist only in Codex's own interface (such as `/status`, `/mcp`, `/skills`) open it on the alternate screen after a confirmation; ccish does not type the command there, since Codex can open on dialogs of its own.",
      "- Codex does not name sessions by itself: the session list shows a session's first message until it is renamed with `/rename`, which uses Codex's own request.",
      "- Messages sent during a turn join it once a tool call ends (`turn/steer`).",
    ],
  },
};

/** agy's own interface: ready once its footer shows; trusting nothing new in its hooks dialog. */
const AGY_INTERFACE: NonNullable<Target["nativeInterface"]> = {
  ready: /shift\+tab to cycle/u,
  dialogs: [{ pattern: /Hooks need review/u, keys: ["down", "down", "enter"] }],
};

/** The model the Codex target picks: `CCISH_CODEX_MODEL=<id>=<name>`, for a provider with models of its own. */
function codexModel(): { value: string; name: string } {
  const [value, name] = (process.env.CCISH_CODEX_MODEL ?? "").split("=");
  return value && name ? { value, name } : { value: "gpt-5.5", name: "GPT-5.5" };
}
/** Targets of a distribution that adds agents: `--targets <module>`, a module exporting `targets`. */
const extra: { targets?: Record<string, Target> } = values.targets
  ? await import(pathToFileURL(resolve(values.targets)).href)
  : {};
const ALL_TARGETS: Record<string, Target> = { ...TARGETS, ...extra.targets };
const T = ALL_TARGETS[values.agent ?? "agy"] ?? (TARGETS.agy as Target);
const cleanHome = values["clean-home"] ? T.cleanHome?.() : undefined;
if (values["clean-home"] && !cleanHome) throw new Error(`--clean-home is not available for ${T.id}`);
if (cleanHome) Object.assign(process.env, cleanHome.env);
/** The built command under test. */
const TARGET_CLI = T.cli ? resolve(T.cli) : CLI;
const MESSAGE = `Message ${T.name}`;
const MESSAGE_RE = new RegExp(MESSAGE.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u");
const COLS = 100;
const ROWS = 40;
const color = tokens.color;

interface Check {
  name: string;
  pass: boolean;
  evidence: string;
}

interface ScenarioResult {
  name: string;
  title: string;
  checks: Check[];
  error?: string;
  seconds: number;
}

type Frames = Map<string, GridLine[]>;

// ---------------------------------------------------------------- frame helpers

function colOf(text: string, index: number): number {
  return stringWidth(text.slice(0, index));
}

interface Found {
  line: GridLine;
  col: number;
}

/** Finds the first matching line; with a capture group, the column is where group 1 starts. */
function find(frame: GridLine[] | undefined, pattern: RegExp | string): Found | undefined {
  for (const line of frame ?? []) {
    if (typeof pattern === "string") {
      const index = line.text.indexOf(pattern);
      if (index !== -1) return { line, col: colOf(line.text, index) };
      continue;
    }
    const match = new RegExp(pattern.source, `${pattern.flags.replace("d", "")}d`).exec(line.text);
    if (match) return { line, col: colOf(line.text, match.indices?.[1]?.[0] ?? match.index) };
  }
  return undefined;
}

function findAll(frame: GridLine[] | undefined, pattern: RegExp): Found[] {
  return (frame ?? []).flatMap((line) => {
    const index = line.text.search(pattern);
    return index === -1 ? [] : [{ line, col: colOf(line.text, index) }];
  });
}

/** Style of the cell at `col` on the line (a default-style cell returns `{}`). */
function styleAt(line: GridLine, col: number): CellStyle {
  for (const run of line.runs) if (col >= run.col && col < run.col + run.width) return run.style;
  return {};
}

function show(found: Found | undefined): string {
  if (!found) return "not found";
  return `line ${found.line.index}, col ${found.col}: ${formatRuns(found.line.runs).slice(0, 160)}`;
}

function check(name: string, pass: boolean, evidence: string): Check {
  return { name, pass, evidence };
}

function expectStyle(name: string, found: Found | undefined, offset: number, expected: Partial<CellStyle>): Check {
  if (!found) return check(name, false, "not found");
  const style = styleAt(found.line, found.col + offset);
  const pass = Object.entries(expected).every(([key, value]) => style[key as keyof CellStyle] === value);
  return check(name, pass, `${show(found)} → ${JSON.stringify(style)}`);
}

/** Scenario whose frames are being collected; frames are saved under captures/e2e/frames/<scenario>/. */
let currentScenario = "scenario";

/** Terminal cursor and viewport of each collected frame. */
const frameState = new WeakMap<GridLine[], { cursor: CursorState; viewportTop: number; rows: number }>();

function cursorIn(frame: GridLine[] | undefined): CursorState | undefined {
  return frame ? frameState.get(frame)?.cursor : undefined;
}

async function framesOf(session: CaptureSession): Promise<Frames> {
  const term = createTerminal(session.initialCols, session.initialRows);
  const frames: Frames = new Map();
  const snapshot = () => {
    const lines = bufferLines(term);
    frameState.set(lines, {
      cursor: cursorOf(term),
      viewportTop: term.buffer.active.viewportY,
      rows: term.rows,
    });
    return lines;
  };
  for (const [, code, data] of session.events) {
    if (code === "o") await writeAsync(term, data);
    else if (code === "r") {
      const [cols, rows] = data.split("x").map(Number);
      term.resize(cols ?? COLS, rows ?? ROWS);
    } else if (code === "m") frames.set(data, snapshot());
  }
  frames.set("end", snapshot());
  const dir = join("captures", "e2e", "frames", currentScenario);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.cast"), session.toCast({ scenario: currentScenario }));
  for (const [mark, lines] of frames) {
    const text = lines.map((line) => `${String(line.index).padStart(4)}│${formatRuns(line.runs)}`).join("\n");
    const cursor = cursorIn(lines);
    writeFileSync(
      join(dir, `${mark.replace(/[^\w.-]+/gu, "_")}.txt`),
      `${text}\n${cursor ? formatCursor(cursor) : ""}\n`,
    );
  }
  return frames;
}

/** Visible rows of the frame's last screen (the scrollback above is excluded). */
function screenOf(frame: GridLine[] | undefined): GridLine[] {
  if (!frame) return [];
  const state = frameState.get(frame);
  if (!state) return frame.slice(Math.max(0, frame.length - ROWS));
  return frame.filter((line) => line.index >= state.viewportTop && line.index < state.viewportTop + state.rows);
}

// ---------------------------------------------------------------- driving helpers

const TURN_DONE = /✻ \S+ for \d+(s|m)|Interrupted · What should/u;
const PERMISSION = /Do you want to/u;

/** ccish's state for the scenario (input history, logs), apart from the user's own. */
const E2E_HOME = join(homedir(), ".ccish", "e2e-home");

function forgetModes(file: string): void {
  try {
    const stored = JSON.parse(readFileSync(file, "utf8")) as Record<string, { mode?: string }>;
    for (const entry of Object.values(stored)) delete entry.mode;
    writeFileSync(file, JSON.stringify(stored));
  } catch {
    // No file yet: nothing is remembered.
  }
}

function start(
  args: string[],
  size: { cols?: number; rows?: number } = {},
  env: Record<string, string> = {},
  terminal: { kitty?: boolean } = {},
): CaptureSession {
  // Each run starts in the agent's default mode, whatever an earlier scenario switched to; session names stay.
  forgetModes(join(E2E_HOME, "preferences.json"));
  return new CaptureSession({
    command: "node",
    args: [TARGET_CLI, T.id, ...args],
    cwd: WORKSPACE_DIR,
    cols: size.cols ?? COLS,
    rows: size.rows ?? ROWS,
    env: { ...captureEnv(), CCISH_HOME: E2E_HOME, ...env },
    ...(terminal.kitty ? { kitty: true } : {}),
  });
}

async function waitFor(session: CaptureSession, pattern: RegExp, timeoutMs = 60_000): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (pattern.test(await session.screen())) return true;
    if (session.exited) return false;
    await sleep(250);
  }
  return false;
}

async function ready(session: CaptureSession): Promise<void> {
  if (!(await waitFor(session, MESSAGE_RE, 60_000))) throw new Error("input box did not appear");
  await sleep(500);
  session.mark("ready");
}

async function send(session: CaptureSession, text: string): Promise<void> {
  await session.type(text);
  session.key("enter");
  session.mark("sent");
}

/** Waits for the turn to end, answering permission prompts with `answer` and marking each one. */
async function finishTurn(session: CaptureSession, answer: "approve" | "reject", timeoutMs = 240_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  let permissions = 0;
  while (performance.now() < deadline) {
    const screen = await session.screen();
    if (PERMISSION.test(screen)) {
      await sleep(400);
      session.mark(`permission-${permissions++}`);
      session.key(answer === "approve" ? "enter" : "escape");
      const gone = performance.now() + 10_000;
      while (PERMISSION.test(await session.screen()) && performance.now() < gone) await sleep(200);
      continue;
    }
    if (TURN_DONE.test(screen)) {
      await sleep(800);
      session.mark("done");
      return;
    }
    // A turn that ends on a declined call has no closing line; it is over once nothing runs any more.
    if (permissions > 0 && !/esc to interrupt/u.test(screen)) {
      await sleep(2000);
      if (!/esc to interrupt/u.test(await session.screen())) {
        session.mark("done");
        return;
      }
    }
    await sleep(300);
  }
  throw new Error("turn did not finish in time");
}

// ---------------------------------------------------------------- scenarios

/** Times (seconds into the session) at which ccish wrote `needle`, and at which each mark was set. */
function timeline(session: CaptureSession, needle: string): { at: number[]; marks: Map<string, number> } {
  const at: number[] = [];
  const marks = new Map<string, number>();
  for (const [time, code, data] of session.events) {
    if (code === "o" && data.includes(needle)) at.push(time);
    if (code === "m") marks.set(data, time);
  }
  return { at, marks };
}

const MENTION_FILES: Record<string, string> = {
  ...WORKSPACE_FILES,
  "src/utils/strings.ts": "export const upper = (s: string) => s.toUpperCase();\n",
  "src/utils/numbers.ts": "export const double = (n: number) => n * 2;\n",
};

const CONNECTOR_RE = "⎿ \u00a0";

interface Scenario {
  name: string;
  title: string;
  /** Workspace files for this scenario; the measurement workspace by default. */
  files?: Record<string, string>;
  run(): Promise<Check[]>;
}

function workspaceFile(relative: string): string {
  return readFileSync(join(WORKSPACE_DIR, relative), "utf8");
}

const footerRow = (frame: GridLine[] | undefined) =>
  screenOf(frame)
    .filter((line) => line.text.trim())
    .at(-1);

// ---------------------------------------------------------------- input box helpers

const FULL_RULE = /^─{3}(?: .+ )?─+$/u;

interface InputBox {
  top: GridLine;
  rows: GridLine[];
  bottom: GridLine;
  /** The footer row below the box. */
  footer: GridLine | undefined;
}

/** The input box on the visible screen: the last pair of full-width rules and the rows between. */
function inputBox(frame: GridLine[] | undefined, cols = COLS): InputBox | undefined {
  const screen = screenOf(frame);
  const rules = screen.filter((line) => FULL_RULE.test(line.text) && stringWidth(line.text) === cols);
  const bottom = rules.at(-1);
  const top = rules.at(-2);
  if (!top || !bottom) return undefined;
  const rows = screen.filter((line) => line.index > top.index && line.index < bottom.index);
  const footer = screen.find((line) => line.index === bottom.index + 1);
  return { top, rows, bottom, footer };
}

function boxText(box: InputBox | undefined): string[] {
  return box ? box.rows.map((row) => row.text.replace(/\s+$/u, "")) : [];
}

/** Checks the cursor is visible at `row` (counted from the first text row of the box) and `col`. */
function expectCursor(name: string, frame: GridLine[] | undefined, row: number, col: number): Check {
  const box = inputBox(frame);
  const cursor = cursorIn(frame);
  const target = box?.rows[row];
  const pass = cursor?.visible === true && target !== undefined && cursor.row === target.index && cursor.col === col;
  return check(
    name,
    pass,
    `${cursor ? formatCursor(cursor) : "no cursor"}; expected line ${target?.index ?? "?"}, col ${col}; box ${JSON.stringify(boxText(box))}`,
  );
}

function expectBox(name: string, frame: GridLine[] | undefined, rows: string[]): Check {
  const actual = boxText(inputBox(frame));
  return check(name, JSON.stringify(actual) === JSON.stringify(rows), JSON.stringify(actual));
}

async function step(session: CaptureSession, mark: string, action: () => void | Promise<void>): Promise<void> {
  await action();
  await session.waitQuiet(600, 15_000);
  session.mark(mark);
}

function press(session: CaptureSession, key: Parameters<CaptureSession["key"]>[0], times = 1): void {
  for (let i = 0; i < times; i++) session.key(key);
}

/** Lines of the whole buffer from the first line matching `from` through the first later line matching `to`. */
function region(frame: GridLine[] | undefined, from: RegExp, to: RegExp): string[] {
  const lines = (frame ?? []).map((line) => line.text.replace(/\s+$/u, ""));
  const start = lines.findIndex((line) => from.test(line));
  if (start === -1) return [];
  const end = lines.findIndex((line, index) => index > start && to.test(line));
  return lines.slice(start, end === -1 ? undefined : end + 1);
}

function compareLines(name: string, actual: readonly string[], expected: readonly string[]): Check {
  const firstDiff = expected.findIndex((line, index) => actual[index] !== line);
  const same = firstDiff === -1 && actual.length === expected.length;
  const at = firstDiff === -1 ? expected.length : firstDiff;
  return check(
    name,
    same,
    same
      ? `${expected.length} lines identical`
      : `first difference at line ${at}: got ${JSON.stringify(actual[at] ?? null)}, expected ${JSON.stringify(expected[at] ?? null)}`,
  );
}

/** No row of the final buffer is a stale copy of the input box or the working line left above the live area. */
function noLeftovers(frame: GridLine[] | undefined, cols = COLS): Check {
  const lines = frame ?? [];
  const box = inputBox(frame, cols);
  const rules = lines.filter((line) => FULL_RULE.test(line.text) && line.index < (box?.top.index ?? 0));
  const spinners = lines.filter((line) => /^[·✢✳✶✻✽] \S+… /u.test(line.text));
  return check(
    "No stale input box or working line is left in the scrollback",
    rules.length === 0 && spinners.length === 0,
    `stale rules=${rules.map((l) => l.index).join(",") || "none"}; stale spinners=${spinners.map((l) => l.index).join(",") || "none"}`,
  );
}

async function waitTurns(session: CaptureSession, count: number, timeoutMs = 240_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const all = bufferText(session);
    if ((all.match(/✻ \S+ for \d+(?:s|m)/gu) ?? []).length >= count) return;
    await sleep(500);
  }
  throw new Error(`${count} turns did not finish in time`);
}

/** Whole buffer text so far, scrollback included. */
function bufferText(session: CaptureSession): string {
  return session.events
    .filter(([, code]) => code === "o")
    .map(([, , data]) => data)
    .join("");
}

const scenarios: Scenario[] = [
  {
    name: "startup",
    title: "Startup, input area, mode switching, --model, command menu",
    async run() {
      const session = start(["--model", T.model.value]);
      try {
        await ready(session);
        for (let i = 1; i <= 4; i++) {
          session.key("shift-tab");
          await session.waitQuiet(800, 10_000);
          session.mark(`mode-${i}`);
        }
        await session.type("/");
        await session.waitQuiet(800, 10_000);
        session.mark("menu");
        session.key("escape");
        await session.waitQuiet(500, 10_000);
      } finally {
        await session.close();
      }
      const frames = await framesOf(session);
      const readyFrame = frames.get("ready");
      const rules = findAll(screenOf(readyFrame), /^─{20,}$/u);
      const prompt = find(screenOf(readyFrame), /^❯ /u);
      const footer = footerRow(readyFrame);
      const title = find(screenOf(readyFrame), new RegExp(`(${T.name}) v\\d`, "u"));
      const subtitle = title ? screenOf(readyFrame).find((line) => line.index === title.line.index + 1) : undefined;
      const modeCheck = (label: string, mark: string, text: string, fg: string) => {
        const found = find(screenOf(frames.get(mark)), text);
        return expectStyle(`${label}: ${text} uses ${fg}`, found, 0, { fg });
      };
      return [
        expectStyle(`Welcome area: the name ${T.name} is bold, followed by the version`, title, 0, { bold: true }),
        ...(T.logo === false
          ? []
          : [
              check(
                `Welcome area: ${T.id}'s logo on the left, the text starts to its right`,
                (title?.col ?? 0) >= 9 && /[▄▀█]/u.test(title?.line.text.slice(0, title.col) ?? ""),
                show(title),
              ),
            ]),
        check(
          "Welcome area: the second row is the model (with reasoning effort and plan)",
          subtitle?.text.includes(T.model.name) === true,
          subtitle?.text.trim() ?? "none",
        ),
        check(
          "Input area: a full-width rule above and below",
          rules.length >= 2 && rules.every((r) => r.line.text.length === COLS),
          rules.map(show).join(" | "),
        ),
        expectStyle("Input area rule color rule.input", rules[0], 0, { fg: color["rule.input"] }),
        check("Prompt ❯ at column 0", prompt?.col === 0, show(prompt)),
        expectStyle("Placeholder text is dim when the input is empty", find(screenOf(readyFrame), MESSAGE), 0, {
          dim: true,
        }),
        check(
          "Footer shows manual mode at column 2",
          footer?.text.startsWith("  ⏸ manual mode on") === true,
          footer ? footer.text : "none",
        ),
        expectStyle("Manual mode label color mode.manual", find(screenOf(readyFrame), "⏸ manual mode on"), 0, {
          fg: color["mode.manual"],
        }),
        check(
          `--model takes effect: the footer shows ${T.model.name}`,
          footer?.text.includes(T.model.name) === true,
          footer?.text ?? "none",
        ),
        ...T.modeCycle.map((mode, index) =>
          modeCheck(`Shift+Tab press ${index + 1}`, `mode-${index + 1}`, mode.text, color[mode.role] as string),
        ),
        expectStyle("Command menu selected row accent.interactive", find(screenOf(frames.get("menu")), /❯ \/\w/u), 0, {
          fg: color["accent.interactive"],
        }),
        expectStyle("Command menu other rows text.secondary", find(screenOf(frames.get("menu")), /^ {4}\/\w/u), 4, {
          fg: color["text.secondary"],
        }),
      ];
    },
  },
  {
    name: "slash-commands",
    title: "/model picker, /model <name>, unknown command",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await session.type("/mo");
        await session.waitQuiet(800, 10_000);
        session.mark("menu");
        session.key("enter");
        await waitFor(session, /Select model/u, 10_000);
        await sleep(300);
        session.mark("picker");
        session.key("down");
        await sleep(200);
        session.key("enter");
        await waitFor(session, /Set model to/u, 20_000);
        await sleep(500);
        session.mark("switched");
        await session.type("/nope");
        session.key("enter");
        await waitFor(session, /Unknown command: \/nope/u, 10_000);
        await sleep(1500);
        session.mark("unknown");
        await session.type(`/model ${T.model.value}`);
        session.key("enter");
        await waitFor(session, new RegExp(`Set model to ${T.model.name.replace(/\./gu, "\\.")}`, "u"), 20_000);
        await sleep(500);
        session.mark("direct");
        await session.type("/effort");
        session.key("enter");
        await waitFor(session, /Select reasoning effort/u, 10_000);
        await sleep(300);
        session.mark("effort-picker");
        session.key("down");
        await sleep(200);
        session.key("enter");
        await waitFor(session, /Set effort to/u, 20_000);
        await sleep(500);
        session.mark("effort");
        await session.type("/context");
        session.key("enter");
        await waitFor(session, /Context: |has not reported context/u, 10_000);
        await sleep(300);
        session.mark("context");
        await session.type("/help");
        session.key("enter");
        await waitFor(session, /Keys/u, 10_000);
        await sleep(300);
        session.mark("help");
        await session.type("/clear");
        session.key("enter");
        await waitFor(session, /Started a new session/u, 20_000);
        await sleep(500);
        session.mark("clear");
      } finally {
        await session.close();
      }
      const frames = await framesOf(session);
      const menu = screenOf(frames.get("menu"));
      const picker = screenOf(frames.get("picker"));
      const switched = screenOf(frames.get("switched"));
      const unknown = screenOf(frames.get("unknown"));
      const direct = screenOf(frames.get("direct"));
      const setLine = find(switched, /⎿ \u00a0Set model to .+$/u);
      const chosen = setLine ? (/Set model to (.+)$/u.exec(setLine.line.text)?.[1] ?? "") : "";
      const unknownLine = find(unknown, /⎿ \u00a0(Unknown command: \/nope)$/u);
      const turnStarted = find(unknown, /^[·✢✳✶✻✽] \S+…|^✻ \S+ for \d|esc to interrupt/u);
      return [
        check(
          "Command menu lists the built-in /model",
          find(menu, /❯ \/model\b/u) !== undefined,
          show(find(menu, /❯ \/model\b/u)),
        ),
        expectStyle(
          "Model picker title at column 2 is bold accent.interactive",
          find(picker, /^ {2}(Select model)$/u),
          0,
          {
            fg: color["accent.interactive"],
            bold: true,
          },
        ),
        expectStyle("Model picker marks the current model with a status.success ✔", find(picker, / (✔)(?: |$)/u), 0, {
          fg: color["status.success"],
        }),
        expectStyle("Model picker selection ❯ at column 2 is accent.interactive", find(picker, /^ {2}(❯) \d+\. /u), 0, {
          fg: color["accent.interactive"],
        }),
        check(
          "Model picker names start at column 8",
          find(picker, /^ {2}❯ \d+\. +(\S)/u)?.col === 8,
          show(find(picker, /^ {2}❯ \d+\. +(\S)/u)),
        ),
        expectStyle(
          "Model picker hint at column 2 is italic text.secondary",
          find(picker, /^ {2}(Enter to confirm · Esc to cancel)$/u),
          0,
          { fg: color["text.secondary"], italic: true },
        ),
        check(
          "After choosing, the /model command is echoed",
          find(switched, /^❯ \/model\s*$/u) !== undefined,
          show(find(switched, /^❯ \/model\s*$/u)),
        ),
        check("After choosing, Set model to … shows under the connector", setLine?.col === 2, show(setLine)),
        check(
          "The footer shows the new model on the right",
          chosen !== "" && footerRow(switched)?.text.includes(chosen) === true,
          `${chosen} | ${footerRow(switched)?.text ?? ""}`,
        ),
        expectStyle("Unknown command shows as an error status.rejected", unknownLine, 0, {
          fg: color["status.rejected"],
        }),
        check(
          "Unknown command is not sent to the agent",
          turnStarted === undefined,
          turnStarted ? show(turnStarted) : "no turn started",
        ),
        check(
          "/model <name> switches directly",
          footerRow(direct)?.text.includes(T.model.name) === true,
          footerRow(direct)?.text ?? "",
        ),
        check(
          "/effort opens the reasoning effort picker",
          find(screenOf(frames.get("effort-picker")), /^ {2}Select reasoning effort$/u) !== undefined,
          "effort picker",
        ),
        check(
          "After choosing in /effort, the footer shows the new reasoning effort",
          (() => {
            const line = find(screenOf(frames.get("effort")), /⎿ \u00a0Set effort to .+$/u);
            const value = line ? (/Set effort to (.+)$/u.exec(line.line.text)?.[1] ?? "") : "";
            return value !== "" && footerRow(screenOf(frames.get("effort")))?.text.includes(value) === true;
          })(),
          footerRow(screenOf(frames.get("effort")))?.text ?? "",
        ),
        check(
          "/context shows the context usage",
          find(
            screenOf(frames.get("context")),
            /⎿ \u00a0(?:Context: [\d,]+ \/ [\d,]+ tokens|The agent has not reported)/u,
          ) !== undefined,
          show(find(screenOf(frames.get("context")), /Context: |not reported/u)),
        ),
        check(
          T.nativeCommands ? "/help lists commands, native commands and keys" : "/help lists commands and keys",
          (!T.nativeCommands || find(frames.get("help"), NATIVE_HELP_HEADING) !== undefined) &&
            find(frames.get("help"), /^ +Keys$/u) !== undefined,
          show(find(frames.get("help"), T.nativeCommands ? NATIVE_HELP_HEADING : /^ +Keys$/u)),
        ),
        check(
          "/clear starts a new session",
          find(screenOf(frames.get("clear")), /⎿ \u00a0Started a new session/u) !== undefined,
          show(find(screenOf(frames.get("clear")), /Started a new session/u)),
        ),
      ];
    },
  },
  {
    name: "native-handoff",
    title:
      "Native interface command: after a confirmation, opens the agent's own interface on the current session, which stays on return",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(session, 'Remember this word: driftwood. Reply only with "OK".');
        await finishTurn(session, "approve");
        await session.type(T.native.command);
        session.key("enter");
        if (!(await waitFor(session, /Open .+ own interface\?/u, 20_000))) {
          await framesOf(session);
          throw new Error("no confirmation before opening the agent's interface");
        }
        await session.waitQuiet(500, 5000);
        session.mark("confirm");
        session.key("enter");
        if (T.native.shown) {
          if (!(await waitFor(session, T.native.shown, 40_000))) throw new Error(`${T.native.command} did not open`);
          await sleep(500);
          session.mark("native");
          session.key("escape");
        } else {
          // The test answers the interface's own start-up dialogs as a user would.
          const own = T.nativeInterface ?? AGY_INTERFACE;
          const until = performance.now() + 60_000;
          while (performance.now() < until) {
            const text = await session.screen();
            // A dialog can open over an interface that already looks ready.
            const dialog = own.dialogs.find((entry) => entry.pattern.test(text));
            if (!dialog && own.ready.test(text) && !own.loading?.test(text)) {
              await session.waitQuiet(1500, 10_000);
              const settled = await session.screen();
              if (!own.dialogs.some((entry) => entry.pattern.test(settled))) break;
              continue;
            }
            for (const key of dialog?.keys ?? []) {
              session.key(key);
              await sleep(150);
            }
            await sleep(dialog ? 1000 : 500);
          }
          await session.waitQuiet(1500, 20_000);
          session.mark("native");
          await session.type(T.native.command);
          await sleep(300);
          session.key("enter");
          await session.waitQuiet(1500, 30_000);
          session.mark("native-ran");
          session.key("escape");
        }
        await session.waitQuiet(1000, 15_000);
        await session.type("/exit");
        await sleep(300);
        session.key("enter");
        if (!(await waitFor(session, MESSAGE_RE, 60_000))) {
          await framesOf(session);
          throw new Error("ccish did not come back");
        }
        await sleep(800);
        session.mark("returned");
        await send(session, "What is the word I asked you to remember? Reply only with that word.");
        await finishTurn(session, "approve");
      } finally {
        await session.close();
      }
      const frames = await framesOf(session);
      const native = screenOf(frames.get("native"));
      const returned = frames.get("returned");
      const answer = findAll(frames.get("done"), /^⏺ /u).at(-1);
      const confirm = find(frames.get("confirm"), /Open .+ own interface\?/u);
      const ran = T.native.shown
        ? [
            check(
              `Opened ${T.id}'s own interface and ran ${T.native.command}`,
              find(native, T.native.shown) !== undefined && find(native, /^\s*\d+\.\d+\.\d+$/u) !== undefined,
              show(find(native, T.native.shown)),
            ),
          ]
        : [
            check(
              `The confirmation asks the user to enter ${T.native.command} in ${T.id}'s interface`,
              new RegExp(`enter ${T.native.command} there`, "u").test(
                screenOf(frames.get("confirm"))
                  .map((line) => line.text.trim())
                  .join(" "),
              ),
              show(find(frames.get("confirm"), /there/u)),
            ),
            check(
              `Opened ${T.id}'s own interface on this session`,
              find(native, /driftwood/iu) !== undefined,
              show(find(native, /driftwood/iu)),
            ),
            check(
              "ccish did not type the command for the user",
              find(native, new RegExp(`^❯ ${T.native.command}`, "u")) === undefined,
              show(find(native, /^❯ /u)),
            ),
          ];
      return [
        expectStyle(`Confirms before opening ${T.id}'s interface (title in status.warning)`, confirm, 0, {
          fg: color["status.warning"],
        }),
        ...ran,
        check(
          "On return, the welcome area shows again",
          find(screenOf(returned), new RegExp(`${T.name} v\\d`, "u")) !== undefined,
          show(find(screenOf(returned), new RegExp(`${T.name} v\\d`, "u"))),
        ),
        check(
          "On return, the session's history shows",
          find(returned, /^❯ Remember this word: driftwood/u) !== undefined && find(returned, /^⏺ OK/iu) !== undefined,
          show(find(returned, /^⏺ OK/iu)),
        ),
        check(
          `${T.native.command} was not sent to the model as a message`,
          find(returned, new RegExp(`^❯ ${T.native.command}`, "u")) === undefined,
          show(find(returned, new RegExp(`^❯ ${T.native.command}`, "u"))),
        ),
        check("On return, the session keeps its context", /driftwood/iu.test(answer?.line.text ?? ""), show(answer)),
      ];
    },
  },
  {
    name: "native-print",
    title: "Native command that only prints a result (/usage): no interface switch, the result shows in the transcript",
    async run() {
      if (!T.nativeCommands) return [];
      const session = start([]);
      try {
        await ready(session);
        await session.type("/usage");
        session.key("enter");
        await sleep(400);
        session.mark("running");
        // agy alone can take half a minute to start in print mode.
        if (!(await waitFor(session, /Limit Remaining/u, 150_000))) throw new Error("no usage shown");
        await session.waitQuiet(800, 10_000);
        session.mark("done");
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const done = f.get("done");
      const command = find(done, /^❯ \/usage/u);
      const rows = findAll(done, /Limit Remaining/u);
      // The percentage column starts at the same place on every row.
      const columns = rows.map((row) => row.line.text.search(/\d+%/u));
      return [
        check(
          "A working line shows while the command runs",
          find(f.get("running"), /^[·✢✳✶✻✽] \S+…/u) !== undefined,
          "working line",
        ),
        check("The command is recorded as a local command row", command !== undefined, show(command)),
        check(
          "The result is aligned in columns under the connector",
          rows.length >= 2 && new Set(columns).size === 1 && rows[0]?.line.text.startsWith("  ⎿ \u00a0") === true,
          rows
            .map((row) => row.line.text.trim())
            .join(" | ")
            .slice(0, 160),
        ),
        check(
          "Did not switch to agy's own interface",
          find(screenOf(done), /Antigravity CLI \d/u) === undefined && inputBox(done) !== undefined,
          "no agy banner, input box present",
        ),
      ];
    },
  },
  {
    name: "markdown",
    title: "User message, assistant message and Markdown rendering, turn-end line",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(
          session,
          "Do not call any tools. Reply directly in Markdown with: a level-2 heading; a paragraph containing **bold** and `inline code`; a 3-item bulleted list; a table with 2 columns and 3 rows; a 4-line TypeScript code block; a one-sentence quote.",
        );
        await finishTurn(session, "approve");
      } finally {
        await session.close();
      }
      const frame = (await framesOf(session)).get("done");
      const user = find(frame, /^❯ Do not call any tools/u);
      const bullet = find(frame, /^⏺ /u);
      const inlineCode = (frame ?? []).flatMap((line) =>
        line.runs.filter((run) => run.style.fg === color["markdown.inlineCode"]),
      );
      const table = find(frame, /^ {2}┌─/u);
      const separator = findAll(frame, /^ {2}├─/u);
      const quote = find(frame, /^ {2}▎ /u);
      const codeColored = (frame ?? []).some((line) =>
        line.runs.some((run) => typeof run.style.fg === "string" && run.style.fg.startsWith("p")),
      );
      const done = find(frame, /^✻ \S+ for \d+s · done \d{1,2}:\d{2} (?:AM|PM)$/u);
      const bulletAfterGap = bullet ? frame?.[bullet.line.index - 1]?.text === "" : false;
      return [
        check("User message starts with ❯", user?.col === 0, show(user)),
        expectStyle("User message background userMessage.bg", user, 0, { bg: color["userMessage.bg"] }),
        expectStyle("User message ❯ color userMessage.prompt", user, 0, { fg: color["userMessage.prompt"] }),
        expectStyle("User message text color userMessage.text", user, 2, { fg: color["userMessage.text"] }),
        expectStyle("User message background reaches the last column", user, COLS - 1, { bg: color["userMessage.bg"] }),
        check(
          "Assistant message ⏺ at column 0, text from column 2",
          bullet?.col === 0 && bullet.line.text[1] === " ",
          show(bullet),
        ),
        expectStyle("Assistant message dot text.primary", bullet, 0, { fg: color["text.primary"] }),
        check("One blank line between blocks", bulletAfterGap, show(bullet)),
        check(
          "Inline code uses markdown.inlineCode",
          inlineCode.length > 0,
          inlineCode.map((r) => r.text).join(", ") || "none",
        ),
        check(
          "Tables use box-drawing lines, with a separator between data rows",
          table !== undefined && separator.length >= 2,
          `${show(table)}; separators=${separator.length}`,
        ),
        expectStyle("Quote bar is dim", quote, 2, { dim: true }),
        expectStyle("Quote text is italic", quote, 4, { italic: true }),
        check(
          "Code blocks are highlighted with the ANSI palette",
          codeColored,
          codeColored ? "palette colors present" : "no palette colors",
        ),
        check(
          "Markdown headings show no #",
          !(frame ?? []).some((line) => /^ {2}#{1,6} /u.test(line.text)),
          "no heading markers",
        ),
        check("Turn-end line format ✻ <verb> for Ns · done h:mm AM", done?.col === 0, show(done)),
        expectStyle("Turn-end line color text.secondary", done, 0, { fg: color["text.secondary"] }),
      ];
    },
  },
  {
    name: "read",
    title: "Combined summary of read-only tools",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(session, "Read README.md and src/app.ts, and summarize this project in one sentence.");
        await finishTurn(session, "approve");
      } finally {
        await session.close();
      }
      const frame = (await framesOf(session)).get("done");
      const summary = find(frame, /^ {2}(Read) \d+ files? \(ctrl\+o to expand\)$/u);
      return [
        check("File reads combine into a one-row summary at column 2", summary?.col === 2, show(summary)),
        expectStyle("Summary text text.secondary", summary, 0, { fg: color["text.secondary"] }),
        expectStyle("The count in the summary is bold", summary, 5, { bold: true }),
        check("No separate Read tool row", find(frame, /^⏺ Read\(/u) === undefined, "no ⏺ Read( rows"),
      ];
    },
  },
  {
    name: "edit-approve",
    title: "Edit permission panel, approval, diff",
    async run() {
      resetWorkspace();
      const session = start([]);
      try {
        await ready(session);
        await send(
          session,
          "Do not run any commands. Edit src/app.ts directly: below the add function, add a function sub(a: number, b: number) that returns a - b.",
        );
        await finishTurn(session, "approve");
      } finally {
        await session.close();
      }
      const frames = await framesOf(session);
      const panel = screenOf(frames.get("permission-0"));
      const done = frames.get("done");
      const accentRule = find(panel, /^─{20,}$/u);
      const title = find(panel, /^ Edit file$/u);
      const dashed = findAll(panel, /^╌{20,}$/u);
      const added = find(panel, /^ *\d+ \+(?:export )?function sub/u);
      const question = find(panel, /^ Do you want to make this edit to app\.ts\?$/u);
      const option = find(panel, /^ ❯ 1\. Yes$/u);
      const waiting = find(panel, /⎿ \u00a0Waiting…/u);
      const pendingDot = find(panel, /^⏺ Update\(src\/app\.ts\)$/u);
      const updated = find(done, /^⏺ Update\(src\/app\.ts\)$/u);
      const stats = find(done, /⎿ \u00a0Added \d+ lines?/u);
      const resultRow = find(done, /^ {5} *\d+ \+(?:export )?function sub/u);
      return [
        check(
          "The file was changed as asked",
          /function sub\(/u.test(workspaceFile("src/app.ts")),
          "src/app.ts contains sub",
        ),
        expectStyle("Tool dot while awaiting approval text.secondary", pendingDot, 0, { fg: color["text.secondary"] }),
        check("Result row while awaiting approval is Waiting…", waiting !== undefined, show(waiting)),
        expectStyle("Permission panel top rule accent.interactive", accentRule, 0, { fg: color["accent.interactive"] }),
        expectStyle("Permission panel title Edit file is bold", title, 1, {
          fg: color["accent.interactive"],
          bold: true,
        }),
        check("A dashed rule above and below the preview", dashed.length === 2, `${dashed.length} dashed rules`),
        expectStyle("Dashed rule color rule.dashed", dashed[0], 0, { fg: color["rule.dashed"] }),
        expectStyle(
          "Added line background in the preview diff.added.bg",
          added,
          added ? added.line.text.indexOf("+") : 0,
          {
            bg: color["diff.added.bg"],
          },
        ),
        expectStyle(
          "Added line marker in the preview diff.added.gutter",
          added,
          added ? added.line.text.indexOf("+") : 0,
          {
            fg: color["diff.added.gutter"],
          },
        ),
        check("Question text", question !== undefined, show(question)),
        expectStyle("Selected option accent.interactive", option, 1, { fg: color["accent.interactive"] }),
        check("Bottom hint Esc to cancel", find(panel, /^ Esc to cancel$/u) !== undefined, "Esc to cancel"),
        expectStyle("Tool dot after approval status.success", updated, 0, { fg: color["status.success"] }),
        expectStyle("Tool name Update is bold", updated, 2, { bold: true }),
        check("Result row ⎿ Added N lines follows the connector", stats !== undefined && stats.col === 2, show(stats)),
        check("Result diff rows are indented 5 columns", resultRow !== undefined, show(resultRow)),
        check(
          "Diff line-number width = digits of the largest line number + 1",
          resultRow
            ? /^ {5} \d \+/u.test(resultRow.line.text) ||
                /^ {5} {2}\d \+/u.test(resultRow.line.text) ||
                /^ {5} \d{2} \+/u.test(resultRow.line.text)
            : false,
          show(resultRow),
        ),
      ];
    },
  },
  {
    name: "edit-reject",
    title: "Rejecting an edit",
    async run() {
      resetWorkspace();
      const session = start([]);
      try {
        await ready(session);
        await send(session, T.rejectEdit.prompt);
        await finishTurn(session, "reject");
      } finally {
        await session.close();
      }
      const frames = await framesOf(session);
      const done = frames.get("done");
      const rejectedRow = find(done, /^⏺ (?:Update|Bash)\(/u);
      return [
        check(
          "The file is unchanged after the rejection",
          !T.rejectEdit.changed.test(workspaceFile("src/app.ts")),
          "src/app.ts unchanged",
        ),
        check("A permission panel appeared", frames.has("permission-0"), "permission-0 frame"),
        expectStyle("Rejected tool dot status.rejected", rejectedRow, 0, { fg: color["status.rejected"] }),
        check(
          "Rejected result row",
          find(done, /⎿ \u00a0Rejected/u) !== undefined,
          show(find(done, /⎿ \u00a0Rejected/u)),
        ),
      ];
    },
  },
  {
    name: "bash",
    title: "Running a command, folded output, Ctrl+O to expand",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(session, "Run the command `seq 1 60`, then tell me what the last line of the output is.");
        await finishTurn(session, "approve");
        session.key("ctrl-o");
        await session.waitQuiet(800, 10_000);
        session.mark("expanded");
      } finally {
        await session.close();
      }
      const frames = await framesOf(session);
      const panel = screenOf(frames.get("permission-0"));
      const done = frames.get("done");
      const title = find(done, /^⏺ Bash\(seq 1 60\)$/u);
      const first = find(done, /⎿ \u00a01$/u);
      const fold = find(done, /^ {5}… \+57 lines \(ctrl\+o to expand\)$/u);
      const expanded = frames.get("expanded") ?? [];
      const sixty = find(expanded, /^ {5}60$/u);
      // An agent that runs workspace commands without asking shows no panel; the panel is checked when it asks.
      const asked = frames.has("permission-0");
      return [
        ...(asked || T.asksBeforeCommands
          ? [
              check(
                "Permission panel title Bash command",
                find(panel, /^ Bash command$/u) !== undefined,
                show(find(panel, /^ Bash command$/u)),
              ),
              check(
                "Permission panel shows the command verbatim",
                find(panel, /^ seq 1 60$/u) !== undefined,
                show(find(panel, /^ seq 1 60$/u)),
              ),
            ]
          : []),
        expectStyle("Command tool dot status.success", title, 0, { fg: color["status.success"] }),
        check("The first output line follows the connector", first !== undefined, show(first)),
        check(
          "Only the first 3 output lines show, the rest is folded",
          fold !== undefined && find(done, /^ {5}4$/u) === undefined,
          show(fold),
        ),
        expectStyle("Fold hint is dim", fold, 5, { dim: true }),
        check("Ctrl+O expands the full output", sixty !== undefined, show(sixty)),
      ];
    },
  },
  {
    name: "plan",
    title: "Task list",
    async run() {
      const session = start([]);
      const seen: string[] = [];
      try {
        await ready(session);
        await send(
          session,
          "Do this in 3 steps: 1) read README.md; 2) read src/app.ts; 3) summarize how the two relate. Before you start, record these 3 steps with your task-planning tool, and update their status as you finish each step.",
        );
        const deadline = performance.now() + 240_000;
        while (performance.now() < deadline) {
          const screen = await session.screen();
          if (/[◻◼✔] /u.test(screen) && !seen.includes(screen)) {
            seen.push(screen);
            session.mark(`plan-${seen.length}`);
          }
          if (PERMISSION.test(screen)) session.key("enter");
          if (TURN_DONE.test(screen)) break;
          await sleep(300);
        }
        await sleep(500);
        session.mark("done");
      } finally {
        await session.close();
      }
      const frames = await framesOf(session);
      const planFrames = [...frames.entries()]
        .filter(([key]) => key.startsWith("plan-"))
        .map(([, frame]) => screenOf(frame));
      const inProgress = planFrames.map((frame) => find(frame, /◼ /u)).find(Boolean);
      const completed = planFrames.map((frame) => find(frame, /✔ /u)).find(Boolean);
      const pending = planFrames.map((frame) => find(frame, /◻ /u)).find(Boolean);
      const firstItem = planFrames.map((frame) => find(frame, /⎿ \u00a0[◻◼✔] /u)).find(Boolean);
      const done = frames.get("done");
      return [
        check(
          "The task list shows while the turn runs",
          planFrames.length > 0,
          `${planFrames.length} frames with tasks`,
        ),
        check("The first item follows the connector", firstItem !== undefined, show(firstItem)),
        expectStyle("In-progress task symbol accent.brand", inProgress, 0, { fg: color["accent.brand"] }),
        expectStyle("In-progress task text is bold", inProgress, 2, { bold: true }),
        expectStyle("Completed task symbol status.success", completed, 0, { fg: color["status.success"] }),
        expectStyle("Completed task text is struck through", completed, 2, {
          strike: true,
          fg: color["text.secondary"],
        }),
        check("Pending task symbol ◻", pending !== undefined, show(pending)),
        check("No update_steps tool row", find(done, /update_steps/u) === undefined, "no update_steps rows"),
        check(
          "The task list does not stay after the turn",
          find(screenOf(done), /⎿ \u00a0[◻◼✔] /u) === undefined,
          "no task list after the turn",
        ),
      ];
    },
  },
  {
    name: "interrupt",
    title: "Working line and interruption",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(session, "Do not call any tools. Write a 2000-word essay about the cursor in a terminal.");
        await waitFor(session, /\(\d+s/u, 60_000);
        session.mark("working");
        await sleep(1500);
        session.key("escape");
        await waitFor(session, /Interrupted · What should/u, 30_000);
        await sleep(500);
        session.mark("done");
      } finally {
        await session.close();
      }
      const frames = await framesOf(session);
      const working = screenOf(frames.get("working"));
      const spinner = find(working, /^[·✢✳✶✻✽] \S+… \(\d+s/u);
      const footer = find(working, "esc to interrupt");
      const interrupted = find(
        frames.get("done"),
        new RegExp(`⎿ \u00a0Interrupted · What should ${T.name} do instead\\?$`, "u"),
      );
      const shimmer = spinner ? spinner.line.runs.some((run) => run.style.fg === color["accent.brandShimmer"]) : false;
      return [
        check("Working line format <frame> <verb>… (Ns …)", spinner?.col === 0, show(spinner)),
        expectStyle("Working line symbol accent.brand", spinner, 0, { fg: color["accent.brand"] }),
        check("The working line's verb has a shimmer accent.brandShimmer", shimmer, show(spinner)),
        check("Footer hint esc to interrupt", footer !== undefined, show(footer)),
        check("After Esc, the interruption row shows", interrupted?.col === 2, show(interrupted)),
        expectStyle("Interruption row color text.secondary", interrupted, 3, { fg: color["text.secondary"] }),
      ];
    },
  },
  {
    name: "interrupt-early",
    title: "Ctrl+C right after sending interrupts at once, before the agent has sent anything",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(session, "Do not call any tools. Write a 2000-word essay about the cursor in a terminal.");
        await sleep(300);
        session.mark("ctrl-c");
        session.key("ctrl-c");
        await waitFor(session, /Interrupted · What should/u, 30_000);
        await sleep(500);
        session.mark("interrupted");
        // The session still answers afterwards.
        await send(session, 'Do not call any tools. Reply only with "OK".');
        await waitFor(session, /^⏺ OK$/mu, 60_000);
        await sleep(500);
        session.mark("replied");
      } finally {
        await session.close();
      }
      const frames = await framesOf(session);
      const { at, marks } = timeline(session, "Interrupted · What should");
      const pressed = marks.get("ctrl-c") ?? 0;
      const shown = at.find((time) => time >= pressed);
      const delayMs = shown === undefined ? undefined : Math.round((shown - pressed) * 1000);
      const done = inputBox(frames.get("interrupted"));
      const reply = find(frames.get("replied"), /^⏺ OK$/u);
      return [
        check(
          "The interruption row shows within 1 s of Ctrl+C (Claude Code: under 0.1 s)",
          delayMs !== undefined && delayMs < 1000,
          delayMs === undefined ? "not shown" : `${delayMs} ms`,
        ),
        check(
          "The input box is back to idle, without esc to interrupt",
          done !== undefined && !/esc to interrupt/u.test(done.footer?.text ?? ""),
          `footer=${done?.footer?.text.slice(0, 50)}`,
        ),
        check("The next message gets its reply", reply !== undefined, show(reply)),
      ];
    },
  },
  {
    name: "continue",
    title: "--continue resumes the session",
    async run() {
      const first = start([]);
      try {
        await ready(first);
        await send(first, 'Remember this word: narwhal. Reply only with "OK".');
        await finishTurn(first, "approve");
      } finally {
        await first.close();
      }
      const second = start(["--continue"]);
      try {
        await ready(second);
        await send(second, "What is the word I asked you to remember? Reply only with that word.");
        await finishTurn(second, "approve");
      } finally {
        await second.close();
      }
      const frames = await framesOf(second);
      const readyFrame = frames.get("ready");
      const done = frames.get("done");
      const answer = findAll(done, /^⏺ /u).at(-1);
      return [
        check(
          "The resumed session shows the earlier user message",
          find(readyFrame, /^❯ Remember this word/u) !== undefined,
          show(find(readyFrame, /^❯ Remember this word/u)),
        ),
        check(
          "The resumed session shows the earlier assistant reply",
          find(readyFrame, /^⏺ OK/iu) !== undefined,
          show(find(readyFrame, /^⏺ OK/iu)),
        ),
        check("The resumed session keeps its context", /narwhal/iu.test(answer?.line.text ?? ""), show(answer)),
      ];
    },
  },
  {
    name: "input-editing",
    title:
      "Input box editing: real cursor, moving and deleting, wrapping long text, multiple lines, paste, Esc to clear (against Claude Code measurements)",
    async run() {
      const session = start([]);
      const long =
        "帮我排查一下 src/parser/tokenizer.ts 里的 nextToken 函数：当输入以 UTF-8 BOM 开头时会把第一个 token 识别成 identifier，导致后面的 JSON.parse 报错 Unexpected token，顺便补一个回归测试";
      try {
        await ready(session);
        await step(session, "typed", () => session.type("fix the parser bug"));
        await step(session, "left-6", () => press(session, "left", 6));
        await step(session, "insert-middle", () => session.type("nasty "));
        await step(session, "ctrl-a", () => press(session, "ctrl-a"));
        await step(session, "ctrl-e", () => press(session, "ctrl-e"));
        await step(session, "alt-left-2", () => press(session, "alt-left", 2));
        await step(session, "alt-right", () => press(session, "alt-right"));
        await step(session, "ctrl-w", () => press(session, "ctrl-w"));
        await step(session, "delete-forward", () => press(session, "delete"));
        await step(session, "ctrl-k", () => press(session, "ctrl-k"));
        await step(session, "ctrl-u", () => press(session, "ctrl-u"));
        await step(session, "ctrl-y", () => press(session, "ctrl-y"));
        await step(session, "cleared", () => press(session, "ctrl-c"));
        await step(session, "long", () => session.type(long, 4));
        await step(session, "long-up", () => press(session, "up"));
        await step(session, "long-down", () => press(session, "down"));
        press(session, "ctrl-c");
        await step(session, "line-1", () => session.type("first line\\"));
        await step(session, "backslash-enter", () => press(session, "enter"));
        await step(session, "line-2", () => session.type("second line"));
        await step(session, "alt-enter", () => press(session, "alt-enter"));
        await step(session, "line-3", () => session.type("third"));
        await step(session, "multi-up", () => press(session, "up"));
        await step(session, "multi-up-2", () => press(session, "up"));
        press(session, "ctrl-c");
        await step(session, "paste-short", () => session.paste("line a\nline b\nline c"));
        press(session, "ctrl-c");
        await step(session, "paste-long", () =>
          session.paste(Array.from({ length: 30 }, (_, i) => `line ${i + 1}: const v${i + 1} = ${i + 1};`).join("\n")),
        );
        press(session, "ctrl-c");
        await step(session, "cjk", () => session.type("修复解析器里的空指针问题"));
        await step(session, "cjk-left-3", () => press(session, "left", 3));
        await step(session, "cjk-backspace", () => press(session, "backspace"));
        await step(session, "escape", () => press(session, "escape"));
        await step(session, "escape-2", () => press(session, "escape"));
        await step(session, "bang", () => session.type("!"));
        await step(session, "bang-backspace", () => press(session, "backspace"));
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const footer = (mark: string) => inputBox(f.get(mark))?.footer?.text ?? "";
      const bang = inputBox(f.get("bang"));
      return [
        expectBox("Typed text shows in the input box", f.get("typed"), ["❯ fix the parser bug"]),
        expectCursor(
          "The cursor is the real terminal cursor, at the end of the text (column 20)",
          f.get("typed"),
          0,
          20,
        ),
        expectCursor("After ← 6 times the cursor is at column 14", f.get("left-6"), 0, 14),
        expectBox("Text is inserted at the cursor", f.get("insert-middle"), ["❯ fix the parsnasty er bug"]),
        expectCursor("The cursor follows the insertion (column 20)", f.get("insert-middle"), 0, 20),
        expectCursor("Ctrl+A goes to the line start (column 2)", f.get("ctrl-a"), 0, 2),
        expectCursor("Ctrl+E goes to the line end (column 26)", f.get("ctrl-e"), 0, 26),
        expectCursor("Alt+← twice moves left by words (column 20)", f.get("alt-left-2"), 0, 20),
        expectCursor("Alt+→ moves right by a word (column 22)", f.get("alt-right"), 0, 22),
        expectBox("Ctrl+W deletes the word before the cursor", f.get("ctrl-w"), ["❯ fix the parsnasty  bug"]),
        expectBox("Delete deletes the character after the cursor", f.get("delete-forward"), [
          "❯ fix the parsnasty bug",
        ]),
        expectBox("Ctrl+K deletes to the line end", f.get("ctrl-k"), ["❯ fix the parsnasty"]),
        check(
          "Ctrl+U clears to the line start and hints ctrl+y to paste deleted text",
          footer("ctrl-u").includes("ctrl+y to paste deleted text") &&
            boxText(inputBox(f.get("ctrl-u")))[0] === `❯ ${MESSAGE}`,
          footer("ctrl-u"),
        ),
        expectBox("Ctrl+Y pastes the deleted text back", f.get("ctrl-y"), ["❯ fix the parsnasty"]),
        expectBox(
          "Long mixed CJK text wraps by words with continuation rows indented 2 columns (same breaks as Claude Code)",
          f.get("long"),
          [
            "❯ 帮我排查一下 src/parser/tokenizer.ts 里的 nextToken 函数：当输入以 UTF-8 BOM 开头时会把第一个",
            "  token 识别成 identifier，导致后面的 JSON.parse 报错 Unexpected token，顺便补一个回归测试",
          ],
        ),
        expectCursor("The cursor at the end of the long text is on the second row, column 90", f.get("long"), 1, 90),
        expectCursor(
          "↑ moves between wrapped rows and keeps the column (first row, column 89)",
          f.get("long-up"),
          0,
          89,
        ),
        expectCursor("↓ returns to the original column on the second row (column 90)", f.get("long-down"), 1, 90),
        expectBox("\\ + Enter at the line end starts a new line without sending", f.get("backslash-enter"), [
          "❯ first line",
          "",
        ]),
        expectCursor("After the new line the cursor is at the start of the new row", f.get("backslash-enter"), 1, 2),
        expectBox("Alt+Enter starts a new line", f.get("line-3"), ["❯ first line", "  second line", "  third"]),
        expectCursor("In multi-line input ↑ moves to the same column on the previous line", f.get("multi-up"), 1, 7),
        expectCursor("↑ again goes to the first line", f.get("multi-up-2"), 0, 7),
        expectBox("A 3-line paste is inserted as is", f.get("paste-short"), ["❯ line a", "  line b", "  line c"]),
        expectBox("A 30-line paste folds into a placeholder", f.get("paste-long"), ["❯ [Pasted text #1 +29 lines]"]),
        check(
          "With a folded paste the footer hints paste again to expand",
          footer("paste-long").includes("paste again to expand"),
          footer("paste-long"),
        ),
        expectCursor("CJK characters count as wide: after ← 3 times at column 20", f.get("cjk-left-3"), 0, 20),
        expectBox("Backspace deletes the CJK character before the cursor", f.get("cjk-backspace"), [
          "❯ 修复解析器里的空针问题",
        ]),
        expectCursor("After the deletion the cursor is at column 18", f.get("cjk-backspace"), 0, 18),
        check(
          "The first Esc only hints esc again to clear",
          footer("escape").includes("esc again to clear") &&
            boxText(inputBox(f.get("escape")))[0] === "❯ 修复解析器里的空针问题",
          footer("escape"),
        ),
        expectBox("The second Esc clears the input", f.get("escape-2"), [`❯ ${MESSAGE}`]),
        expectStyle(
          "Typing ! in empty input enters shell mode: input box rule mode.shell",
          bang ? { line: bang.top, col: 0 } : undefined,
          0,
          { fg: color["mode.shell"] },
        ),
        expectStyle(
          "Shell mode prompt ! uses mode.shell",
          bang ? { line: bang.rows[0] as GridLine, col: 0 } : undefined,
          0,
          { fg: color["mode.shell"] },
        ),
        check(
          "Shell mode footer shows ! for shell mode",
          bang?.footer?.text.includes("! for shell mode") === true,
          bang?.footer?.text ?? "none",
        ),
        expectBox("Backspace in empty input leaves shell mode", f.get("bang-backspace"), [`❯ ${MESSAGE}`]),
      ];
    },
  },
  {
    name: "shell-mode",
    title: "! enters shell mode: commands run locally, cd persists, failures are colored, the result goes to the agent",
    async run() {
      const session = start([]);
      const shell = async (mark: string, command: string, turns: number) => {
        await session.type("!");
        await sleep(200);
        await session.type(command);
        session.key("enter");
        await waitTurns(session, turns);
        await sleep(800);
        session.mark(mark);
      };
      try {
        await ready(session);
        await session.type("!");
        await sleep(200);
        await session.type("ls");
        await session.waitQuiet(500, 10_000);
        session.mark("typed");
        session.key("enter");
        await waitTurns(session, 1);
        await sleep(800);
        session.mark("ls");
        await shell("failed", "echo out && echo err >&2 && exit 3", 2);
        await shell("cd", "cd src", 3);
        await shell("pwd", "pwd", 4);
        session.key("up");
        await session.waitQuiet(500, 10_000);
        session.mark("history");
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const done = f.get("pwd");
      const command = find(done, /^! ls\s*$/u);
      const listing = find(done, /⎿  README\.md$/u);
      const failed = find(done, /⎿  out$/u);
      const reply = done ? region(done, /^! ls$/u, /^! echo/u).some((line) => line.startsWith("⏺ ")) : false;
      const pwd = find(done, /⎿  \/.+\/capture-workspace\/src$/u);
      const recalled = inputBox(f.get("history"));
      return [
        check("The command row starts with ! at column 0", command?.col === 0, show(command)),
        expectStyle("Command row ! uses mode.shell", command, 0, { fg: color["mode.shell"] }),
        expectStyle("Command row background shellMessage.bg reaches the last column", command, COLS - 1, {
          bg: color["shellMessage.bg"],
        }),
        check("Command output follows the connector (column 5)", listing !== undefined, show(listing)),
        check(
          "The agent receives the command result and replies",
          reply,
          reply ? "⏺ reply after the command" : "no reply",
        ),
        expectStyle("Output of a non-zero exit uses status.rejected", failed, 5, { fg: color["status.rejected"] }),
        check("cd stays in effect for later commands", pwd !== undefined, show(pwd)),
        check(
          "↑ recalls the previous shell command and returns to shell mode",
          boxText(recalled)[0] === "! pwd" && styleAt(recalled?.rows[0] as GridLine, 0).fg === color["mode.shell"],
          JSON.stringify(boxText(recalled)),
        ),
        noLeftovers(done),
      ];
    },
  },
  {
    name: "table",
    title:
      "Tables with CJK text: natural width, wrapping in cells, records in a narrow terminal (against Claude Code's rendering of the same Markdown)",
    async run() {
      const wide = start([], { cols: 100, rows: 50 });
      try {
        await ready(wide);
        wide.paste(TABLE_PROMPT);
        await sleep(500);
        wide.key("enter");
        await finishTurn(wide, "approve");
      } finally {
        await wide.close();
      }
      const narrow = start([], { cols: 50, rows: 50 });
      try {
        await ready(narrow);
        narrow.paste(TABLE_PROMPT);
        await sleep(500);
        narrow.key("enter");
        await finishTurn(narrow, "approve");
      } finally {
        await narrow.close();
      }
      currentScenario = "table-100";
      const wideFrame = (await framesOf(wide)).get("done");
      currentScenario = "table-50";
      const narrowFrame = (await framesOf(narrow)).get("done");
      currentScenario = "table";
      const header = find(wideFrame, /^ {2}│ +名称 +│/u);
      return [
        compareLines(
          "100 columns: link, two tables, task list and nested numbering match Claude Code row by row",
          region(wideFrame, /^⏺ 普通段落/u, /三级标题/u),
          EXPECTED_TABLES_100,
        ),
        compareLines(
          "50 columns: the table that does not fit becomes records, the other wraps within cells, matching Claude Code row by row",
          region(narrowFrame, /^⏺ 普通段落/u, /三级标题/u),
          EXPECTED_TABLES_50,
        ),
        check("Table headers are not bold", header ? !styleAt(header.line, 6).bold : false, show(header)),
        expectStyle("Field names are bold in records", find(narrowFrame, /^ {2}名称: tokenizer/u), 2, { bold: true }),
        expectStyle("The link address is underlined", find(wideFrame, /\(https:\/\/example\.com\/docs\)/u), 19, {
          underline: true,
        }),
      ];
    },
  },
  {
    name: "long-reply",
    title:
      "A reply longer than a screen: the input box stays at the bottom while streaming, no duplicates in the scrollback",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(
          session,
          'Do not call any tools. Output 120 lines, one per line: line n is "Line n:" followed by a sentence of about ten words. Do not use a code block and do not write anything else.',
        );
        for (let i = 1; i <= 8; i++) {
          await sleep(2000);
          session.mark(`streaming-${i}`);
        }
        await finishTurn(session, "approve");
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const done = f.get("done") ?? [];
      const counts = new Map<number, number>();
      for (const line of done) {
        const match = /\bLine\s*(\d+)\s*:/u.exec(line.text);
        if (match) counts.set(Number(match[1]), (counts.get(Number(match[1])) ?? 0) + 1);
      }
      const missing = Array.from({ length: 120 }, (_, i) => i + 1).filter((n) => !counts.has(n));
      const repeated = [...counts.entries()].filter(([, n]) => n > 1).map(([k]) => k);
      const streaming = [...f.entries()].filter(([mark]) => mark.startsWith("streaming-")).map(([, frame]) => frame);
      const boxed = streaming.filter((frame) => {
        const box = inputBox(frame);
        const screen = screenOf(frame).filter((line) => line.text.trim());
        return box !== undefined && screen.at(-1)?.index === box.footer?.index;
      });
      const userEcho = done.filter((line) => line.text.startsWith("❯ Do not call any tools. Output 120 lines")).length;
      return [
        check(
          "All 120 lines appear",
          missing.length === 0,
          missing.length ? `missing ${missing.slice(0, 10).join(",")}` : "1..120 present",
        ),
        check(
          "Each line appears once (no duplicates in the scrollback)",
          repeated.length === 0,
          repeated.length ? `repeated ${repeated.slice(0, 10).join(",")}` : "no repeats",
        ),
        check("The user message appears once", userEcho === 1, `${userEcho} copies`),
        check(
          "The input box and footer stay at the bottom of the screen while streaming",
          boxed.length === streaming.length,
          `${boxed.length}/${streaming.length} frames`,
        ),
        noLeftovers(done),
      ];
    },
  },
  {
    name: "dev-loop",
    title: "Development loop: run the tests, find the failure, change the code, run the tests again",
    files: DEV_PROJECT,
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(
          session,
          "Run npm test, find out why it fails and fix src/tokenizer.js, then run npm test again to confirm that everything passes.",
        );
        await finishTurn(session, "approve", 420_000);
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const done = f.get("done");
      const bash = findAll(done, /^⏺ Bash\(/u);
      const update = find(done, /^⏺ (?:Update|Write)\(/u);
      const added = (done ?? []).some((line) => line.runs.some((run) => run.style.bg === color["diff.added.bg"]));
      let testsPass = false;
      let testOutput = "";
      try {
        testOutput = execFileSync("node", ["--test"], { cwd: WORKSPACE_DIR, encoding: "utf8", stdio: "pipe" });
        testsPass = true;
      } catch (error) {
        testOutput = String((error as { stdout?: string }).stdout ?? error);
      }
      const permissions = [...f.keys()].filter((mark) => mark.startsWith("permission-")).length;
      return [
        check("Commands show as ⏺ Bash(…), at least twice", bash.length >= 2, bash.map(show).join(" | ") || "none"),
        check(
          "The code change is in the transcript: an edit call with a diff, or a command that changes the file",
          (update !== undefined && added) || find(done, /^⏺ Bash\(.*tokenizer\.js/u) !== undefined,
          show(update ?? find(done, /^⏺ Bash\(.*tokenizer\.js/u)),
        ),
        check(
          "Permission requests appear one at a time and are approved",
          permissions >= 1,
          `${permissions} permission prompts`,
        ),
        check(
          "The tests pass after the fix (node --test run again in the workspace)",
          testsPass,
          testOutput
            .split("\n")
            .filter((l) => /^# (pass|fail)/u.test(l))
            .join(", "),
        ),
        noLeftovers(done),
      ];
    },
  },
  {
    name: "paste-prompt",
    title: "Pasting a stack trace with a question: folded placeholder, the full content is sent",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        session.paste(STACK_TRACE);
        await sleep(300);
        await session.type(
          " What is the most likely cause of this error? Answer in one sentence and do not call any tools.",
        );
        await session.waitQuiet(500, 10_000);
        session.mark("typed");
        session.key("enter");
        await finishTurn(session, "approve");
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const typed = inputBox(f.get("typed"));
      const done = f.get("done");
      const first = find(done, /^❯ TypeError: Cannot read properties of undefined/u);
      const last =
        find(done, /^ {2}at Module\.load .*What is the most likely cause/u) ?? find(done, /^ {2}\s*at Module\.load/u);
      return [
        check(
          "The input box shows the folded placeholder",
          boxText(typed)[0]?.startsWith("❯ [Pasted text #1 +11 lines] What is the most likely cause") === true,
          JSON.stringify(boxText(typed)),
        ),
        check("The sent user message has the first line of the full stack", first !== undefined, show(first)),
        check("The sent user message has the last line of the full stack", last !== undefined, show(last)),
        expectStyle("Every stack line has the user message background", last, 0, { bg: color["userMessage.bg"] }),
        check("The agent replies", findAll(done, /^⏺ /u).length >= 1, show(findAll(done, /^⏺ /u)[0])),
      ];
    },
  },
  {
    name: "queue-history",
    title: "Typing while a turn runs: queued sending; ↑ through the history",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(session, "Do not call any tools. Describe the cursor in a terminal in 8 sentences.");
        await waitFor(session, /\(\d+s/u, 60_000);
        await session.type("Then sum it up in one sentence.");
        session.key("enter");
        // The spinner keeps animating, so the frame is taken after a fixed pause rather than a quiet period.
        await sleep(1200);
        session.mark("queued");
        await waitTurns(session, 2, 300_000);
        await sleep(800);
        session.mark("done");
        session.key("up");
        await session.waitQuiet(500, 10_000);
        session.mark("history-1");
        session.key("up");
        await session.waitQuiet(500, 10_000);
        session.mark("history-2");
        session.key("down");
        session.key("down");
        await session.waitQuiet(500, 10_000);
        session.mark("history-back");
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const queuedFrame = f.get("queued");
      const queuedRow = find(queuedFrame, /^❯ Then sum it up in one sentence\./u);
      const queuedHint = find(queuedFrame, /⎿ \u00a0Queued · ctrl\+x ctrl\+s to send now$/u);
      const queuedBox = boxText(inputBox(queuedFrame));
      const done = f.get("done");
      const users = findAll(done, /^❯ (?:Do not call any tools|Then sum it up in one sentence)/u);
      const h1 = inputBox(f.get("history-1"));
      const h2 = inputBox(f.get("history-2"));
      return [
        check(
          "A message sent while a turn runs is queued above the working line",
          queuedRow !== undefined,
          show(queuedRow),
        ),
        expectStyle("The queued message is text.secondary", queuedRow, 2, { fg: color["text.secondary"] }),
        expectStyle("The queued message has the user message background", queuedRow, 0, {
          bg: color["userMessage.bg"],
        }),
        check("Below the queued message: Queued · ctrl+x ctrl+s to send now", queuedHint?.col === 2, show(queuedHint)),
        check(
          "The input box hints Press up to edit queued messages",
          queuedBox[0] === "❯ Press up to edit queued messages",
          JSON.stringify(queuedBox),
        ),
        check("The queued message is sent after the turn ends", users.length === 2, users.map(show).join(" | ")),
        check(
          "↑ recalls the latest message, the rule reads History 2/2",
          boxText(h1)[0] === "❯ Then sum it up in one sentence." && h1?.top.text.includes("History 2/2") === true,
          `${h1?.top.text.slice(0, 30)} ${JSON.stringify(boxText(h1))}`,
        ),
        check(
          "↑ again recalls the earlier message",
          boxText(h2)[0]?.startsWith("❯ Do not call any tools. Describe the cursor") === true,
          JSON.stringify(boxText(h2)),
        ),
        expectBox("↓ past the latest entry restores the empty input", f.get("history-back"), [`❯ ${MESSAGE}`]),
        noLeftovers(done),
      ];
    },
  },
  {
    name: "resize",
    title: "Resizing the terminal: the input box is redrawn at the new width, with no ghost copy",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(session, 'Reply only with "OK".');
        await finishTurn(session, "approve");
        session.resize(80, ROWS);
        await session.waitQuiet(800, 10_000);
        session.mark("narrow");
        await session.type("typing on after the resize");
        await session.waitQuiet(500, 10_000);
        session.mark("typed");
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const box = inputBox(f.get("narrow"), 80);
      const screen = screenOf(f.get("narrow"));
      const rules = screen.filter((line) => /^─{10,}/u.test(line.text));
      const typed = inputBox(f.get("typed"), 80);
      const cursor = cursorIn(f.get("typed"));
      return [
        check(
          "The input box rules are redrawn at 80 columns",
          box !== undefined && stringWidth(box.top.text) === 80,
          box ? `${stringWidth(box.top.text)} cols` : "no 80-col box",
        ),
        check(
          "One input box on the screen (no ghost copy at the old width)",
          rules.length === 2,
          `${rules.length} rule rows`,
        ),
        check(
          "While typing on, the cursor is on the prompt row",
          cursor?.visible === true && typed?.rows[0]?.index === cursor.row,
          cursor ? formatCursor(cursor) : "none",
        ),
      ];
    },
  },
  {
    name: "subagent",
    title: "Starting subagents: shown together as a group of background agents, listed by role",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(
          session,
          "Start two subagents that work in parallel: one reads README.md and summarizes it, the other reads src/app.ts and lists the exported functions. Once both subagents have finished, combine their results in two sentences.",
        );
        await finishTurn(session, "approve", 360_000);
      } finally {
        await session.close();
      }
      const done = (await framesOf(session)).get("done");
      const head = find(done, /^⏺ \d+ background agents? launched$/u);
      const branches = (done ?? []).filter((line) => /^ {3}[├└] \S/u.test(line.text));
      return [
        check("Subagent launches combine into one row ⏺ N background agents launched", head?.col === 0, show(head)),
        expectStyle("The dot of launched subagents is status.success", head, 0, { fg: color["status.success"] }),
        check(
          "One row per subagent, tree branches at column 3",
          branches.length >= 1,
          branches.map((line) => line.text.trim()).join(" | "),
        ),
        expectStyle("Subagent names are bold", branches[0] ? { line: branches[0], col: 5 } : undefined, 0, {
          bold: true,
        }),
        check(
          "The raw tool name invoke_subagent does not show",
          find(done, /invoke_subagent/u) === undefined,
          "no raw tool name",
        ),
        check(
          "Local file links in the reply show only their text",
          find(done, /file:\/\//u) === undefined,
          show(find(done, /file:\/\//u)),
        ),
        noLeftovers(done),
      ];
    },
  },
  {
    name: "background-task",
    title: "Background command: Running in the background, reported separately when it ends",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await send(
          session,
          "Run the command `for i in 1 2 3 4 5 6; do echo tick $i; sleep 4; done` in the background. Do not wait for it to finish: first tell me it has started. Then, after a while, check the background command's status and output, and once it has finished, tell me the last line of its output.",
        );
        await finishTurn(session, "approve", 360_000);
        // An agent may end its turn while the command still runs; it reports the end on its own later.
        if (/shells? still running/u.test(await session.screen())) {
          await waitFor(session, /Background command ".+" (completed|failed)/u, 60_000);
          await session.waitQuiet(800, 10_000);
          session.mark("done");
        }
      } finally {
        await session.close();
      }
      const done = (await framesOf(session)).get("done");
      const bash = find(done, /^⏺ Bash\(for i in 1 2 3 4 5 6/u);
      const running = bash ? done?.find((line) => line.index === bash.line.index + 1) : undefined;
      const finished = find(done, /^⏺ Background command ".+" completed \(exit code 0\)$/u);
      return [
        check("The command row shows as ⏺ Bash(…)", bash !== undefined, show(bash)),
        check(
          "Once the agent works on, the command's result row is Running in the background",
          running?.text.includes("Running in the background") === true,
          running?.text ?? "none",
        ),
        expectStyle("The background command's dot is status.success", bash, 0, { fg: color["status.success"] }),
        check("When the command ends, a separate row reports its exit code", finished?.col === 0, show(finished)),
        check(
          "The background command is not marked Interrupted",
          find(done, /⎿ \u00a0Interrupted$/u) === undefined,
          "no Interrupted rows",
        ),
        noLeftovers(done),
      ];
    },
  },
  {
    name: "question",
    title: "The agent asks a question: choice card, single and multiple choice, answer record",
    async run() {
      const session = start([]);
      const CARD = /Enter to select · ↑\/↓ to navigate · Esc to cancel/u;
      const asking = T.questions ?? { shiftTabs: 0, multiSelect: true };
      try {
        await ready(session);
        for (let i = 0; i < asking.shiftTabs; i++) {
          session.key("shift-tab");
          await session.waitQuiet(600, 10_000);
        }
        await send(
          session,
          "Before you start, use your tool for asking the user questions to ask me a single-choice question: Should this project use TypeScript or JavaScript? Give me two options to choose from. After I answer, reply with only one line of hello world code in the language I chose, and do not modify any files.",
        );
        if (!(await waitFor(session, CARD, 180_000))) throw new Error("question card did not appear");
        await session.waitQuiet(800, 10_000);
        session.mark("card");
        session.key("down");
        await session.waitQuiet(400, 10_000);
        session.mark("card-down");
        session.key("down");
        await session.waitQuiet(400, 10_000);
        session.mark("type-row");
        await session.type("Rust 2024");
        await session.waitQuiet(400, 10_000);
        session.mark("typed");
        session.key("enter");
        await waitTurns(session, asking.shiftTabs > 0 ? 1 : 2);
        await sleep(800);
        session.mark("answered");
        if (asking.multiSelect) {
          await send(
            session,
            "Now use your question tool to ask me a multiple-choice question: which checks should be enabled? The options are lint, test and typecheck, and I can pick more than one. After I answer, reply only with the ones I picked.",
          );
          if (!(await waitFor(session, CARD, 180_000))) throw new Error("multi-select card did not appear");
          await session.waitQuiet(800, 10_000);
          session.mark("multi");
          session.key("enter");
          await session.waitQuiet(300, 5_000);
          session.key("down");
          await session.waitQuiet(300, 5_000);
          session.key("enter");
          await session.waitQuiet(400, 5_000);
          session.mark("multi-ticked");
          session.key("down");
          await session.waitQuiet(300, 5_000);
          session.key("down");
          await session.waitQuiet(300, 5_000);
          await session.type("format");
          await session.waitQuiet(400, 5_000);
          session.mark("multi-typed");
          session.key("tab");
          await session.waitQuiet(300, 5_000);
          session.key("enter");
          await waitTurns(session, 4);
          await sleep(800);
          session.mark("multi-answered");
        }
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const cardFrame = screenOf(f.get("card"));
      // The chip shows the question's header when the agent gives one, as Claude Code's does.
      const chip = find(cardFrame, /^ ☐ .+ $/u);
      // The card's question starts at column 0; the prompt that asked for it does not.
      const question = find(cardFrame, /^(?!❯)\S.*TypeScript or JavaScript\?/u);
      const first = find(cardFrame, /^❯ 1\. /u);
      const typeRow = find(cardFrame, /^ {2}3\. Type something\.$/u);
      const chat = find(cardFrame, /^ {2}4\. Chat about this$/u);
      const moved = find(screenOf(f.get("card-down")), /^❯ 2\. JavaScript/u);
      const field = find(screenOf(f.get("type-row")), /^❯ 3\. Type something\.$/u);
      const fieldCursor = cursorIn(f.get("type-row"));
      const typed = find(screenOf(f.get("typed")), /^❯ 3\. Rust 2024$/u);
      const typedCursor = cursorIn(f.get("typed"));
      const answered = f.get("answered");
      const head = find(answered, new RegExp(`^⏺ Answered ${T.name}'s questions:$`, "u"));
      const answerRow = find(answered, /⎿ \u00a0· .*TypeScript or JavaScript\? → Rust 2024$/u);
      const reply = findAll(answered, /^⏺ /u).at(-1);
      const ticked = findAll(screenOf(f.get("multi-ticked")), /\[✔\]/u);
      const multiTyped = find(screenOf(f.get("multi-typed")), /^❯ 4\. \[✔\] format$/u);
      const multiAnswer = find(f.get("multi-answered"), /⎿ \u00a0· .+ → .+, .+, format$/u);
      const multiChecks = [
        check(
          "In a multiple-choice question Enter ticks an option, shown as [✔]",
          ticked.length === 2,
          ticked.map(show).join(" | "),
        ),
        expectStyle("The tick mark is status.success", ticked[0], 0, { fg: color["status.success"] }),
        check("In a multiple-choice question, typing an answer ticks it", multiTyped !== undefined, show(multiTyped)),
        check(
          "Multiple answers are joined with commas, the typed one last",
          multiAnswer !== undefined,
          show(multiAnswer),
        ),
        check(
          "In a multiple-choice card Submit takes no number, Chat about this is 5.",
          find(screenOf(f.get("multi")), /^ {2}5\. Chat about this$/u) !== undefined,
          show(find(screenOf(f.get("multi")), /Chat about this/u)),
        ),
      ];
      return [
        expectStyle("Card label chip: black text on accent.interactive", chip, 1, { bg: color["accent.interactive"] }),
        expectStyle("The question is bold", question, 0, { bold: true }),
        expectStyle("The first option is selected by default, ❯ in accent.interactive", first, 0, {
          fg: color["accent.interactive"],
        }),
        expectStyle("The Type something row is text.secondary", typeRow, 5, { fg: color["text.secondary"] }),
        check("The last option is Chat about this", chat !== undefined, show(chat)),
        check("↓ moves the selection", moved !== undefined, show(moved)),
        expectStyle("Selected, the empty Type something field shows its placeholder dimmed", field, 5, { dim: true }),
        check(
          "The cursor waits in the Type something field, at column 5",
          fieldCursor?.visible === true && fieldCursor.row === field?.line.index && fieldCursor.col === 5,
          fieldCursor ? formatCursor(fieldCursor) : "no cursor",
        ),
        check("Typing on that row, digits included, fills the field", typed !== undefined, show(typed)),
        expectStyle("The typed answer is in the default color", typed, 5, { fg: undefined }),
        check(
          "The cursor follows the typed text",
          typedCursor?.visible === true && typedCursor.row === typed?.line.index && typedCursor.col === 14,
          typedCursor ? formatCursor(typedCursor) : "no cursor",
        ),
        check(
          "While the card shows, agy's own text copy of the options does not",
          find(cardFrame, /- \[1\]/u) === undefined,
          "no text copy",
        ),
        check(`After answering, Answered ${T.name}'s questions: shows`, head?.col === 0, show(head)),
        check("The typed answer is recorded as · question → answer", answerRow !== undefined, show(answerRow)),
        check(
          "The agent receives the answer and goes on",
          /Rust|println|fn main/u.test(reply?.line.text ?? "") ||
            (asking.shiftTabs > 0 && /Rust/u.test(bufferText(session))),
          show(reply),
        ),
        ...(asking.multiSelect ? multiChecks : []),
        check(
          "The raw tool name ask_question does not show",
          find(answered, /ask_question/u) === undefined,
          "no raw tool name",
        ),
      ];
    },
  },
  {
    name: "plan-review",
    title: "Plan mode: the plan document shows as Markdown, carried out after confirming on the review card",
    async run() {
      const session = start([]);
      try {
        await ready(session);
        for (let i = 0; i < T.planShiftTabs; i++) {
          session.key("shift-tab");
          await session.waitQuiet(600, 10_000);
        }
        session.mark("plan-mode");
        await send(
          session,
          "In src/app.ts, below the add function, add a function sub(a: number, b: number) that returns a - b. Give me a plan first and wait for my confirmation before you change anything.",
        );
        // Commands agy runs while it plans still ask for permission; approve them until the plan is up.
        const reviewBy = performance.now() + 300_000;
        let reviewed = false;
        while (performance.now() < reviewBy) {
          const screen = await session.screen();
          if (/Implement this plan\?/u.test(screen)) {
            reviewed = true;
            break;
          }
          if (PERMISSION.test(screen)) {
            session.key("enter");
            await sleep(1500);
            continue;
          }
          if ((bufferText(session).match(/✻ \S+ for \d+/gu) ?? []).length >= 1) break;
          await sleep(500);
        }
        await session.waitQuiet(800, 10_000);
        session.mark("review");
        if (reviewed) {
          session.key("enter");
          const doneBy = performance.now() + 360_000;
          while (performance.now() < doneBy) {
            const screen = await session.screen();
            if (PERMISSION.test(screen)) {
              session.key("enter");
              await sleep(1500);
              continue;
            }
            if ((bufferText(session).match(/✻ \S+ for \d+/gu) ?? []).length >= 2) break;
            await sleep(500);
          }
          await sleep(800);
        }
        session.mark("done");
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const mode = find(screenOf(f.get("plan-mode")), "⏸ plan mode on");
      const review = f.get("review");
      const source = workspaceFile("src/app.ts");
      const changed = check(
        "After the confirmation, src/app.ts was changed as planned",
        /function sub\(a: number, b: number\)/u.test(source),
        source
          .split("\n")
          .filter((l) => l.includes("sub"))
          .join(" | ") || "no sub",
      );
      const modeCheck = expectStyle("Shift+Tab enters plan mode", mode, 0, { fg: color["mode.plan"] });
      const choice = find(screenOf(review), /^ ?❯ 1\. Yes, implement this plan$/u);
      if (T.planReview === "panel") {
        const title = find(screenOf(review), /^ Plan$/u);
        const question = find(screenOf(review), /^ Implement this plan\?$/u);
        return [
          modeCheck,
          expectStyle("The plan confirmation panel title Plan is accent.interactive", title, 1, {
            fg: color["accent.interactive"],
          }),
          check(
            "The panel shows the plan",
            (title ? screenOf(review).filter((l) => l.index > title.line.index && l.text.trim()).length : 0) > 4,
            show(title),
          ),
          check("The panel question is the agent's own wording", question !== undefined, show(question)),
          check("The options use the agent's own wording", choice !== undefined, show(choice)),
          changed,
        ];
      }
      const plan = find(review, T.planTitle ?? /^⏺ Plan\(.+\.md\)$/u);
      const raw = find(review, /^ {5,}\d+ \+# /u);
      const answered = find(f.get("done"), /⎿ \u00a0· Implement this plan\? → Yes, implement this plan$/u);
      return [
        modeCheck,
        check("The plan document shows as its own row", plan?.col === 0, show(plan)),
        check("The plan renders as Markdown, not as an added diff", raw === undefined, show(raw)),
        check(
          "When the agent asks for review, a card offers Yes, implement this plan",
          choice !== undefined,
          show(choice),
        ),
        check("After choosing, the answer record shows", answered !== undefined, show(answered)),
        changed,
      ];
    },
  },
  {
    name: "mention",
    title:
      "@ file mentions: completion menu, Tab to accept, the files and directories read are listed under the message",
    files: MENTION_FILES,
    async run() {
      const session = start([]);
      try {
        await ready(session);
        await step(session, "menu", () => session.type("@app"));
        await step(session, "menu-down", () => session.key("down"));
        await step(session, "accepted", () => session.key("tab"));
        // CJK text with a full-width question mark right before the second mention: the mention starts after it.
        await step(session, "typed", () =>
          session.type("导出了哪些函数？@src/utils/ 里有哪些文件？只回答名字，不要调用工具。"),
        );
        session.key("enter");
        await finishTurn(session, "approve");
        await step(session, "dir-menu", () => session.type("@src/u"));
        await step(session, "dir-escape", () => session.key("escape"));
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const menuRow = find(f.get("menu"), /^ {4}(\+ src\/app\.ts)$/u);
      const chosen = find(f.get("menu-down"), /^ {2}(❯ \+ src\/app\.ts)$/u);
      const done = f.get("done");
      const read = find(done, new RegExp(`${CONNECTOR_RE}Read (src/app\\.ts) \\(7 lines\\)$`, "u"));
      const listed = find(done, new RegExp(`${CONNECTOR_RE}Listed directory (src/utils/)$`, "u"));
      const user = find(done, /^❯ @src\/app\.ts 导出了哪些函数？@src\/utils\//u);
      const reply = region(done, /^⏺/u, /^✻/u).join("\n");
      const dirMenu = find(f.get("dir-menu"), /^ {4}\+ src\/utils\/$/u);
      const escaped = inputBox(f.get("dir-escape"));
      return [
        check(
          "After typing @, matching files are listed under the input box, rows starting with +",
          menuRow?.col === 4,
          show(menuRow),
        ),
        expectStyle("Suggestion rows are text.secondary", menuRow, 0, { fg: color["text.secondary"] }),
        check("No row is selected before ↓", find(f.get("menu"), /❯ \+ /u) === undefined, "no ❯ row"),
        expectStyle("↓ selects the first row, the whole row in accent.interactive", chosen, 0, {
          fg: color["accent.interactive"],
        }),
        expectBox("After Tab the input box holds @path and a space", f.get("accepted"), ["❯ @src/app.ts"]),
        expectCursor("After accepting, the cursor is after the space", f.get("accepted"), 0, 14),
        check("The sent message keeps the @paths", user !== undefined, show(user)),
        check("The files read and their line counts are listed under the message", read !== undefined, show(read)),
        expectStyle("The file path is bold", read, 0, { bold: true, fg: color["text.secondary"] }),
        check("The directory is listed as Listed directory", listed !== undefined, show(listed)),
        check(
          `${T.name} read the file and the directory (the reply names add, mul and the files in utils)`,
          /add/u.test(reply) && /mul/u.test(reply) && /upper|double|strings|numbers/u.test(reply),
          reply.replace(/\n/gu, " ").slice(0, 160),
        ),
        check("Typing a directory prefix lists the directory and its files", dirMenu !== undefined, show(dirMenu)),
        check(
          "Esc closes the suggestion menu and keeps the input",
          boxText(escaped)[0] === "❯ @src/u" && /mode on|for shortcuts/u.test(escaped?.footer?.text ?? ""),
          `${JSON.stringify(boxText(escaped))} footer=${escaped?.footer?.text.slice(0, 40)}`,
        ),
        noLeftovers(done),
      ];
    },
  },
  {
    name: "mention-outside",
    title:
      "@ paths outside the project: ../, ~/ and / list that directory, Tab or Enter opens a directory and takes a file",
    files: MENTION_FILES,
    async run() {
      // A sibling of the workspace with known entries, one of them hidden.
      const outside = join(WORKSPACE_DIR, "..", "capture-outside");
      rmSync(outside, { recursive: true, force: true });
      mkdirSync(join(outside, "lib"), { recursive: true });
      writeFileSync(join(outside, "notes.md"), "# Notes\n");
      writeFileSync(join(outside, "lib", "util.ts"), "export const one = 1;\n");
      writeFileSync(join(outside, ".hidden"), "secret\n");
      const session = start([]);
      const clear = async () => {
        session.key("ctrl-c");
        await session.waitQuiet(400, 5000);
      };
      try {
        await ready(session);
        await step(session, "parent", () => session.type("@../capture-o"));
        await step(session, "opened", () => session.key("tab"));
        await step(session, "down", () => session.key("down"));
        await step(session, "taken", () => session.key("enter"));
        await clear();
        await step(session, "home", () => session.type("@~/"));
        await clear();
        await step(session, "root", () => session.type("@/"));
        await clear();
        await step(session, "hidden", () => session.type("@../capture-outside/."));
        await clear();
      } finally {
        await session.close();
        rmSync(outside, { recursive: true, force: true });
      }
      const f = await framesOf(session);
      const below = (frame: GridLine[] | undefined) => {
        const box = inputBox(frame);
        return screenOf(frame).filter((line) => box !== undefined && line.index > box.bottom.index);
      };
      const parentRow = find(f.get("parent"), /^ {2}(❯ \.\.\/capture-outside\/)$/u);
      const openedRows = below(f.get("opened")).map((line) => line.text.replace(/\s+$/u, ""));
      const downRow = find(f.get("down"), /^ {2}(❯ \.\.\/capture-outside\/notes\.md)$/u);
      const taken = inputBox(f.get("taken"));
      const homeRows = below(f.get("home")).filter((line) => /^ {2}(?:❯| ) ~\/\S/u.test(line.text));
      const rootRow = find(f.get("root"), /^ {4}(\/bin\/)$/u);
      const hidden = inputBox(f.get("hidden"));
      return [
        check(
          "A path from ../ lists the parent directory's entries, the first row selected, without +",
          parentRow?.col === 2,
          show(parentRow),
        ),
        expectStyle("The selected row is accent.interactive", parentRow, 0, { fg: color["accent.interactive"] }),
        expectBox("Tab on a directory puts its path in the input, without a space", f.get("opened"), [
          "❯ @../capture-outside/",
        ]),
        expectCursor("The cursor is after the /", f.get("opened"), 0, 22),
        check(
          "The directory's entries are listed: directories first, hidden entries left out",
          JSON.stringify(openedRows.slice(0, 2)) ===
            JSON.stringify(["  ❯ ../capture-outside/lib/", "    ../capture-outside/notes.md"]) &&
            !openedRows.some((row) => row.includes(".hidden")),
          JSON.stringify(openedRows),
        ),
        check("↓ selects the next row", downRow !== undefined, show(downRow)),
        expectBox("Enter on a file puts its path and a space in the input", f.get("taken"), [
          "❯ @../capture-outside/notes.md",
        ]),
        expectCursor("The cursor is after the space", f.get("taken"), 0, 31),
        check(
          "After a file is taken the list closes",
          /mode on|for shortcuts/u.test(taken?.footer?.text ?? ""),
          `footer=${taken?.footer?.text.slice(0, 40)}`,
        ),
        check(
          `~/ lists the home directory, at most ${tokens.input.mentionPathRows} rows`,
          homeRows.length > 0 && homeRows.length <= tokens.input.mentionPathRows,
          // Only the count: the entries name what is in the user's home directory.
          `${homeRows.length} rows`,
        ),
        check("/ lists the root directory", rootRow?.col === 4, show(rootRow)),
        check(
          "Hidden entries are not offered",
          /mode on|for shortcuts/u.test(hidden?.footer?.text ?? ""),
          `footer=${hidden?.footer?.text.slice(0, 40)}`,
        ),
        noLeftovers(f.get("end")),
      ];
    },
  },
  {
    name: "image",
    title:
      "Images: Ctrl+V pastes the clipboard image, a dragged-in image file, the images are listed under the message",
    async run() {
      const red = join(WORKSPACE_DIR, "red.png");
      const blue = join(WORKSPACE_DIR, "blue.png");
      writeFileSync(red, solidPng(48, 32, [220, 40, 40]));
      writeFileSync(blue, solidPng(32, 32, [40, 60, 220]));
      const saved = clipboard.text();
      const session = start([]);
      try {
        await ready(session);
        clipboard.setPng(red);
        // The clipboard is read in the background; the placeholder appears once it has been.
        await step(session, "pasted", async () => {
          session.key("ctrl-v");
          await waitFor(session, /\[Image #1\]/u, 10_000);
        });
        await step(session, "dragged", async () => {
          await session.type(" and ");
          session.paste(blue);
        });
        await session.type(" What color is each of them? Answer only with the colors and do not call any tools.");
        session.key("enter");
        await finishTurn(session, "approve");
        clipboard.setPng(red);
        await step(session, "again", async () => {
          session.key("ctrl-v");
          await waitFor(session, /\[Image #3\]/u, 10_000);
        });
        await step(session, "backspace", () => session.key("backspace"));
      } finally {
        await session.close();
        clipboard.setText(saved);
      }
      const f = await framesOf(session);
      const done = f.get("done");
      const first = find(done, new RegExp(`^ {2}${CONNECTOR_RE}(\\[Image #1\\])$`, "u"));
      const second = find(done, new RegExp(`^ {2}${CONNECTOR_RE}(\\[Image #2\\])$`, "u"));
      const reply = region(done, /^⏺/u, /^✻/u).join(" ");
      return [
        expectBox("Ctrl+V inserts [Image #1] in the input box", f.get("pasted"), ["❯ [Image #1]"]),
        expectCursor("No space is added after the placeholder", f.get("pasted"), 0, 12),
        expectBox("A pasted image file path becomes an image too", f.get("dragged"), ["❯ [Image #1] and [Image #2]"]),
        check(
          "Both images are listed under the message, one per row",
          first !== undefined && second !== undefined,
          `${show(first)} | ${show(second)}`,
        ),
        expectStyle("The connector of image rows is text.secondary", first, -3, { fg: color["text.secondary"] }),
        check(
          `${T.name} saw the images (the reply names red and blue)`,
          /red/iu.test(reply) && /blue/iu.test(reply),
          reply.slice(0, 120),
        ),
        expectBox("Numbering continues within the session", f.get("again"), ["❯ [Image #3]"]),
        expectBox("Backspace after a placeholder deletes it whole", f.get("backspace"), [`❯ ${MESSAGE}`]),
        noLeftovers(done),
      ];
    },
  },
  {
    name: "history-search",
    title: "Input history: kept after quitting, ↑ recalls the previous session's input, Ctrl+R searches",
    async run() {
      const first = start([]);
      try {
        await ready(first);
        await send(first, "Do not call any tools. Just reply: first");
        await finishTurn(first, "approve");
        await send(first, "Do not call any tools. Just reply: second");
        await waitTurns(first, 2);
      } finally {
        await first.close();
      }
      const session = start([]);
      try {
        await ready(session);
        await step(session, "up", () => session.key("up"));
        session.key("ctrl-c");
        await session.waitQuiet(400, 5000);
        await step(session, "search", () => session.key("ctrl-r"));
        await step(session, "query", () => session.type("reply"));
        await step(session, "older", () => session.key("ctrl-r"));
        await step(session, "no-match", () => session.type("zzz"));
        await step(session, "fixed", () => press(session, "backspace", 3));
        await step(session, "accepted", () => session.key("escape"));
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const up = inputBox(f.get("up"));
      const footer = (mark: string) => inputBox(f.get(mark))?.footer?.text ?? "";
      const query = inputBox(f.get("query"));
      const match = find(f.get("query"), /^❯ Do not call any tools\. Just (reply): second/u);
      const cursorAt = (mark: string) => cursorIn(f.get(mark));
      const footerLine = (mark: string) => inputBox(f.get(mark))?.footer?.index;
      return [
        check(
          "In a new session ↑ recalls the last input of the previous session",
          boxText(up)[0] === "❯ Do not call any tools. Just reply: second" &&
            up?.top.text.includes("History 2/2") === true,
          `${up?.top.text.slice(0, 24)} ${JSON.stringify(boxText(up))}`,
        ),
        check(
          "After Ctrl+R the footer is search prompts:",
          footer("search").startsWith("  search prompts:"),
          footer("search"),
        ),
        check(
          "While searching, the cursor is after the query in the footer",
          cursorAt("query")?.row === footerLine("query") && cursorAt("query")?.col === 23,
          `${formatCursor(cursorAt("query") ?? { row: -1, col: -1, visible: false })}; footer line ${footerLine("query")}`,
        ),
        check(
          "The input box shows the newest match",
          boxText(query)[0] === "❯ Do not call any tools. Just reply: second",
          JSON.stringify(boxText(query)),
        ),
        expectStyle("The matched text is #ffc107", match, 0, { fg: color["input.searchMatch"] }),
        expectBox("Ctrl+R again moves to an older match", f.get("older"), [
          "❯ Do not call any tools. Just reply: first",
        ]),
        check(
          "Without a match the footer is no matching prompt:",
          footer("no-match").includes("no matching prompt: replyzzz"),
          footer("no-match"),
        ),
        expectBox("Without a match the previous match stays", f.get("no-match"), [
          "❯ Do not call any tools. Just reply: first",
        ]),
        expectBox("Esc ends the search and keeps the match", f.get("accepted"), [
          "❯ Do not call any tools. Just reply: first",
        ]),
        expectCursor("After the search the cursor is at the match", f.get("accepted"), 0, 30),
        check(
          "After the search the footer shows the mode row again",
          !footer("accepted").includes("search prompts"),
          footer("accepted"),
        ),
      ];
    },
  },
  {
    name: "resume",
    title: "Resuming a session: --resume opens the session list and loads the chosen one; /resume within a session",
    async run() {
      const first = start([]);
      try {
        await ready(first);
        await send(first, 'Remember this word: narwhal. Reply only with "OK" and do not call any tools.');
        await finishTurn(first, "approve");
      } finally {
        await first.close();
      }
      const session = start(["--resume"]);
      try {
        if (!(await waitFor(session, /Resume session/u, 120_000))) throw new Error("the session list did not appear");
        await session.waitQuiet(800, 10_000);
        session.mark("picker");
        await step(session, "picker-down", () => session.key("down"));
        await step(session, "picker-up", () => session.key("up"));
        session.key("enter");
        await sleep(300);
        session.mark("loading");
        if (!(await waitFor(session, /Remember this word: narwhal/u, 120_000)))
          throw new Error("the session did not load");
        await session.waitQuiet(1500, 20_000);
        session.mark("resumed");
        await session.type("/resume");
        await sleep(200);
        session.key("enter");
        await waitFor(session, /Resume session/u, 60_000);
        await session.waitQuiet(800, 10_000);
        session.mark("command-picker");
        await step(session, "command-escape", () => session.key("escape"));
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const picker = f.get("picker");
      const title = find(picker, /^ {2}(Resume session) \(1 of (\d+)\)$/u);
      const total = Number(/\(1 of (\d+)\)/u.exec(title?.line.text ?? "")?.[1] ?? 0);
      const box = find(picker, /^ {2}(│ ⌕ Search…)/u);
      const chosen = find(picker, /^ {2}(❯ \S)/u);
      const hints = find(picker, /^ {2}(Type to search · Enter to resume · Esc to close)$/u);
      const resumed = f.get("resumed");
      const earlier = find(resumed, /^❯ Remember this word: narwhal/u);
      return [
        check("--resume opens the session list", title?.col === 2, show(title)),
        expectStyle("The title is bold accent.interactive", title, 0, { fg: color["accent.interactive"], bold: true }),
        check("A search box above the list", box !== undefined, show(box)),
        expectStyle("The first item is selected by default", chosen, 0, { fg: color["accent.interactive"] }),
        check(
          "↓ moves to the next item",
          total < 2 || find(f.get("picker-down"), /\(2 of \d+\)$/u) !== undefined,
          `total ${total}`,
        ),
        expectStyle("The bottom hint is italic text.secondary", hints, 0, {
          italic: true,
          fg: color["text.secondary"],
        }),
        check(
          "A slow load shows a working line",
          find(f.get("loading"), /^[·✢✳✶✻✽] \S+…/u) !== undefined ||
            find(f.get("loading"), /^❯ Remember this word/u) !== undefined,
          show(find(f.get("loading"), /^[·✢✳✶✻✽] \S+…/u) ?? find(f.get("loading"), /^❯ Remember this word/u)),
        ),
        check("Choosing loads the session and shows the earlier messages", earlier !== undefined, show(earlier)),
        check(
          "/resume within a session opens the same list",
          find(f.get("command-picker"), "Resume session") !== undefined,
          "list shown",
        ),
        check(
          "Esc closes the list and returns to the input box",
          find(screenOf(f.get("command-escape")), "Resume session") === undefined &&
            inputBox(f.get("command-escape")) !== undefined,
          JSON.stringify(boxText(inputBox(f.get("command-escape")))),
        ),
        noLeftovers(f.get("command-escape")),
      ];
    },
  },
  {
    name: "steering",
    title:
      "Sending a message while a turn runs: queued first; joins the current turn after a tool call ends when the agent supports it",
    async run() {
      const session = start([]);
      const tool = (line: string) => /sleep 8 && echo first/u.test(line) && !line.startsWith("❯");
      try {
        await ready(session);
        await send(session, "Run `sleep 8 && echo first`, then tell me its output in one sentence.");
        const deadline = performance.now() + 120_000;
        while (performance.now() < deadline) {
          const screen = await session.screen();
          if (PERMISSION.test(screen)) {
            await sleep(400);
            session.key("enter");
            await sleep(1500);
            continue;
          }
          if (screen.split("\n").some(tool) && /Running…/u.test(screen)) break;
          await sleep(300);
        }
        await sleep(1000);
        // A permission request that came up meanwhile is answered before typing, so it cannot take the keys.
        while (PERMISSION.test(await session.screen())) {
          session.key("enter");
          await sleep(1500);
        }
        await session.type("Also, end your reply with the word: banana.");
        session.key("enter");
        await sleep(1200);
        session.mark("queued");
        if (T.steering) await finishTurn(session, "approve");
        else {
          // The queued message starts a second turn, which may ask for permission again.
          const until = performance.now() + 300_000;
          while (performance.now() < until) {
            if (PERMISSION.test(await session.screen())) {
              await sleep(400);
              session.key("enter");
              await sleep(1500);
            }
            if ((bufferText(session).match(/✻ \S+ for \d+(?:s|m)/gu) ?? []).length >= 2) break;
            await sleep(500);
          }
          await sleep(800);
          session.mark("done");
        }
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const queuedRow = find(f.get("queued"), /^❯ Also, end your reply with the word: banana\./u);
      const done = f.get("done") ?? [];
      const ends = findAll(done, /^✻ \S+ for \d+/u);
      const steered = find(done, /^❯ Also, end your reply with the word: banana\./u);
      const toolRow = done.find((line) => tool(line.text));
      const banana = done.find(
        (line) => /banana/iu.test(line.text) && (steered ? line.index > steered.line.index : true),
      );
      const common = [
        check("A message sent while a turn runs shows as queued first", queuedRow !== undefined, show(queuedRow)),
        expectStyle("The queued message is text.secondary", queuedRow, 2, { fg: color["text.secondary"] }),
        check(`${T.name} followed the added request`, banana !== undefined, banana?.text.slice(0, 80) ?? "not found"),
        noLeftovers(done),
      ];
      if (!T.steering) {
        return [
          ...common,
          check(
            "Without joining the turn, the message goes out as a new turn after the turn ends",
            ends.length === 2,
            `${ends.length} turn ends`,
          ),
        ];
      }
      return [
        ...common,
        check(
          "The message joins the current turn: shown after the command and before the reply, with one turn end",
          steered !== undefined &&
            toolRow !== undefined &&
            steered.line.index > toolRow.index &&
            ends.length === 1 &&
            (ends[0]?.line.index ?? 0) > steered.line.index,
          `tool ${toolRow?.index}, message ${steered?.line.index}, turn ends ${ends.map((e) => e.line.index).join(",")}`,
        ),
        expectStyle("Once joined, it shows as an ordinary user message", steered, 2, {
          fg: color["userMessage.text"],
          bg: color["userMessage.bg"],
        }),
      ];
    },
  },
  {
    name: "notify",
    title: "Desktop notifications (iTerm2): while a permission request waits, when nobody types after a turn",
    async run() {
      const session = start([], {}, { TERM_PROGRAM: "iTerm.app" });
      try {
        await ready(session);
        if (T.asksBeforeCommands) {
          await send(session, 'Run the command `touch notify.txt`, then reply only with "done".');
          if (!(await waitFor(session, PERMISSION, 120_000))) throw new Error("no permission request");
          session.mark("permission");
          await sleep(7500);
          session.mark("permission-7s");
        } else await send(session, 'Do not call any tools. Reply only with "OK".');
        await finishTurn(session, "approve");
        await sleep(63_000);
        session.mark("idle");
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const permission = timeline(session, `\x1b]9;${T.name} needs your permission\x07`);
      const idle = timeline(session, `\x1b]9;${T.name} is waiting for your input\x07`);
      const done = idle.marks.get("done") ?? 0;
      const checks = [
        check(
          "About 60 seconds after the turn ends, waiting for your input is sent",
          idle.at.length === 1 && (idle.at[0] ?? 0) - done >= 58 && (idle.at[0] ?? 0) - done <= 63,
          `sent at ${idle.at.map((t) => (t - done).toFixed(1)).join(",") || "never"}s after the turn ended`,
        ),
        check(
          "Notifications do not show on the screen",
          find(f.get("end"), /needs your permission|waiting for your input/u) === undefined,
          "no notification text on screen",
        ),
      ];
      if (T.asksBeforeCommands) {
        const asked = permission.marks.get("permission") ?? 0;
        checks.unshift(
          check(
            "After a permission request waits about 6 seconds, needs your permission is sent",
            permission.at.length === 1 &&
              (permission.at[0] ?? 0) - asked >= 4 &&
              (permission.at[0] ?? 0) - asked <= 7.5,
            `sent at ${permission.at.map((t) => (t - asked).toFixed(1)).join(",") || "never"}s after the request`,
          ),
        );
      }
      return checks;
    },
  },
  {
    name: "kitty-keys",
    title:
      "Terminals with the kitty keyboard protocol (Warp, iTerm2, Ghostty): Option+Enter and Shift+Enter start a new line, shortcuts work as usual",
    async run() {
      const session = start([], {}, {}, { kitty: true });
      let exitCode: number | undefined;
      try {
        await ready(session);
        await sleep(300);
        await session.type("第一行");
        await step(session, "alt-enter", () => session.key("alt-enter"));
        await session.type("第二行");
        await step(session, "shift-enter", () => session.send("\x1b[13;2u"));
        await session.type("第三行");
        await step(session, "ctrl-j", () => session.send("\x1b[106;5u"));
        await step(session, "typed", () => session.type("第四行"));
        await step(session, "ctrl-a", () => session.key("ctrl-a"));
        await step(session, "escape-1", () => session.key("escape"));
        await step(session, "escape-2", () => session.key("escape"));
        await step(session, "shift-tab", () => session.key("shift-tab"));
        await step(session, "search", () => session.key("ctrl-r"));
        await step(session, "search-escape", () => session.key("escape"));
        await step(session, "ctrl-c-1", () => session.key("ctrl-c"));
        session.key("ctrl-c");
        const until = performance.now() + 10_000;
        while (!session.exited && performance.now() < until) await sleep(100);
        exitCode = session.exitCode;
      } finally {
        await session.close();
      }
      const f = await framesOf(session);
      const output = bufferText(session);
      const footer = (mark: string) => inputBox(f.get(mark))?.footer?.text ?? "";
      return [
        check(
          "At startup the kitty keyboard protocol is queried and turned on",
          output.includes("\x1b[?u") && output.includes("\x1b[>1u"),
          "CSI ? u, CSI > 1 u",
        ),
        check(
          "The terminal's reply to the query is not echoed on the screen",
          find(f.get("alt-enter"), /\^\[/u) === undefined,
          show(find(f.get("alt-enter"), /\^\[/u)),
        ),
        expectBox("Option+Enter starts a new line without sending", f.get("alt-enter"), ["❯ 第一行", ""]),
        expectCursor("After the new line the cursor is at the start of the new row", f.get("alt-enter"), 1, 2),
        expectBox("Shift+Enter starts a new line", f.get("shift-enter"), ["❯ 第一行", "  第二行", ""]),
        expectBox("Ctrl+J starts a new line", f.get("typed"), ["❯ 第一行", "  第二行", "  第三行", "  第四行"]),
        expectCursor("Ctrl+A goes to the start of the current line", f.get("ctrl-a"), 3, 2),
        check(
          "The first Esc hints esc again to clear",
          footer("escape-1").includes("esc again to clear"),
          footer("escape-1"),
        ),
        expectBox("The second Esc clears the input", f.get("escape-2"), [`❯ ${MESSAGE}`]),
        check(
          "Shift+Tab switches the mode",
          footer("shift-tab").includes(T.modeCycle[0]?.text ?? "?"),
          footer("shift-tab").trim().slice(0, 60),
        ),
        check("Ctrl+R starts a history search", footer("search").startsWith("  search prompts:"), footer("search")),
        check("Esc ends the search", !footer("search-escape").includes("search prompts"), footer("search-escape")),
        check(
          "Ctrl+C hints to press it again to quit",
          footer("ctrl-c-1").includes("Press Ctrl-C again to exit"),
          footer("ctrl-c-1").trim(),
        ),
        check(
          "Ctrl+C again quits and turns the kitty keyboard protocol off",
          exitCode === 0 && output.lastIndexOf("\x1b[<u") > output.lastIndexOf("\x1b[>1u"),
          `exit ${exitCode}`,
        ),
      ];
    },
  },
  {
    name: "terminal-title",
    title:
      "Terminal (tab) title: the agent's name, spinning during a turn, the session title, /rename synced to the agent's own records, cleared on exit",
    async run() {
      const session = start([]);
      const name = `验收改名 ${Date.now() % 100000}`;
      let sessionId: string | undefined;
      try {
        await ready(session);
        session.mark("ready");
        await send(session, 'Do not call any tools. Reply only with "OK".');
        await finishTurn(session, "approve");
        // The agent may report the session's title a little after the turn.
        await sleep(3000);
        session.mark("titled");
        if (T.renames) {
          await sleep(400);
          await session.type(`/rename ${name}`);
          await sleep(300);
          session.key("enter");
          await waitFor(session, /Session renamed to:|Could not rename/u, 60_000);
          await session.waitQuiet(800, 10_000);
          session.mark("renamed");
        }
        session.key("ctrl-c");
        await sleep(400);
        session.key("ctrl-c");
        const until = performance.now() + 20_000;
        while (!session.exited && performance.now() < until) await sleep(200);
        sessionId = /--resume (\S+)/u.exec(await session.screen())?.[1];
      } finally {
        await session.close();
      }
      const frames = await framesOf(session);
      let resumedFrame: Awaited<ReturnType<typeof framesOf>> | undefined;
      if (T.renames && sessionId) {
        const again = start(["--resume", sessionId]);
        try {
          await ready(again);
          await sleep(1500);
          again.mark("resumed");
        } finally {
          await again.close();
        }
        resumedFrame = await framesOf(again);
      }
      const titles: string[] = [];
      for (const [, code, data] of session.events) {
        if (code !== "o") continue;
        // biome-ignore lint/suspicious/noControlCharactersInRegex: matching the title escape sequence is the point
        for (const match of data.matchAll(/\x1b\]0;([^\x07\x1b]*)\x07/gu)) {
          if (titles.at(-1) !== match[1]) titles.push(match[1] ?? "");
        }
      }
      const { glyph } = tokens;
      const busy = titles.filter(
        (text) => text.startsWith(`${glyph.titleBusy} `) || text.startsWith(`${glyph.titleBusyAlt} `),
      );
      // Titles the agent gave the session, not the one /rename set.
      const topics = titles.filter(
        (text) =>
          text.startsWith(`${glyph.titleIdle} `) &&
          text !== `${glyph.titleIdle} ${T.name}` &&
          text !== `${glyph.titleIdle} ${name}`,
      );
      const listed = sessionId
        ? execFileSync("node", [TARGET_CLI, T.id, "--resume"], {
            cwd: WORKSPACE_DIR,
            env: { ...process.env, CCISH_HOME: E2E_HOME },
            encoding: "utf8",
            timeout: 90_000,
          })
            .split("\n")
            .find((line) => line.includes(sessionId as string))
        : undefined;
      return [
        check(
          `At startup the title is ${glyph.titleIdle} ${T.name}`,
          titles[0] === `${glyph.titleIdle} ${T.name}`,
          JSON.stringify(titles[0]),
        ),
        check(
          `During a turn the prefix alternates between ${glyph.titleBusy} and ${glyph.titleBusyAlt}`,
          busy.length > 0 && busy[0]?.startsWith(glyph.titleBusy) === true,
          JSON.stringify(busy.slice(0, 3)),
        ),
        check(
          T.reportsTitle
            ? "After the turn the title becomes the session title the agent gives"
            : "When the agent reports no title, the title stays the agent's name",
          T.reportsTitle ? topics.length > 0 : topics.length === 0,
          JSON.stringify(topics.slice(0, 2)),
        ),
        ...(T.renames
          ? [
              check(
                "/rename shows Session renamed to: …",
                find(frames.get("renamed"), new RegExp(`⎿ \u00a0Session renamed to: ${name}$`, "u")) !== undefined,
                show(find(frames.get("renamed"), /Session renamed to:|Could not rename/u)),
              ),
              check(
                `After /rename the title is ${glyph.titleIdle} ${name}`,
                titles.includes(`${glyph.titleIdle} ${name}`),
                JSON.stringify(titles.at(-2)),
              ),
              check(
                `${T.id}'s own session list has the new name`,
                listed?.includes(name) === true,
                listed?.trim() ?? "not listed",
              ),
              expectStyle(
                "The input box top rule ends with the name: rule + name + ─, in the rule's color",
                find(screenOf(frames.get("renamed")), new RegExp(`^─+ (${name}) ─$`, "u")),
                0,
                { fg: color["rule.input"] },
              ),
              check(
                "After resuming the session the name is still on the top rule",
                find(screenOf(resumedFrame?.get("resumed")), new RegExp(`^─+ ${name} ─$`, "u")) !== undefined,
                show(find(screenOf(resumedFrame?.get("resumed")), /^─+ .+ ─$/u)),
              ),
            ]
          : []),
        check("The title is cleared on exit", titles.at(-1) === "", JSON.stringify(titles.at(-1))),
      ];
    },
  },
  {
    name: "local-commands",
    title: "Commands ccish handles itself: /copy, /tasks, /diff, /add-dir; on exit, a hint on how to resume",
    async run() {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: WORKSPACE_DIR });
      git("add", "-A");
      git("-c", "user.name=e2e", "-c", "user.email=e2e@example.com", "commit", "-qm", "init");
      writeFileSync(
        join(WORKSPACE_DIR, "src/app.ts"),
        `${WORKSPACE_FILES["src/app.ts"] ?? ""}export const VERSION = 2;\n`,
      );
      const extra = join(E2E_HOME, "extra-dir");
      mkdirSync(extra, { recursive: true });
      const saved = clipboard.text();
      const session = start([]);
      const command = async (text: string) => {
        await sleep(400);
        await session.type(text);
        await sleep(300);
        session.key("enter");
        await session.waitQuiet(900, 20_000);
      };
      let exitCode: number | undefined;
      try {
        await ready(session);
        await send(
          session,
          'Do not call any tools. Reply in two lines: "Hello" on the first line and "Goodbye" on the second.',
        );
        await finishTurn(session, "approve");
        await command("/copy");
        session.mark("copy");
        await command("/tasks");
        session.mark("tasks");
        session.key("escape");
        await session.waitQuiet(600, 10_000);
        session.mark("tasks-closed");
        await command("/diff");
        session.mark("diff");
        session.key("enter");
        await session.waitQuiet(900, 10_000);
        session.mark("diff-file");
        session.key("escape");
        await sleep(500);
        session.key("escape");
        await session.waitQuiet(600, 10_000);
        session.mark("diff-closed");
        await command(`/add-dir ${extra}`);
        session.mark("add-dir-confirm");
        session.key("enter");
        await waitFor(session, /as a working directory for this session/u, 30_000);
        await session.waitQuiet(600, 10_000);
        session.mark("add-dir-done");
        await command("/add-dir");
        session.mark("add-dir-input");
        await session.type("no-such-dir");
        session.key("enter");
        await session.waitQuiet(600, 10_000);
        session.mark("add-dir-missing");
        session.key("ctrl-c");
        await sleep(400);
        session.key("ctrl-c");
        const until = performance.now() + 20_000;
        while (!session.exited && performance.now() < until) await sleep(200);
        exitCode = session.exitCode;
      } finally {
        await session.close();
        clipboard.setText(saved);
      }
      const f = await framesOf(session);
      const copied = find(f.get("copy"), /⎿ \u00a0(Copied to clipboard \(\d+ characters, 2 lines\))$/u);
      const tasksTitle = find(screenOf(f.get("tasks")), /^ {2}(Background)$/u);
      const diffTop = find(screenOf(f.get("diff")), /^╭─+✕─╮$/u);
      const diffRow = find(screenOf(f.get("diff")), /^│ (❯ src\/app\.ts) +\+1 │$/u);
      const added = find(f.get("add-dir-done"), /⎿ \u00a0Added (\/\S+) as a working directory for this session/u);
      const box = find(screenOf(f.get("add-dir-input")), /^ {2}│ (\.\.\/other-project)/u);
      const end = f.get("end");
      const hint = find(end, /^(Resume this session with:)$/u);
      const command_ = find(end, new RegExp(`^ccish ${T.id} --resume \\S+$`, "u"));
      return [
        check("/copy copies the last reply and states its characters and lines", copied !== undefined, show(copied)),
        expectStyle("Local command results use the default color", copied, 0, {}),
        check(
          "/copy also writes a file",
          find(f.get("copy"), /Also written to \/tmp\/ccish-\d+\/response\.md$/u) !== undefined,
          "Also written to /tmp/ccish-…",
        ),
        expectStyle("/tasks panel title Background is bold accent.interactive", tasksTitle, 0, {
          fg: color["accent.interactive"],
          bold: true,
        }),
        check(
          "Without background tasks it says No tasks currently running",
          find(f.get("tasks"), "No tasks currently running") !== undefined,
          "shown",
        ),
        check(
          "Esc closes /tasks and leaves no /tasks in the transcript",
          find(screenOf(f.get("tasks-closed")), /^ {2}Background$/u) === undefined &&
            find(f.get("tasks-closed"), /^❯ \/tasks/u) === undefined,
          "closed",
        ),
        check("/diff shows a full-width rounded box with ✕ at the top right", diffTop !== undefined, show(diffTop)),
        check("/diff lists the changed files and line counts", diffRow !== undefined, show(diffRow)),
        expectStyle("The selected file is inverse", diffRow, 0, { inverse: true }),
        check(
          "Enter opens the file's diff",
          find(f.get("diff-file"), /export const VERSION = 2;/u) !== undefined &&
            find(f.get("diff-file"), /↑\/↓ to scroll · Esc to back/u) !== undefined,
          "file diff shown",
        ),
        check(
          "Esc goes back, Esc again closes /diff",
          find(screenOf(f.get("diff-closed")), /^╭─+✕─╮$/u) === undefined,
          "closed",
        ),
        check(
          "/add-dir <path> asks for confirmation first",
          find(f.get("add-dir-confirm"), /^ {2}Add directory to workspace$/u) !== undefined &&
            find(f.get("add-dir-confirm"), /❯ 1\. Yes, for this session/u) !== undefined,
          "confirm shown",
        ),
        expectStyle("After confirming, the directory joins the workspace, the path in bold", added, 0, { bold: true }),
        check("/add-dir without a path shows an input box", box !== undefined, show(box)),
        check(
          "A path that does not exist is reported",
          find(f.get("add-dir-missing"), /Path no-such-dir was not found\./u) !== undefined,
          "Path … was not found.",
        ),
        check("The exit code is 0", exitCode === 0, `exit ${exitCode}`),
        expectStyle("On exit a dim hint tells how to resume the session", hint, 0, { dim: true }),
        check(`The resume command is ccish ${T.id} --resume <session>`, command_ !== undefined, show(command_)),
      ];
    },
  },
  {
    name: "print",
    title: "--print mode",
    async run() {
      const session = new CaptureSession({
        command: "node",
        args: [TARGET_CLI, T.id, "-p", "Reply with just two letters: OK"],
        cwd: WORKSPACE_DIR,
        cols: COLS,
        rows: ROWS,
        env: captureEnv(),
      });
      const deadline = performance.now() + 120_000;
      while (!session.exited && performance.now() < deadline) await sleep(300);
      await session.close();
      const output = (await framesOf(session)).get("end") ?? [];
      const ok = find(output, /\bOK\b/u);
      return [
        check("Print mode outputs the agent's reply", ok !== undefined, show(ok)),
        check(
          "Print mode does not start the interactive interface",
          find(output, MESSAGE) === undefined,
          "no input box",
        ),
      ];
    },
  },
];

// ---------------------------------------------------------------- report

function gitHead(): string {
  try {
    const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim() !== "";
    return dirty ? `${head} (with uncommitted changes)` : head;
  } catch {
    return "unknown";
  }
}

function agentVersion(): string {
  try {
    return execFileSync(T.id, ["--version"], { encoding: "utf8" }).trim().split("\n")[0] ?? "unknown";
  } catch {
    return "unknown";
  }
}

const reportPath = values.report ?? T.report ?? `docs/acceptance/${T.id}.md`;
const wanted = positionals.length > 0 ? scenarios.filter((s) => positionals.includes(s.name)) : scenarios;
const skipped = wanted.filter((s) => T.skip[s.name] !== undefined);
const selected = wanted.filter((s) => T.skip[s.name] === undefined);
const results: ScenarioResult[] = [];
for (const scenario of selected) {
  // A scenario starts from the agent home's own settings, whatever an earlier one saved in it.
  cleanHome?.reset();
  resetWorkspace(scenario.files);
  rmSync(E2E_HOME, { recursive: true, force: true });
  currentScenario = scenario.name;
  const started = Date.now();
  try {
    const checks = await scenario.run();
    results.push({ name: scenario.name, title: scenario.title, checks, seconds: (Date.now() - started) / 1000 });
  } catch (error) {
    results.push({
      name: scenario.name,
      title: scenario.title,
      checks: [],
      error: error instanceof Error ? error.message : String(error),
      seconds: (Date.now() - started) / 1000,
    });
  }
  const last = results.at(-1) as ScenarioResult;
  const failed = last.checks.filter((c) => !c.pass).length + (last.error ? 1 : 0);
  console.log(
    `${failed === 0 ? "PASS" : "FAIL"} ${scenario.name.padEnd(12)} ${last.checks.length - failed}/${last.checks.length} checks  ${last.seconds.toFixed(0)}s${last.error ? `  (${last.error})` : ""}`,
  );
  for (const c of last.checks.filter((x) => !x.pass)) console.log(`     ✗ ${c.name}: ${c.evidence}`);
}

const total = results.reduce((n, r) => n + r.checks.length, 0);
const passed = results.reduce((n, r) => n + r.checks.filter((c) => c.pass).length, 0);
const errors = results.filter((r) => r.error).length;
const cell = (text: string) => text.replace(/\|/gu, "\\|").replace(/\n/gu, " ");
const report = [
  `# ${T.id} end-to-end acceptance report`,
  "",
  `- Date: ${new Date().toISOString().slice(0, 10)}`,
  `- ccish: ${gitHead()} (built dist/cli.js)`,
  `- ${T.id}: ${agentVersion()}`,
  `- Terminal: ${COLS}×${ROWS}, xterm-256color, truecolor`,
  `- Result: ${passed}/${total} checks passed${errors ? `, ${errors} scenarios failed to run` : ""}`,
  "",
  `Method: \`pnpm accept:${T.id}${cleanHome ? " --clean-home" : ""}\` runs \`ccish ${T.id}\` in a pseudo-terminal${cleanHome ? ", with a temporary agent home that keeps only the user's model settings," : ""} types each scenario's input and answers permission requests, rebuilds the character grid at every mark with \`@xterm/headless\`, and asserts glyphs, column positions, colors and attributes item by item against \`docs/style-spec.md\` and \`src/ui/style-tokens.json\`, along with real effects such as file changes.`,
  "",
  "## Summary",
  "",
  "| Scenario | Covers | Passed | Time |",
  "|---|---|---|---|",
  ...results.map(
    (r) =>
      `| ${r.name} | ${r.title} | ${r.error ? "failed to run" : `${r.checks.filter((c) => c.pass).length}/${r.checks.length}`} | ${r.seconds.toFixed(0)}s |`,
  ),
  "",
  "## Known differences from Claude Code",
  "",
  "- The welcome area has Claude Code's layout, with the agent's own logo on the left (an agent without a logo shows only text); it does not show the account.",
  "- The working line's token count is estimated from the characters streamed; the verbs come from ccish's own list.",
  "- Ctrl+O appends the most recently folded output in full to the history; there is no Claude Code full-screen transcript view.",
  ...T.differences,
  "- As in Claude Code, the thinking text is not shown; the working line shows thinking.",
  "- Shell mode sends the command and its output to the agent as one message with `<bash-input>`, `<bash-stdout>` and `<bash-stderr>` tags, in a format ccish defines; what the agent replies to it differs from Claude Code's model.",
  "- A single-line paste folds from 1000 characters: measured, 800 characters do not fold and 1200 do; the exact threshold was not measured.",
  "- The input box placeholder is always `Message <agent>`; no next-message suggestion is generated as in Claude Code.",
  "- Several queued messages are sent one by one (one turn each); Claude Code merges them into the next turn.",
  "- Background commands have no Claude Code ↓ management panel.",
  "",
  ...(skipped.length > 0
    ? ["## Scenarios that do not apply", "", ...skipped.map((s) => `- ${s.name} (${s.title}): ${T.skip[s.name]}`), ""]
    : []),
  ...results.flatMap((r) => [
    `## ${r.name}: ${r.title}`,
    "",
    ...(r.error ? [`Failed to run: ${cell(r.error)}`, ""] : []),
    "| Check | Result | Evidence |",
    "|---|---|---|",
    ...r.checks.map((c) => `| ${cell(c.name)} | ${c.pass ? "✅" : "❌"} | \`${cell(c.evidence).slice(0, 220)}\` |`),
    "",
  ]),
].join("\n");
mkdirSync(join(reportPath, ".."), { recursive: true });
// Evidence quotes the screen, which can show this machine's home directory; the report is committed.
writeFileSync(reportPath, `${report.split(homedir()).join("~")}\n`);
console.log(`\n${passed}/${total} checks passed${errors ? `, ${errors} scenario errors` : ""} → ${reportPath}`);
process.exitCode = passed === total && errors === 0 ? 0 : 1;
