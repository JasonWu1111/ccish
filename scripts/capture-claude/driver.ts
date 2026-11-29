import * as pty from "node-pty";
import {
  bufferLines,
  type CursorState,
  createTerminal,
  cursorOf,
  type GridLine,
  type HeadlessTerminal,
  viewportText,
  writeAsync,
} from "./grid.ts";

/** What the terminal shows right now, for checks made while the program runs. */
export interface TerminalState {
  lines: GridLine[];
  cursor: CursorState;
  viewportTop: number;
  rows: number;
  cols: number;
  /** Buffer lines that continue the line above because it ran past the right edge. */
  wrapped: number[];
}

export type CastEvent = [time: number, code: "o" | "i" | "m" | "r", data: string];

const KEYS = {
  enter: "\r",
  escape: "\x1b",
  "shift-tab": "\x1b[Z",
  tab: "\t",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  home: "\x1b[H",
  end: "\x1b[F",
  delete: "\x1b[3~",
  "alt-left": "\x1bb",
  "alt-right": "\x1bf",
  "alt-backspace": "\x1b\x7f",
  "alt-enter": "\x1b\r",
  "ctrl-a": "\x01",
  "ctrl-e": "\x05",
  "ctrl-k": "\x0b",
  "ctrl-u": "\x15",
  "ctrl-y": "\x19",
  "ctrl-x": "\x18",
  "ctrl-s": "\x13",
  "ctrl-w": "\x17",
  "ctrl-c": "\x03",
  backspace: "\x7f",
  "ctrl-o": "\x0f",
  "ctrl-r": "\x12",
  "ctrl-v": "\x16",
} as const;
export type KeyName = keyof typeof KEYS;

/**
 * Keys as a terminal sends them once a program has turned on the kitty keyboard protocol with the
 * disambiguate flag: keys whose legacy bytes lose a modifier become `CSI code ; modifiers u`.
 */
const KITTY_KEYS: Partial<Record<KeyName, string>> = {
  escape: "\x1b[27u",
  "shift-tab": "\x1b[9;2u",
  "alt-left": "\x1b[1;3D",
  "alt-right": "\x1b[1;3C",
  "alt-backspace": "\x1b[127;3u",
  "alt-enter": "\x1b[13;3u",
  "ctrl-a": "\x1b[97;5u",
  "ctrl-e": "\x1b[101;5u",
  "ctrl-k": "\x1b[107;5u",
  "ctrl-u": "\x1b[117;5u",
  "ctrl-y": "\x1b[121;5u",
  "ctrl-x": "\x1b[120;5u",
  "ctrl-s": "\x1b[115;5u",
  "ctrl-w": "\x1b[119;5u",
  "ctrl-c": "\x1b[99;5u",
  "ctrl-o": "\x1b[111;5u",
  "ctrl-r": "\x1b[114;5u",
  "ctrl-v": "\x1b[118;5u",
};

const HOST_SESSION_VARIABLE =
  /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_EFFORT|CLAUDE_PID|WARP_.*|TERM_PROGRAM.*|ORCA_.*|NO_COLOR|FORCE_COLOR)$/u;

/** A neutral xterm-256color truecolor environment without the host Claude Code session's variables. */
export function captureEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !HOST_SESSION_VARIABLE.test(key)) env[key] = value;
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  env.LANG ??= "en_US.UTF-8";
  return env;
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface SessionOptions {
  command: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env: Record<string, string>;
  /** Behave like a terminal with the kitty keyboard protocol: answer its query and encode keys by it once enabled. */
  kitty?: boolean;
}

export class CaptureSession {
  readonly events: CastEvent[] = [];
  cols: number;
  rows: number;
  readonly initialCols: number;
  readonly initialRows: number;
  private readonly startedAt = performance.now();
  private lastOutputAt = performance.now();
  private readonly term: HeadlessTerminal;
  private pending: Promise<void> = Promise.resolve();
  private readonly proc: pty.IPty;
  exitCode: number | undefined;
  /** The program has turned the kitty keyboard protocol on. */
  kittyActive = false;
  private readonly kitty: boolean;

  constructor(options: SessionOptions) {
    this.kitty = options.kitty === true;
    this.cols = options.cols;
    this.rows = options.rows;
    this.initialCols = options.cols;
    this.initialRows = options.rows;
    this.term = createTerminal(options.cols, options.rows);
    this.proc = pty.spawn(options.command, options.args, {
      name: "xterm-256color",
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      env: options.env,
    });
    this.proc.onData((data) => {
      this.events.push([this.now(), "o", data]);
      this.lastOutputAt = performance.now();
      if (this.kitty) {
        // The query is answered as a supporting terminal does: with the flags now in force.
        if (data.includes("\x1b[?u")) this.proc.write(`\x1b[?${this.kittyActive ? 1 : 0}u`);
        // biome-ignore lint/suspicious/noControlCharactersInRegex: the escape character starts the sequence looked for
        if (/\x1b\[>\d+u/u.test(data)) this.kittyActive = true;
        if (data.includes("\x1b[<u")) this.kittyActive = false;
      }
      this.pending = this.pending.then(() => writeAsync(this.term, data));
    });
    this.proc.onExit(({ exitCode }) => {
      this.exitCode = exitCode;
    });
  }

  private now(): number {
    return Math.round(performance.now() - this.startedAt) / 1000;
  }

  /** Milliseconds since the last output or input. */
  quietFor(): number {
    return performance.now() - this.lastOutputAt;
  }

  get exited(): boolean {
    return this.exitCode !== undefined;
  }

  async state(): Promise<TerminalState> {
    await this.pending;
    const buffer = this.term.buffer.active;
    const wrapped: number[] = [];
    for (let i = 0; i < buffer.length; i++) if (buffer.getLine(i)?.isWrapped) wrapped.push(i);
    return {
      lines: bufferLines(this.term),
      cursor: cursorOf(this.term),
      viewportTop: buffer.viewportY,
      rows: this.term.rows,
      cols: this.term.cols,
      wrapped,
    };
  }

  async screen(): Promise<string> {
    await this.pending;
    return viewportText(this.term);
  }

  /** Resolves once the program has printed nothing for `quietMs`. */
  async waitQuiet(quietMs: number, timeoutMs = 180_000): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() - this.lastOutputAt < quietMs) {
      if (this.exited) return;
      if (performance.now() > deadline) throw new Error(`no ${quietMs}ms quiet period within ${timeoutMs}ms`);
      await sleep(50);
    }
    await this.pending;
  }

  async waitForText(pattern: RegExp, timeoutMs = 60_000): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (!pattern.test(await this.screen())) {
      if (this.exited) throw new Error(`process exited before ${pattern} appeared`);
      if (performance.now() > deadline) throw new Error(`${pattern} did not appear within ${timeoutMs}ms`);
      await sleep(100);
    }
  }

  /** Input counts as activity, so a following waitQuiet waits for the program's reaction. */
  send(data: string): void {
    this.events.push([this.now(), "i", data]);
    this.lastOutputAt = performance.now();
    this.proc.write(data);
  }

  key(name: KeyName): void {
    this.send((this.kittyActive ? KITTY_KEYS[name] : undefined) ?? KEYS[name]);
  }

  /** Sends `text` the way a terminal delivers a paste in bracketed paste mode. */
  paste(text: string): void {
    this.send(`\x1b[200~${text}\x1b[201~`);
  }

  async type(text: string, perCharMs = 12): Promise<void> {
    for (const char of text) {
      this.send(char);
      await sleep(perCharMs);
    }
  }

  /** Resizes the pseudo-terminal, as a user dragging the window edge would. */
  resize(cols: number, rows: number): void {
    this.events.push([this.now(), "r", `${cols}x${rows}`]);
    // Like input, a resize counts as activity so a following waitQuiet waits for the redraw.
    this.lastOutputAt = performance.now();
    this.cols = cols;
    this.rows = rows;
    this.pending = this.pending.then(() => this.term.resize(cols, rows));
    this.proc.resize(cols, rows);
  }

  mark(label: string): void {
    this.events.push([this.now(), "m", label]);
  }

  async close(): Promise<void> {
    for (let attempt = 0; attempt < 2 && !this.exited; attempt++) {
      this.key("ctrl-c");
      await sleep(400);
      this.key("ctrl-c");
      const deadline = performance.now() + 4000;
      while (!this.exited && performance.now() < deadline) await sleep(100);
    }
    if (!this.exited) this.proc.kill();
    await this.pending;
  }

  toCast(meta: Record<string, unknown>): string {
    const header = {
      version: 2,
      width: this.initialCols,
      height: this.initialRows,
      timestamp: Math.floor(Date.now() / 1000),
      env: { TERM: "xterm-256color", COLORTERM: "truecolor" },
      ccish: meta,
    };
    return `${[JSON.stringify(header), ...this.events.map((event) => JSON.stringify(event))].join("\n")}\n`;
  }
}
