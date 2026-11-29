/** A command the user ran in shell mode (`!` in the input box) and what it printed. */
export interface ShellRecord {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Longest stdout or stderr passed on to the agent; the end of the output is kept. */
const MAX_STREAM_CHARS = 20_000;

const LEAD = "I ran this command in my terminal. Its output follows.";

function clip(text: string): string {
  if (text.length <= MAX_STREAM_CHARS) return text;
  return `[… ${text.length - MAX_STREAM_CHARS} earlier characters omitted]\n${text.slice(-MAX_STREAM_CHARS)}`;
}

/** The message sent to the agent after a shell-mode command, so its next reply can use the result. */
export function formatShellRecord(record: ShellRecord): string {
  return [
    LEAD,
    `<bash-input>${record.command}</bash-input>`,
    `<bash-stdout>${clip(record.stdout.replace(/\n+$/u, ""))}</bash-stdout>`,
    `<bash-stderr>${clip(record.stderr.replace(/\n+$/u, ""))}</bash-stderr>`,
    `<bash-exit-code>${record.exitCode}</bash-exit-code>`,
  ].join("\n");
}

function tag(text: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "u").exec(text);
  return match?.[1];
}

/** Reads back a message made by `formatShellRecord`, as replayed session history shows it. */
export function parseShellRecord(text: string): ShellRecord | undefined {
  if (!text.startsWith(LEAD)) return undefined;
  const command = tag(text, "bash-input");
  if (command === undefined) return undefined;
  const exitCode = Number(tag(text, "bash-exit-code") ?? "0");
  return {
    command,
    stdout: tag(text, "bash-stdout") ?? "",
    stderr: tag(text, "bash-stderr") ?? "",
    exitCode: Number.isFinite(exitCode) ? exitCode : 0,
  };
}
