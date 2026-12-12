import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Readable, Writable } from "node:stream";
import { ndJsonStream, type Stream } from "@agentclientprotocol/sdk";

export interface ProcessExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}

export interface AgentProcess {
  stream: Stream;
  exited: Promise<ProcessExit>;
  /** Last lines the agent wrote to stderr. */
  stderrTail(): string;
  stop(): Promise<void>;
}

export interface StartOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** The agent's stderr is written here instead of the screen. */
  logFile: string;
}

const TAIL_LINES = 40;

/** How the agent process ended, for messages. */
export function describeExit(exit: ProcessExit): string {
  if (exit.error) return exit.error.message;
  if (exit.signal) return `signal ${exit.signal}`;
  return `exit code ${exit.code}`;
}

export function startAgentProcess(options: StartOptions): AgentProcess {
  mkdirSync(dirname(options.logFile), { recursive: true });
  const log = createWriteStream(options.logFile, { flags: "a" });
  const child = spawn(options.command, [...options.args], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const tail: string[] = [];
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    log.write(chunk);
    tail.push(...chunk.split("\n").filter((line) => line.trim() !== ""));
    if (tail.length > TAIL_LINES) tail.splice(0, tail.length - TAIL_LINES);
  });

  const exited = new Promise<ProcessExit>((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  void exited.then(() => log.end());

  const stream = ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  );

  return {
    stream,
    exited,
    stderrTail: () => tail.join("\n"),
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.stdin.end();
      child.kill("SIGTERM");
      const killed = setTimeout(() => child.kill("SIGKILL"), 2000);
      await exited;
      clearTimeout(killed);
    },
  };
}
