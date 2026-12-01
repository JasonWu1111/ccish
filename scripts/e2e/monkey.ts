/**
 * Random end-to-end simulation: drives `ccish agy` in a pseudo-terminal with seeded random input
 * (typing, editing keys, pastes, prompts, slash and shell commands, permission answers, resizes) and
 * checks the screen after every step. By default the agent is `fake-agent.ts`, installed as `agy` on
 * PATH, so a long run costs nothing; `--agent real` uses the installed agy with fewer, slower steps.
 *
 *   npx tsx scripts/e2e/monkey.ts [--seeds 1-8] [--steps 150] [--parallel 4] [--agent fake|real]
 *
 * A failing seed reruns the same way; its recording and frames are saved under captures/monkey/.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import stringWidth from "string-width";
import { createRng, type Rng, randomText } from "../../src/testing/random.ts";
import tokens from "../../src/ui/style-tokens.json" with { type: "json" };
import { CaptureSession, captureEnv, sleep, type TerminalState } from "../capture-claude/driver.ts";
import { formatCursor, formatRuns, type GridLine } from "../capture-claude/grid.ts";
import { solidPng } from "../solid-png.ts";
import { DEV_PROJECT, STACK_TRACE } from "./fixtures.ts";

const { values } = parseArgs({
  options: {
    seeds: { type: "string", default: "1-8" },
    steps: { type: "string", default: "150" },
    parallel: { type: "string", default: "4" },
    agent: { type: "string", default: "fake" },
    speed: { type: "string", default: "1" },
  },
});

const ROOT = new URL("../..", import.meta.url).pathname;
const CLI = join(ROOT, "dist/cli.js");
const color = tokens.color;
const real = values.agent === "real";

function seedList(spec: string): number[] {
  return spec.split(",").flatMap((part) => {
    const [from, to] = part.split("-").map(Number);
    if (to === undefined) return [from as number];
    return Array.from({ length: (to as number) - (from as number) + 1 }, (_, i) => (from as number) + i);
  });
}

// ---------------------------------------------------------------- screen reading

const FULL_RULE = /^─{3}(?: .+ )?─+$/u;
const SPINNER = /^[·✢✳✶✻✽] \S+… /u;

interface Screen {
  state: TerminalState;
  visible: GridLine[];
  inputBox?: { top: GridLine; rows: GridLine[]; bottom: GridLine; shell: boolean };
  permission: boolean;
  picker: boolean;
  /** A question card from the agent replaces the input box. */
  card: boolean;
  menu: boolean;
  /** File suggestions for an `@` word replace the footer. */
  mention: boolean;
  /** Ctrl+R history search is on. */
  searching: boolean;
  /** The list of saved sessions replaces the input box. */
  sessions: boolean;
  /** A panel or dialog of a command ccish runs itself (/tasks, /diff, /add-dir, opening the agent). */
  panel: boolean;
  busy: boolean;
  /** Input waits in the queue above the working line. */
  queued: boolean;
  exitArmed: boolean;
  exited: boolean;
}

function isRule(line: GridLine, cols: number): boolean {
  return FULL_RULE.test(line.text) && stringWidth(line.text) === cols;
}

function ruleColor(line: GridLine): string | undefined {
  return line.runs[0]?.style.fg;
}

function read(state: TerminalState): Screen {
  const visible = state.lines.filter(
    (line) => line.index >= state.viewportTop && line.index < state.viewportTop + state.rows,
  );
  const inputRules = visible.filter(
    (line) => isRule(line, state.cols) && [color["rule.input"], color["mode.shell"]].includes(ruleColor(line) ?? ""),
  );
  const top = inputRules.at(-2);
  const bottom = inputRules.at(-1);
  const inputBox =
    top && bottom
      ? {
          top,
          bottom,
          rows: visible.filter((line) => line.index > top.index && line.index < bottom.index),
          shell: ruleColor(top) === color["mode.shell"],
        }
      : undefined;
  const text = visible.map((line) => line.text).join("\n");
  const below = inputBox ? visible.filter((line) => line.index > inputBox.bottom.index) : [];
  return {
    state,
    visible,
    ...(inputBox ? { inputBox } : {}),
    permission: /Do you want to (?:make this edit|proceed)/u.test(text) && / Esc to cancel/u.test(text),
    picker: /Enter to confirm · Esc to cancel/u.test(text),
    card: /Enter to select · ↑\/↓ to navigate · Esc to cancel/u.test(text),
    menu: below.some((line) => /^ {2}(?:❯| ) \/\S/u.test(line.text)),
    // Project files start with +; entries of a directory named by a path, as `../` lists them, do not.
    mention: below.some((line) => /^ {2}(?:❯| ) (?:\+ |\.\.\/)/u.test(line.text)),
    searching: below.some((line) => /^ {2}(?:search prompts|no matching prompt): /u.test(line.text)),
    sessions: /Resume session/u.test(text) && /Esc to (?:close|clear)/u.test(text),
    panel:
      /^ {2}Background$|Esc to back|Enter to view · Esc to close|Enter to add · Esc to cancel|Add directory to workspace|own interface\?/mu.test(
        text,
      ),
    busy:
      below.some((line) => line.text.includes("esc to interrupt")) ||
      visible.some((line) => SPINNER.test(line.text) || line.text.includes("⎿  Running…")),
    queued: visible.some((line) => line.text.includes("Queued · ctrl+x ctrl+s to send now")),
    exitArmed: below.some((line) => line.text.includes("Press Ctrl-C again to exit")),
    exited: /has exited · press Ctrl-C twice to quit/u.test(text),
  };
}

/** Sent messages in the transcript: rows on the user-message background, not the input box. */
function userCopies(lines: readonly GridLine[], prompt: Prompt): number {
  return lines.filter(
    (line) => line.text.startsWith(`❯ ${prompt.token}`) && line.runs[0]?.style.bg === color["userMessage.bg"],
  ).length;
}

/** Problems that must never be on screen; each is a sentence describing what is wrong. */
function violations(screen: Screen, sent: readonly Prompt[]): string[] {
  const { state } = screen;
  const problems: string[] = [];
  const all = state.lines;
  // An uncaught error in ccish prints Node's report; pasted stack traces in user messages do not count.
  const crash = all.find(
    (line) =>
      /dist\/cli\.js:\d+|^Node\.js v\d+|UnhandledPromiseRejection/u.test(line.text) &&
      line.runs[0]?.style.bg !== color["userMessage.bg"],
  );
  if (crash) problems.push(`crash text on line ${crash.index}: ${crash.text.slice(0, 120)}`);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a raw escape character on screen is what is checked
  const garbage = all.find((line) => /\x1b|\[\d{1,3}(?:;\d{1,3}){1,}m/u.test(line.text));
  if (garbage)
    problems.push(`raw escape sequence on line ${garbage.index}: ${JSON.stringify(garbage.text.slice(0, 120))}`);
  if (state.wrapped.length > 0) {
    const first = all.find((line) => line.index === (state.wrapped[0] as number) - 1);
    problems.push(
      `line ${(state.wrapped[0] as number) - 1} ran past the right edge: ${JSON.stringify(first?.text.slice(0, 120))}`,
    );
  }
  const rules = all.filter((line) => isRule(line, state.cols));
  const stale = rules.filter((line) => line.index < state.viewportTop);
  if (stale.length > 0) problems.push(`stale full-width rule in the scrollback at line ${stale[0]?.index}`);
  if (rules.length > 3) problems.push(`${rules.length} full-width rules on screen`);
  const spinners = all.filter((line) => SPINNER.test(line.text));
  if (spinners.length > 1 || spinners.some((line) => line.index < state.viewportTop)) {
    problems.push(`stale working line at ${spinners.map((line) => line.index).join(",")}`);
  }
  for (const prompt of sent) {
    const copies = userCopies(all, prompt);
    if (copies > 1) problems.push(`prompt ${prompt.token} shown ${copies} times`);
  }
  if (!screen.exited && !screen.permission && !screen.picker && !screen.card && !screen.sessions && !screen.panel) {
    const box = screen.inputBox;
    if (!box) problems.push("no input box on screen");
    else {
      const lastText = [...screen.visible].reverse().find((line) => line.text.trim() !== "");
      const tail = screen.visible.filter((line) => line.index > box.bottom.index && line.text.trim() !== "").length;
      // The footer, or at most fifteen `@` suggestions.
      if (tail > 15) problems.push(`${tail} rows below the input box`);
      if (lastText && lastText.index < box.bottom.index) problems.push("content below the input box is missing");
      const cursor = state.cursor;
      // While searching history the cursor follows the query on the footer row.
      const onRow = screen.searching
        ? cursor.row === box.bottom.index + 1
        : box.rows.some((row) => row.index === cursor.row);
      if (!cursor.visible || !onRow || cursor.col < 2 || cursor.col >= state.cols) {
        problems.push(
          `cursor not in the input box: ${formatCursor(cursor)}, box rows ${box.rows.map((r) => r.index).join(",")}`,
        );
      }
    }
  }
  if (!screen.exited && screen.card && !screen.permission) {
    // The Type something row is a field: selected, it holds the cursor; any other selected row hides it.
    // That row is the one followed by Submit (multiple choice) or by the rule above Chat about this.
    const lines = screen.visible;
    const at = lines.findIndex((line) => /^❯ \d+\. /u.test(line.text));
    if (at >= 0) {
      let end = at + 1;
      while (
        end < lines.length &&
        /^ {5,}\S/u.test(lines[end]?.text ?? "") &&
        !/^ +Submit$/u.test(lines[end]?.text ?? "")
      )
        end++;
      const next = lines[end];
      const field = next !== undefined && (isRule(next, state.cols) || /^ +Submit$/u.test(next.text));
      const cursor = state.cursor;
      const top = (lines[at] as GridLine).index;
      if (field && (!cursor.visible || cursor.row < top || cursor.row >= next.index || cursor.col >= state.cols))
        problems.push(`cursor not in the card's Type something row: ${formatCursor(cursor)}, row ${top}`);
      if (!field && cursor.visible) problems.push(`cursor shows on a card option: ${formatCursor(cursor)}`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------- actions

interface Prompt {
  token: string;
  /** Sent while nothing ran, so it must show up exactly once. */
  idle: boolean;
}

const SHELL_COMMANDS = [
  "echo hello",
  "printf 'a\\tb\\tc\\n'",
  "seq 1 40",
  "false",
  "ls",
  "pwd",
  "cd src 2>/dev/null; pwd",
  "cd ..",
  "printf '\\033[31mred\\033[0m and \\033[1mbold\\033[0m\\n'",
  "echo 中文输出，带全角标点。",
  "sleep 2; echo late",
  "yes abcdefghij | head -60 | tr -d '\\n'",
  "cat package.json",
  "printf 'progress 10%%\\rprogress 100%%\\n'",
];

const SLASH_COMMANDS = [
  "/help",
  "/context",
  "/clear",
  "/model",
  "/effort",
  "/nope",
  "/model fake-deep",
  "/compact",
  "/resume",
  "/tasks",
  "/diff",
  "/add-dir",
  "/add-dir ..",
  "/usage",
  "/rename",
  "/",
];
/**
 * Starts of paths for `@` mentions: in the monkey's project, and from its parent directory (the system's
 * temporary directory, which holds the monkey's other directories); the last of each matches nothing.
 */
const MENTION_STARTS = ["", "src", "src/to", "READ", "pack", "tok", "zz-none", "../", "../ccish-monkey-", "../zz-none"];
const BEHAVIOURS = real
  ? [""]
  : [
      "",
      "",
      "[[markdown]] ",
      "[[long]] ",
      "[[table]] ",
      "[[tools]] ",
      "[[plan]] ",
      "[[slow]] ",
      "[[error]] ",
      "[[thinking]] ",
      "[[agents]] ",
      "[[background]] ",
      "[[question]] ",
    ];

type Key = Parameters<CaptureSession["key"]>[0];
const EDIT_KEYS: Key[] = [
  "left",
  "right",
  "up",
  "down",
  "alt-left",
  "alt-right",
  "home",
  "end",
  "ctrl-a",
  "ctrl-e",
  "backspace",
  "delete",
  "ctrl-w",
  "alt-backspace",
  "ctrl-k",
  "ctrl-u",
  "ctrl-y",
  "tab",
];

interface Run {
  session: CaptureSession;
  rng: Rng;
  log: string[];
  sent: Prompt[];
  promptNo: number;
  /** The project the session runs in. */
  cwd: string;
}

/** True when the input box holds no text: only the prompt, or the prompt and a dimmed placeholder. */
function inputEmpty(screen: Screen): boolean {
  const rows = screen.inputBox?.rows ?? [];
  const first = rows[0];
  if (rows.length !== 1 || !first) return false;
  if (/^[❯!]\s*$/u.test(first.text)) return true;
  return first.runs.some((run) => run.col === 2 && run.style.dim === true);
}

/** Empties the input box; while a turn runs Esc would interrupt it instead, so nothing is cleared then. */
async function clearInput(run: Run, screen: Screen): Promise<void> {
  if (screen.busy) return;
  // With `@` suggestions open, the first Esc only closes them, as in Claude Code.
  if (screen.mention) {
    run.session.key("escape");
    await sleep(120);
  }
  run.session.key("escape");
  await sleep(60);
  run.session.key("escape");
  await sleep(120);
}

async function act(run: Run, screen: Screen): Promise<void> {
  const { session, rng, log } = run;
  if (screen.permission) {
    const choice = rng.weighted({ approve: 5, deny: 2, escape: 1, arrows: 2 });
    log.push(`permission:${choice}`);
    if (choice === "approve") session.key("enter");
    else if (choice === "deny") session.send("2");
    else if (choice === "escape") session.key("escape");
    else session.key(rng.pick(["up", "down", "tab"] as Key[]));
    return;
  }
  if (screen.card) {
    const choice = rng.weighted({ move: 4, choose: 3, digit: 2, type: 2, edit: 1, tab: 1, cancel: 1 });
    log.push(`card:${choice}`);
    if (choice === "move") session.key(rng.pick(["up", "down"] as Key[]));
    else if (choice === "choose") session.key("enter");
    else if (choice === "digit") session.send(String(rng.int(1, 6)));
    // Typed text lands in the Type something row when it is selected, and is ignored elsewhere.
    else if (choice === "type") await session.type(randomText(rng, rng.int(1, 3)), 2);
    else if (choice === "edit") session.key(rng.pick(["backspace", "left", "right"] as Key[]));
    else if (choice === "tab") session.key("tab");
    else session.key("escape");
    return;
  }
  if (screen.panel) {
    const choice = rng.weighted({ move: 3, enter: 2, back: 1, type: 1, close: 3 });
    log.push(`panel:${choice}`);
    const text = screen.visible.map((line) => line.text).join("\n");
    if (choice === "move") session.key(rng.pick(["up", "down"] as Key[]));
    // Never confirm opening the agent's own interface: the fake agent has none.
    else if (choice === "enter" && !/own interface\?/u.test(text)) session.key("enter");
    else if (choice === "back") session.key("left");
    else if (choice === "type") await session.type(randomText(rng, 1), 2);
    else session.key("escape");
    return;
  }
  if (screen.picker) {
    const choice = rng.weighted({ move: 3, choose: 2, cancel: 1, digit: 1 });
    log.push(`picker:${choice}`);
    if (choice === "move") session.key(rng.pick(["up", "down"] as Key[]));
    else if (choice === "choose") session.key("enter");
    else if (choice === "cancel") session.key("escape");
    else session.send(String(rng.int(1, 3)));
    return;
  }
  if (screen.sessions) {
    const choice = rng.weighted({ move: 4, type: 2, backspace: 1, choose: 2, cancel: 2 });
    log.push(`sessions:${choice}`);
    if (choice === "move") session.key(rng.pick(["up", "down"] as Key[]));
    else if (choice === "type") await session.type(randomText(rng, rng.int(1, 3)), 2);
    else if (choice === "backspace") session.key("backspace");
    else if (choice === "cancel") session.key("escape");
    else {
      session.key("enter");
      // Another session takes over the screen; what was sent before is no longer shown.
      for (const prompt of run.sent) prompt.idle = false;
    }
    return;
  }
  if (screen.searching) {
    const choice = rng.weighted({ type: 4, older: 2, backspace: 2, accept: 2, cancel: 1 });
    log.push(`search:${choice}`);
    if (choice === "type") await session.type(rng.pick(["Q", "fix", "1", "a", "表"]), 2);
    else if (choice === "older") session.key("ctrl-r");
    else if (choice === "backspace") session.key("backspace");
    else if (choice === "accept") session.key(rng.pick(["escape", "tab"] as Key[]));
    else session.key("ctrl-c");
    return;
  }
  if (screen.mention && rng.chance(0.6)) {
    const choice = rng.pick(["up", "down", "down", "tab", "enter", "escape"] as Key[]);
    log.push(`mention:${choice}`);
    session.key(choice);
    return;
  }
  if (screen.menu && rng.chance(0.6)) {
    const choice = rng.pick(["up", "down", "down", "tab", "enter", "escape"] as Key[]);
    log.push(`menu:${choice}`);
    session.key(choice);
    return;
  }
  const action = rng.weighted({
    type: 12,
    edit: 20,
    newline: 3,
    paste: 5,
    prompt: real ? 6 : 10,
    escape: 3,
    shiftTab: 3,
    ctrlO: 2,
    slash: 4,
    shell: 5,
    resize: real ? 1 : 3,
    ctrlC: screen.exitArmed ? 0 : 1,
    wait: real ? 10 : 6,
    queue: screen.queued ? 4 : 0,
    mention: 3,
    search: 2,
    image: real ? 0 : 1,
  });
  switch (action) {
    case "type": {
      const text = randomText(rng, rng.int(1, rng.chance(0.1) ? 40 : 6));
      log.push(`type:${JSON.stringify(text.slice(0, 40))}`);
      await session.type(text, 2);
      return;
    }
    case "edit": {
      const keys = Array.from({ length: rng.int(1, 6) }, () => rng.pick(EDIT_KEYS));
      log.push(`keys:${keys.join(",")}`);
      for (const key of keys) session.key(key);
      return;
    }
    case "newline":
      log.push("newline");
      if (rng.chance(0.5)) session.key("alt-enter");
      else {
        await session.type("\\", 2);
        session.key("enter");
      }
      return;
    case "paste": {
      const text = rng.pick([
        "single line paste",
        "line a\nline b\nline c",
        STACK_TRACE,
        Array.from({ length: rng.int(4, 40) }, (_, i) => `row ${i} ${randomText(rng, 3)}`).join("\n"),
        "y".repeat(rng.int(900, 1500)),
        "制表\t符号\t粘贴",
      ]);
      log.push(`paste:${text.split("\n").length} lines, ${text.length} chars`);
      session.paste(text);
      return;
    }
    case "prompt": {
      // Text left in the box while a turn runs (for example a recalled history entry) would be sent ahead of
      // the new prompt's marker, so the prompt waits for another step.
      if (screen.busy && !inputEmpty(screen)) {
        log.push("prompt skipped (busy, input not empty)");
        await sleep(300);
        return;
      }
      await clearInput(run, screen);
      const token = `Q${++run.promptNo}:`;
      const text = `${token} ${rng.pick(BEHAVIOURS)}${randomText(rng, rng.int(1, 12))}`;
      const prompt: Prompt = { token, idle: !screen.busy };
      run.sent.push(prompt);
      await session.type(text, 2);
      if (rng.chance(0.2)) session.paste(`\n${STACK_TRACE}`);
      await sleep(50);
      session.key("enter");
      await sleep(150);
      // A prompt that went into the queue may be taken back for editing, so it is not required at the end.
      const after = read(await session.state());
      if (after.queued || after.busy !== screen.busy) prompt.idle = prompt.idle && !after.queued;
      // A question card that opened while this was typed takes the keys; the message never goes out.
      if (after.card) prompt.idle = false;
      log.push(`prompt:${JSON.stringify(text.slice(0, 60))}${prompt.idle ? "" : " (queued)"}`);
      return;
    }
    case "escape":
      log.push("escape");
      session.key("escape");
      return;
    case "shiftTab":
      log.push("shift-tab");
      session.key("shift-tab");
      return;
    case "ctrlO":
      log.push("ctrl-o");
      session.key("ctrl-o");
      return;
    case "slash": {
      if (screen.busy && !inputEmpty(screen)) {
        log.push("slash skipped (busy, input not empty)");
        return;
      }
      await clearInput(run, screen);
      const command = rng.pick(SLASH_COMMANDS);
      log.push(`slash:${command}`);
      await session.type(command, 2);
      await sleep(100);
      if (command !== "/") session.key("enter");
      return;
    }
    case "shell": {
      if (screen.busy && !inputEmpty(screen)) {
        log.push("shell skipped (busy, input not empty)");
        return;
      }
      await clearInput(run, screen);
      const command = rng.pick(SHELL_COMMANDS);
      log.push(`shell:${command}${screen.busy ? " (busy)" : ""}`);
      await session.type("!", 2);
      await sleep(80);
      await session.type(command, 2);
      session.key("enter");
      return;
    }
    case "resize": {
      const cols = rng.int(50, 140);
      const rows = rng.int(20, 50);
      log.push(`resize:${cols}x${rows}`);
      session.resize(cols, rows);
      return;
    }
    case "ctrlC":
      log.push("ctrl-c");
      session.key("ctrl-c");
      return;
    case "queue": {
      const sendNow = rng.chance(0.5);
      log.push(sendNow ? "ctrl-x ctrl-s" : "up (edit queued)");
      if (sendNow) {
        session.key("ctrl-x");
        session.key("ctrl-s");
      } else {
        await clearInput(run, screen);
        session.key("up");
      }
      return;
    }
    case "mention": {
      const text = `${rng.chance(0.5) ? " " : ""}@${rng.pick(MENTION_STARTS)}`;
      log.push(`mention:${JSON.stringify(text)}`);
      await session.type(text, 2);
      return;
    }
    case "search":
      log.push("ctrl-r");
      session.key("ctrl-r");
      return;
    case "image":
      log.push("paste image path");
      session.paste(join(run.cwd, "shot.png"));
      return;
    case "wait": {
      const ms = rng.int(300, real ? 6000 : 2500);
      log.push(`wait:${ms}`);
      await sleep(ms);
      return;
    }
  }
}

// ---------------------------------------------------------------- one seed

interface Outcome {
  seed: number;
  steps: number;
  problems: string[];
  log: string[];
  seconds: number;
  /** How often each kind of element showed up in the final transcript. */
  coverage: Record<string, number>;
}

const COVERAGE: Record<string, RegExp> = {
  answers: /^⏺ Answered .+'s questions:$/u,
  tables: /^ {2}┌─/u,
  diffs: /^ {5,}\d+ [+-]/u,
  commands: /^⏺ Bash\(/u,
  permissions: /^⏺ \S+\(.*\)$/u,
  agents: /^⏺ \d+ background agents? launched/u,
  background: /Running in the background/u,
  backgroundDone: /^⏺ Background command /u,
  shell: /^! /u,
  interrupted: /Interrupted · What should/u,
  errors: /simulated agent failure/u,
};

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "ccish-monkey-"));
  for (const [relative, content] of Object.entries(DEV_PROJECT)) {
    mkdirSync(join(dir, relative, ".."), { recursive: true });
    writeFileSync(join(dir, relative), content);
  }
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  return dir;
}

function fakeAgentBin(seed: number): string {
  const dir = mkdtempSync(join(tmpdir(), "ccish-monkey-bin-"));
  const script = [
    "#!/bin/sh",
    `export FAKE_AGENT_SEED=${seed}`,
    `export FAKE_AGENT_SPEED=${values.speed}`,
    `exec "${join(ROOT, "node_modules/.bin/tsx")}" "${join(ROOT, "scripts/e2e/fake-agent.ts")}" "$@"`,
    "",
  ].join("\n");
  writeFileSync(join(dir, "agy"), script);
  chmodSync(join(dir, "agy"), 0o755);
  return dir;
}

async function settle(session: CaptureSession, busy: boolean): Promise<void> {
  if (busy) await sleep(250);
  else await session.waitQuiet(250, 4000).catch(() => undefined);
}

/** Rechecks a few times so a frame caught halfway through being written is not reported. */
async function stableViolations(
  session: CaptureSession,
  sent: readonly Prompt[],
): Promise<{ problems: string[]; screen: Screen }> {
  let screen = read(await session.state());
  let problems = violations(screen, sent);
  for (let attempt = 0; attempt < 8 && problems.length > 0; attempt++) {
    await sleep(250);
    screen = read(await session.state());
    problems = violations(screen, sent);
  }
  return { problems, screen };
}

function saveFailure(seed: number, session: CaptureSession, screen: Screen, outcome: Outcome): void {
  const dir = join(ROOT, "captures", "monkey", `${values.agent}-${seed}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.cast"), session.toCast({ seed, agent: values.agent }));
  const frame = screen.state.lines
    .map((line) => `${String(line.index).padStart(4)}│${formatRuns(line.runs)}`)
    .join("\n");
  writeFileSync(join(dir, "frame.txt"), `${frame}\n${formatCursor(screen.state.cursor)}\n`);
  writeFileSync(join(dir, "report.txt"), [...outcome.problems, "", ...outcome.log].join("\n"));
}

async function runSeed(seed: number, steps: number): Promise<Outcome> {
  const started = Date.now();
  const rng = createRng(seed);
  const cwd = workspace();
  const env = captureEnv();
  if (!real) env.PATH = `${fakeAgentBin(seed)}:${env.PATH ?? ""}`;
  // History and logs of the run stay out of the user's own.
  env.CCISH_HOME = mkdtempSync(join(tmpdir(), "ccish-monkey-home-"));
  const session = new CaptureSession({
    command: process.execPath,
    args: [CLI, "agy"],
    cwd,
    cols: rng.int(60, 130),
    rows: rng.int(24, 45),
    env,
    // Half the seeds run in a terminal with the kitty keyboard protocol, as Warp, iTerm2 and Ghostty are.
    kitty: seed % 2 === 0,
  });
  writeFileSync(join(cwd, "shot.png"), solidPng(8, 8, [200, 40, 40]));
  const run: Run = { session, rng, log: [], sent: [], promptNo: 0, cwd };
  const outcome: Outcome = { seed, steps: 0, problems: [], log: run.log, seconds: 0, coverage: {} };
  let screen: Screen | undefined;
  try {
    await session.waitForText(/Message \S+/u, 60_000);
    for (let step = 0; step < steps; step++) {
      screen = read(await session.state());
      await act(run, screen);
      await settle(session, screen.busy);
      outcome.steps = step + 1;
      if (session.exited) {
        // A double Ctrl+C is a legitimate way out; anything else is a crash.
        if (!run.log.slice(-2).every((entry) => entry === "ctrl-c"))
          outcome.problems.push(`exited with code ${session.exitCode}`);
        break;
      }
      const checked = await stableViolations(session, run.sent);
      screen = checked.screen;
      if (checked.problems.length > 0) {
        outcome.problems.push(...checked.problems.map((problem) => `step ${step + 1}: ${problem}`));
        break;
      }
    }
    if (outcome.problems.length === 0 && !session.exited) {
      // Let everything finish, then every prompt sent while idle must be on screen exactly once.
      for (let i = 0; i < 4; i++) {
        const now = read(await session.state());
        if (now.permission) session.key("enter");
        else if (now.picker) session.key("escape");
        await sleep(300);
      }
      const deadline = performance.now() + (real ? 240_000 : 60_000);
      while (performance.now() < deadline) {
        screen = read(await session.state());
        if (screen.permission) session.key("enter");
        else if (!screen.busy && screen.inputBox) break;
        await sleep(500);
      }
      screen = read(await session.state());
      for (const [name, pattern] of Object.entries(COVERAGE)) {
        outcome.coverage[name] = screen.state.lines.filter((line) => pattern.test(line.text)).length;
      }
      for (const prompt of run.sent.filter((p) => p.idle)) {
        const copies = userCopies(screen.state.lines, prompt);
        if (copies !== 1) outcome.problems.push(`end: prompt ${prompt.token} shown ${copies} times`);
      }
      // Ctrl+C first closes whatever is open (a question card, a search), then needs pressing twice to quit.
      for (let press = 0; press < 4 && !session.exited; press++) {
        session.key("ctrl-c");
        await sleep(300);
      }
      const exitBy = performance.now() + 10_000;
      while (!session.exited && performance.now() < exitBy) await sleep(100);
      if (session.exitCode !== 0) outcome.problems.push(`end: exit code ${session.exitCode ?? "none (still running)"}`);
    }
  } catch (error) {
    outcome.problems.push(`driver: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (outcome.problems.length > 0 && screen) saveFailure(seed, session, screen, outcome);
    await session.close();
  }
  outcome.seconds = (Date.now() - started) / 1000;
  return outcome;
}

// ---------------------------------------------------------------- main

const seeds = seedList(values.seeds);
const steps = Number(values.steps);
const parallel = Math.max(1, Number(values.parallel));
const outcomes: Outcome[] = [];
const queue = [...seeds];
await Promise.all(
  Array.from({ length: Math.min(parallel, queue.length) }, async () => {
    for (let seed = queue.shift(); seed !== undefined; seed = queue.shift()) {
      const outcome = await runSeed(seed, steps);
      outcomes.push(outcome);
      const status = outcome.problems.length === 0 ? "PASS" : "FAIL";
      const seen = Object.entries(outcome.coverage)
        .filter(([, count]) => count > 0)
        .map(([name, count]) => `${name} ${count}`)
        .join(", ");
      console.log(
        `${status} seed ${seed}: ${outcome.steps} steps, ${outcome.seconds.toFixed(0)}s${seen ? ` · ${seen}` : ""}`,
      );
      for (const problem of outcome.problems) console.log(`     ✗ ${problem}`);
      if (outcome.problems.length > 0) console.log(`       last actions: ${outcome.log.slice(-12).join(" | ")}`);
    }
  }),
);
const failed = outcomes.filter((outcome) => outcome.problems.length > 0);
const totals = new Map<string, number>();
for (const outcome of outcomes) {
  for (const [name, count] of Object.entries(outcome.coverage)) totals.set(name, (totals.get(name) ?? 0) + count);
}
console.log(`\ncoverage: ${[...totals].map(([name, count]) => `${name} ${count}`).join(", ")}`);
console.log(
  `\n${outcomes.length - failed.length}/${outcomes.length} seeds passed (${values.agent} agent, ${steps} steps each)`,
);
process.exitCode = failed.length === 0 ? 0 : 1;
