import { spawn } from "node:child_process";
import { basename } from "node:path";

export interface ShellResult {
  /** stdout and stderr in the order they arrived. */
  output: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  interrupted: boolean;
}

/** Shells whose `-c` accepts the POSIX wrapper below; anything else runs under /bin/sh. */
const POSIX_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

/** Output kept per command; a runaway command cannot fill memory. */
const MAX_OUTPUT_CHARS = 1_000_000;

/**
 * Runs shell-mode commands for the user, one at a time. A `cd` carries over to the next command,
 * like typing into one terminal; the agent's own process is never involved.
 */
export class LocalShell {
  private current: ReturnType<typeof spawn> | undefined;
  private interruptRequested = false;

  constructor(
    private cwd: string,
    private readonly shell: string = LocalShell.defaultShell(),
  ) {}

  static defaultShell(env: NodeJS.ProcessEnv = process.env): string {
    const preferred = env.SHELL;
    return preferred && POSIX_SHELLS.has(basename(preferred)) ? preferred : "/bin/sh";
  }

  get directory(): string {
    return this.cwd;
  }

  /** Stops the running command and everything it started; it resolves as interrupted. */
  interrupt(): void {
    const child = this.current;
    if (!child?.pid) return;
    this.interruptRequested = true;
    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        // The command runs in its own process group, so the signal reaches the programs it started too.
        process.kill(-(child.pid as number), signal);
      } catch {
        child.kill(signal);
      }
    };
    signalGroup("SIGINT");
    setTimeout(() => {
      if (this.current === child) signalGroup("SIGKILL");
    }, 2000).unref();
  }

  run(command: string): Promise<ShellResult> {
    // The command runs through `eval` so the shell's own syntax applies; the final directory is written to fd 3.
    const script = 'eval "$CCISH_COMMAND"; __status=$?; pwd >&3; exit $__status';
    return new Promise((resolve) => {
      this.interruptRequested = false;
      const child = spawn(this.shell, ["-c", script], {
        cwd: this.cwd,
        env: { ...process.env, CCISH_COMMAND: command },
        stdio: ["ignore", "pipe", "pipe", "pipe"],
        detached: true,
      });
      this.current = child;
      let output = "";
      let stdout = "";
      let stderr = "";
      let directory = "";
      const take = (chunk: Buffer, stream: "stdout" | "stderr") => {
        const text = chunk.toString("utf8");
        if (output.length < MAX_OUTPUT_CHARS) output += text;
        if (stream === "stdout" && stdout.length < MAX_OUTPUT_CHARS) stdout += text;
        if (stream === "stderr" && stderr.length < MAX_OUTPUT_CHARS) stderr += text;
      };
      child.stdout?.on("data", (chunk: Buffer) => take(chunk, "stdout"));
      child.stderr?.on("data", (chunk: Buffer) => take(chunk, "stderr"));
      (child.stdio[3] as NodeJS.ReadableStream | null)?.on("data", (chunk: Buffer) => {
        directory += chunk.toString("utf8");
      });
      child.on("error", (error) => {
        output += `${error.message}\n`;
        stderr += `${error.message}\n`;
      });
      child.on("close", (code, signal) => {
        this.current = undefined;
        const next = directory.trim();
        if (next) this.cwd = next;
        resolve({
          output,
          stdout,
          stderr,
          exitCode: code ?? (signal ? 130 : 1),
          interrupted: this.interruptRequested,
        });
      });
    });
  }
}
