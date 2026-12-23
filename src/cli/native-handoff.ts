import { spawnSync } from "node:child_process";
import * as pty from "node-pty";

const START_TIMEOUT_MS = 30_000;
const READY_QUIET_MS = 800;
const READY_TIMEOUT_MS = 15_000;
const TYPE_DELAY_MS = 4;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Tells from an interface's output when it takes input: once it has started drawing and then been
 * quiet for a moment. An interface can be silent for seconds as it starts, and keys typed before it
 * sets the terminal up are lost, so silence counts only after its first escape sequence. Output
 * without one is a message printed before the interface opens, or the terminal echoing keys.
 */
export function createReadiness() {
  let drawing = false;
  let lastOutput = Date.now();
  return {
    output(data: string): void {
      if (data.includes("\x1b")) drawing = true;
      lastOutput = Date.now();
    },
    /** Resolves true when the interface takes input, false when it stopped or never started drawing. */
    async wait(stopped: () => boolean): Promise<boolean> {
      const startDeadline = Date.now() + START_TIMEOUT_MS;
      while (!drawing && !stopped() && Date.now() < startDeadline) await sleep(50);
      if (!drawing || stopped()) return false;
      const deadline = Date.now() + READY_TIMEOUT_MS;
      await sleep(READY_QUIET_MS);
      while (!stopped() && Date.now() < deadline && Date.now() - lastOutput < READY_QUIET_MS) await sleep(100);
      return !stopped();
    },
  };
}

export interface NativeRunOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  /** Typed into the interface once it takes input, followed by Enter. */
  typeOnReady?: string;
}

/** Runs `stty` on this process's terminal; undefined when there is none or it fails. */
function stty(args: readonly string[]): string | undefined {
  const result = spawnSync("stty", [...args], { stdio: ["inherit", "pipe", "ignore"], encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

/**
 * Runs the agent's own terminal interface in this terminal: keys and screen pass through unchanged,
 * and `typeOnReady` is typed in as if by the user. Resolves with the exit code.
 */
export async function runNativeInterface(options: NativeRunOptions): Promise<number> {
  const stdin = process.stdin;
  const stdout = process.stdout;
  const child = pty.spawn(options.command, [...options.args], {
    name: process.env.TERM ?? "xterm-256color",
    cols: stdout.columns || 100,
    rows: stdout.rows || 30,
    cwd: options.cwd,
    env: process.env as Record<string, string>,
  });
  const readiness = createReadiness();
  let exited = false;
  const exit = new Promise<number>((resolve) => {
    child.onExit(({ exitCode }) => {
      exited = true;
      resolve(exitCode);
    });
  });
  child.onData((data) => {
    readiness.output(data);
    stdout.write(data);
  });
  const forward = (data: Buffer | string) => child.write(typeof data === "string" ? data : data.toString("utf8"));
  const resize = () => child.resize(stdout.columns || 100, stdout.rows || 30);
  const wasRaw = stdin.isTTY ? stdin.isRaw : false;
  // The interface draws for a terminal with output processing off, as it sets its own: a line feed
  // moves down without returning to the first column. Left on here, every line feed it sends would
  // also return the cursor, and what it redraws in place would land in the wrong columns.
  const saved = stdin.isTTY ? stty(["-g"]) : undefined;
  if (stdin.isTTY) stdin.setRawMode(true);
  if (saved) stty(["-opost"]);
  stdin.on("data", forward);
  stdin.resume();
  stdout.on("resize", resize);

  if (options.typeOnReady && (await readiness.wait(() => exited))) {
    for (const char of options.typeOnReady) {
      child.write(char);
      await sleep(TYPE_DELAY_MS);
    }
    await sleep(250);
    child.write("\r");
  }

  const code = await exit;
  stdin.off("data", forward);
  stdout.off("resize", resize);
  if (stdin.isTTY) stdin.setRawMode(wasRaw);
  if (saved) stty([saved]);
  stdin.pause();
  return code;
}

/**
 * The agent's interface runs on the terminal's alternate screen, as full-screen programs do, so it
 * leaves nothing in the scrollback; ccish's own screen is redrawn from the session afterwards.
 */
export function enterAlternateScreen(): void {
  process.stdout.write("\x1b[?1049h\x1b[2J\x1b[H");
}

/** Back from the alternate screen, onto a cleared screen and scrollback for ccish to redraw. */
export function leaveAlternateScreen(): void {
  process.stdout.write("\x1b[?1049l\x1b[2J\x1b[3J\x1b[H");
}

const UNSEEN_EXIT_TIMEOUT_MS = 10_000;

/**
 * Runs the agent's own interface out of sight, in a pseudo-terminal of its own: each line is typed
 * in once the interface takes input, followed by Enter. Nothing it draws is shown or read; the
 * caller checks the outcome through the protocol. Resolves whether the interface exited by itself.
 */
export async function runNativeUnseen(options: {
  command: string;
  args: readonly string[];
  cwd: string;
  lines: readonly string[];
  signal?: AbortSignal;
}): Promise<boolean> {
  const child = pty.spawn(options.command, [...options.args], {
    name: process.env.TERM ?? "xterm-256color",
    cols: process.stdout.columns || 100,
    rows: process.stdout.rows || 30,
    cwd: options.cwd,
    env: process.env as Record<string, string>,
  });
  const readiness = createReadiness();
  let exited = false;
  child.onData((data) => readiness.output(data));
  child.onExit(() => {
    exited = true;
  });
  const stop = () => {
    if (!exited) child.kill();
  };
  options.signal?.addEventListener("abort", stop);
  const stopped = () => exited || options.signal?.aborted === true;
  try {
    for (const line of options.lines) {
      if (!(await readiness.wait(stopped))) return exited && !options.signal?.aborted;
      for (const char of line) {
        child.write(char);
        await sleep(TYPE_DELAY_MS);
      }
      await sleep(250);
      child.write("\r");
    }
    const deadline = Date.now() + UNSEEN_EXIT_TIMEOUT_MS;
    while (!stopped() && Date.now() < deadline) await sleep(100);
    return exited && !options.signal?.aborted;
  } finally {
    options.signal?.removeEventListener("abort", stop);
    stop();
  }
}
