import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CaptureSession, captureEnv, sleep } from "../capture-claude/driver.ts";

/**
 * Records the README demos: each scenario runs in bash in a pseudo-terminal, with agy and ccish
 * behind masked.mjs (see env.sh), and is rendered to a GIF with agg. Needs `pnpm build`, agy signed
 * in, and agg on PATH. Uses agent quota.
 *
 *   npx tsx scripts/demo/record.ts [scenario ...]
 */

const COLS = 118;
const ROWS = 34;
const PROMPT = "The tests fail. Find the bug in src/todo.js, fix it, and run the tests again.";
// Background, foreground, then the 16 palette colors, as agg's custom theme takes them.
const THEME = [
  "1f1f1f",
  "e5e5e5",
  "1f1f1f",
  "ff6b80",
  "4eba65",
  "ffc107",
  "b1b9f9",
  "fd5db1",
  "2ac3de",
  "e5e5e5",
  "888888",
  "ff8a9a",
  "6cd282",
  "ffd54f",
  "c9cffb",
  "ff7ec7",
  "5fd7ef",
  "ffffff",
].join(",");

interface Scenario {
  /** The mode ccish starts in (env.sh). */
  mode: "auto" | "manual";
  /** Plays faster than recorded. */
  speed: number;
  run(session: CaptureSession): Promise<void>;
}

async function waitUntil(session: CaptureSession, done: (screen: string) => boolean, timeoutMs: number): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (done(await session.screen())) return;
    await sleep(250);
  }
  throw new Error(`timed out; screen:\n${await session.screen()}`);
}

const typeLine = async (session: CaptureSession, text: string) => {
  await session.type(text, 32);
  await sleep(500);
  session.key("enter");
};

const SCENARIOS: Record<string, Scenario> = {
  "before-agy": {
    mode: "auto",
    speed: 1.6,
    async run(session) {
      await typeLine(session, "agy");
      await waitUntil(session, (screen) => /for shortcuts/u.test(screen), 60_000);
      await sleep(1500);
      await typeLine(session, PROMPT);
      await sleep(6000);
      await waitUntil(
        session,
        (screen) =>
          /for shortcuts/u.test(screen) && !/esc to (interrupt|cancel)/iu.test(screen) && session.quietFor() > 2000,
        300_000,
      );
      await sleep(3500);
    },
  },
  "after-ccish": {
    mode: "auto",
    speed: 1.6,
    async run(session) {
      await typeLine(session, "ccish agy");
      await waitUntil(session, (screen) => /auto mode on/u.test(screen), 60_000);
      await sleep(1500);
      await typeLine(session, PROMPT);
      await sleep(5000);
      await waitUntil(session, (screen) => /· done \d/u.test(screen), 300_000);
      await sleep(3500);
    },
  },
  permissions: {
    mode: "manual",
    speed: 1.4,
    async run(session) {
      await typeLine(session, "ccish agy");
      await waitUntil(session, (screen) => /mode on/u.test(screen), 60_000);
      await sleep(1500);
      await typeLine(session, PROMPT);
      await sleep(4000);
      // Answer each permission panel as it comes, until the turn ends.
      const deadline = performance.now() + 300_000;
      while (performance.now() < deadline) {
        const screen = await session.screen();
        if (/· done \d/u.test(screen)) break;
        if (/Do you want to/u.test(screen) && session.quietFor() > 800) {
          await sleep(2200);
          session.key("enter");
          await sleep(1500);
          continue;
        }
        await sleep(250);
      }
      await sleep(3500);
    },
  },
  commands: {
    mode: "manual",
    speed: 1,
    async run(session) {
      await typeLine(session, "ccish agy");
      await waitUntil(session, (screen) => /mode on/u.test(screen), 60_000);
      await sleep(1500);
      // The command menu, then the model picker.
      await session.type("/", 0);
      await sleep(1600);
      await session.type("mod", 120);
      await sleep(1200);
      session.key("enter");
      await sleep(2800);
      session.key("escape");
      await sleep(1200);
      // Mentioning project files.
      await session.type("Explain @src/", 60);
      await sleep(1800);
      session.key("tab");
      await sleep(1500);
      session.key("escape");
      await sleep(300);
      session.key("escape");
      await sleep(1200);
      // Shell mode: the command runs in the user's shell, and its output goes to the agent.
      await session.type("!", 0);
      await sleep(1000);
      await session.type("git log --oneline", 60);
      await sleep(600);
      session.key("enter");
      await waitUntil(session, (screen) => /Initial version/u.test(screen), 20_000);
      await sleep(3500);
    },
  },
};

async function record(name: string, scenario: Scenario): Promise<void> {
  const root = process.cwd();
  const session = new CaptureSession({
    command: "bash",
    args: ["--noprofile", "--norc", "-i"],
    cwd: root,
    cols: COLS,
    rows: ROWS,
    env: { ...captureEnv(), BASH_SILENCE_DEPRECATION_WARNING: "1", PS1: "$ " },
  });
  try {
    await sleep(500);
    await session.type(`source scripts/demo/env.sh ${scenario.mode} && clear`, 0);
    session.key("enter");
    await session.waitQuiet(800, 20_000);
    session.mark("start");
    await scenario.run(session);
    session.mark("end");
  } finally {
    await session.close();
  }
  // The recording starts at the mark, on a clear screen with the prompt.
  const markAt = (label: string) => session.events.find(([, code, data]) => code === "m" && data === label)?.[0];
  const start = markAt("start") ?? 0;
  const end = markAt("end") ?? Number.POSITIVE_INFINITY;
  // agg draws a no-break space as a stray glyph; a plain space looks the same in a terminal.
  const events = session.events
    .filter(([time, code]) => time >= start && time <= end && code === "o")
    .map(([time, code, data]) => [Number((time - start + 0.3).toFixed(3)), code, data.replaceAll("\u00a0", " ")]);
  const header = { version: 2, width: COLS, height: ROWS, env: { TERM: "xterm-256color" } };
  const cast = [
    JSON.stringify(header),
    JSON.stringify([0, "o", "\x1b[2J\x1b[H$ "]),
    ...events.map((e) => JSON.stringify(e)),
  ];
  const castDir = join(root, "captures", "demo");
  mkdirSync(castDir, { recursive: true });
  const castFile = join(castDir, `${name}.cast`);
  writeFileSync(castFile, `${cast.join("\n")}\n`);
  const gif = join(root, "docs", "assets", `${name}.gif`);
  mkdirSync(join(root, "docs", "assets"), { recursive: true });
  execFileSync(
    "agg",
    [
      "--theme",
      THEME,
      "--font-family",
      "Menlo",
      "--font-size",
      "15",
      "--line-height",
      "1.3",
      "--speed",
      String(scenario.speed),
      "--idle-time-limit",
      "1.5",
      "--last-frame-duration",
      "4",
      "--fps-cap",
      "20",
      castFile,
      gif,
    ],
    { stdio: "inherit" },
  );
  console.log(`${name}: ${gif}`);
}

const names = process.argv.slice(2);
for (const name of names.length > 0 ? names : Object.keys(SCENARIOS)) {
  const scenario = SCENARIOS[name];
  if (!scenario) throw new Error(`unknown scenario ${name}`);
  await record(name, scenario);
}
