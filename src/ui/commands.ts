import type { AvailableCommand, ConfigOption } from "../core/events.ts";
import type { Transcript } from "../core/transcript.ts";

/** A command that only the agent's own terminal interface runs. */
export interface NativeCommandInfo {
  name: string;
  description: string;
  aliases?: readonly string[];
  /** Runs without the interface; its printed result is shown in the transcript. */
  print?: boolean;
}

export interface CommandContext {
  transcript: Transcript;
  agentName: string;
  native: readonly NativeCommandInfo[];
  /** The agent lists and loads saved sessions. */
  canResume?: boolean;
  /** Directories can join the running session's workspace. */
  canAddDirectory?: boolean;
  /** The session can be renamed in the agent's own records, so `/rename` is offered. */
  canRename?: boolean;
}

export type InputAction =
  | { kind: "prompt"; text: string }
  /** A command the agent advertised; the text goes to the agent unchanged. */
  | { kind: "agent_command"; text: string }
  | { kind: "exit" }
  | { kind: "picker"; optionId: string }
  | { kind: "set_option"; command: string; optionId: string; value: string; name: string }
  | { kind: "clear" }
  /** Opens the list of saved sessions, or loads the one named. */
  | { kind: "resume"; sessionId?: string }
  | { kind: "copy" }
  | { kind: "diff" }
  | { kind: "tasks" }
  /** Adds a directory to the workspace; without a path, asks for one. */
  | { kind: "add_dir"; path?: string }
  /** Renames the session; without a name, says how. */
  | { kind: "rename"; name?: string }
  | { kind: "context" }
  | { kind: "help" }
  /** Opens the agent's own interface with `text` typed in, or with `print` runs it without the interface. */
  | { kind: "native"; text: string; print: boolean }
  | { kind: "local_error"; command: string; message: string };

/** Config categories ACP defines for the options ccish exposes as commands. */
const OPTION_COMMANDS = [
  { name: "model", category: "model", description: "Switch the model for this session" },
  { name: "effort", category: "thought_level", description: "Set the reasoning effort" },
] as const;

export function configOptionFor(transcript: Transcript, category: string): ConfigOption | undefined {
  return transcript.config.find((option) => option.category === category || option.id === category);
}

export function modelOption(transcript: Transcript): ConfigOption | undefined {
  return configOptionFor(transcript, "model");
}

export function effortOption(transcript: Transcript): ConfigOption | undefined {
  return configOptionFor(transcript, "thought_level");
}

/** Commands ccish handles itself, offered only when the session supports them. */
export function builtinCommands(
  transcript: Transcript,
  canResume = false,
  canAddDirectory = false,
  canRename = false,
): AvailableCommand[] {
  const commands: AvailableCommand[] = [];
  for (const command of OPTION_COMMANDS) {
    const option = configOptionFor(transcript, command.category);
    if (option && option.values.length > 0) commands.push({ name: command.name, description: command.description });
  }
  commands.push(
    { name: "clear", description: "Start a new session; earlier messages stay above" },
    ...(canResume ? [{ name: "resume", description: "Resume a saved session" }] : []),
    ...(canAddDirectory ? [{ name: "add-dir", description: "Add a directory to the workspace" }] : []),
    ...(canRename ? [{ name: "rename", description: "Rename the current session" }] : []),
    { name: "copy", description: "Copy the last response to the clipboard" },
    { name: "diff", description: "View uncommitted changes" },
    { name: "tasks", description: "List background tasks" },
    { name: "context", description: "Show context window usage" },
    { name: "help", description: "Show commands and keys" },
    { name: "exit", description: "Quit ccish" },
    { name: "quit", description: "Quit ccish" },
  );
  return commands;
}

function nativeNames(command: NativeCommandInfo): string[] {
  return [command.name, ...(command.aliases ?? [])];
}

/** Everything the `/` menu offers: built-ins first, then agent commands, then native-interface commands. */
export function menuCommands(context: CommandContext): AvailableCommand[] {
  const builtins = builtinCommands(context.transcript, context.canResume, context.canAddDirectory, context.canRename);
  const taken = new Set(builtins.map((command) => command.name));
  const agent = context.transcript.commands.filter((command) => !taken.has(command.name));
  for (const command of agent) taken.add(command.name);
  const native = context.native
    .filter((command) => !taken.has(command.name))
    .map((command) => ({
      name: command.name,
      description: command.print ? command.description : `${command.description} · opens ${context.agentName}`,
    }));
  return [...builtins, ...agent, ...native];
}

/** Decides what a submitted line does; unknown slash commands never reach the agent. */
export function resolveInput(text: string, context: CommandContext): InputAction {
  const { transcript } = context;
  const message = text.trim();
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/u.exec(message);
  if (!match) return { kind: "prompt", text: message };
  const name = match[1] ?? "";
  const argument = match[2]?.trim() ?? "";
  if (name === "exit" || name === "quit") return { kind: "exit" };
  if (name === "clear") return { kind: "clear" };
  if (name === "resume" && context.canResume)
    return argument ? { kind: "resume", sessionId: argument } : { kind: "resume" };
  if (name === "copy") return { kind: "copy" };
  if (name === "diff") return { kind: "diff" };
  if (name === "tasks") return { kind: "tasks" };
  if (name === "add-dir" && context.canAddDirectory)
    return argument ? { kind: "add_dir", path: argument } : { kind: "add_dir" };
  if (name === "rename" && context.canRename) {
    // One line: the name is typed into the agent's interface, where a line break would submit it.
    const single = argument.replace(/\s+/gu, " ").trim();
    return single ? { kind: "rename", name: single } : { kind: "rename" };
  }
  if (name === "context") return { kind: "context" };
  if (name === "help") return { kind: "help" };
  const optionCommand = OPTION_COMMANDS.find((command) => command.name === name);
  if (optionCommand) {
    const option = configOptionFor(transcript, optionCommand.category);
    if (!option || option.values.length === 0) {
      return { kind: "local_error", command: message, message: `${context.agentName} does not offer /${name}.` };
    }
    if (!argument) return { kind: "picker", optionId: option.id };
    const wanted = argument.toLowerCase();
    const value = option.values.find((v) => v.value.toLowerCase() === wanted || v.name.toLowerCase() === wanted);
    if (!value) {
      return {
        kind: "local_error",
        command: message,
        message: `Unknown ${name} "${argument}". Available: ${option.values.map((v) => v.value).join(", ")}`,
      };
    }
    return { kind: "set_option", command: message, optionId: option.id, value: value.value, name: value.name };
  }
  if (transcript.commands.some((command) => command.name === name)) return { kind: "agent_command", text: message };
  const native = context.native.find((command) => nativeNames(command).includes(name));
  if (native) return { kind: "native", text: message, print: native.print === true };
  return { kind: "local_error", command: message, message: `Unknown command: /${name}` };
}

const NUMBER = new Intl.NumberFormat("en-US");

export function contextReport(transcript: Transcript): string {
  const usage = transcript.usage;
  if (!usage || usage.size <= 0) return "The agent has not reported context usage yet.";
  const percent = Math.round((usage.used / usage.size) * 1000) / 10;
  const left = Math.max(0, usage.size - usage.used);
  return `Context: ${NUMBER.format(usage.used)} / ${NUMBER.format(usage.size)} tokens (${percent}%) · ${NUMBER.format(left)} left`;
}

export function helpReport(context: CommandContext): string {
  const builtins = builtinCommands(context.transcript, context.canResume, context.canAddDirectory).filter(
    (command) => command.name !== "quit",
  );
  const width = Math.max(...builtins.map((command) => command.name.length)) + 3;
  const lines = [
    "Commands",
    ...builtins.map((command) => `  /${command.name.padEnd(width)}${command.description ?? ""}`),
  ];
  const agent = context.transcript.commands.map((command) => `/${command.name}`);
  if (agent.length > 0) lines.push("", `${context.agentName} commands: ${agent.join(" ")}`);
  const printed = context.native.filter((command) => command.print);
  const opened = context.native.filter((command) => !command.print);
  if (printed.length > 0) {
    lines.push(
      "",
      `Run by ${context.agentName} and shown here: ${printed.map((command) => `/${command.name}`).join(" ")}`,
    );
  }
  if (opened.length > 0) {
    lines.push(
      "",
      `Opened in ${context.agentName}'s own interface, then back here when it exits:`,
      `  ${opened.map((command) => `/${command.name}`).join(" ")}`,
    );
  }
  lines.push(
    "",
    "Keys",
    "  Enter send · \\ + Enter new line · Esc interrupt · Shift+Tab mode · Ctrl+O expand output",
    "  ↑/↓ lines, then history · Ctrl+R search history · / commands · ! shell mode · Ctrl+C twice to exit",
    "  @ mention a file · Ctrl+V paste an image",
  );
  return lines.join("\n");
}
