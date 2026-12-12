/** Normalized session events. Semantics and enum values follow ACP v1; every driver emits these. */

import type { Attachment } from "./prompt.ts";

export type ToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

export type ToolContent =
  | { type: "text"; text: string }
  /** `oldText` is null for a new file. `startLine` is the 1-based line where `oldText` begins in the file. */
  | { type: "diff"; path: string; oldText: string | null; newText: string; startLine?: number }
  | { type: "terminal"; terminalId: string };

export interface ToolLocation {
  path: string;
  line?: number;
}

/** Display-ready description of what a tool call does, filled by the driver and agent profile. */
export type { Question } from "./question.ts";

import type { Answer, Question } from "./question.ts";

export interface ToolSummary {
  /** Short tool label in the Claude Code style, such as `Update`, `Bash`, `Read`. */
  label: string;
  /** Argument summary shown in parentheses, such as a path or a command. */
  argument?: string;
  /** What the call is for, shown under the title of a permission panel. */
  description?: string;
  exitCode?: number;
  /** The call starts another agent (a subagent); `name` is the role it was given. */
  agent?: { name: string; type?: string };
  /**
   * The call asks the user to choose; the answer goes back as the next message, or to the running
   * turn when a `question_request` waits on it.
   */
  questions?: Question[];
  /** The answers given to `questions` within the turn; empty when they were withdrawn unanswered. */
  answers?: Answer[];
  /** The call writes a document meant for the user to read, such as a plan; shown as Markdown. */
  document?: { markdown: string };
}

export interface ToolCallFields {
  title?: string;
  kind?: ToolKind;
  status?: ToolStatus;
  content?: ToolContent[];
  locations?: ToolLocation[];
  rawInput?: unknown;
  rawOutput?: unknown;
  summary?: ToolSummary;
}

export type PlanEntryStatus = "pending" | "in_progress" | "completed";

export interface PlanEntry {
  content: string;
  status: PlanEntryStatus;
}

export type PermissionOptionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

export interface PermissionOption {
  id: string;
  name: string;
  kind: PermissionOptionKind;
}

export interface SessionMode {
  id: string;
  name: string;
  description?: string;
}

/** A short status shown after a config value's description, such as how busy a model is right now. */
export interface ConfigValueNote {
  text: string;
  /** `warning` draws the note in the warning color. */
  tone?: "warning";
}

export interface ConfigValue {
  value: string;
  name: string;
  description?: string;
  /** Set by the agent's profile, from the value's `meta` or from `configNotes`. */
  note?: ConfigValueNote;
  /** The value's ACP `_meta`, for the profile's normalizer. */
  meta?: Readonly<Record<string, unknown>>;
}

export interface ConfigOption {
  id: string;
  name: string;
  category?: string;
  currentValue?: string;
  values: ConfigValue[];
}

export interface AvailableCommand {
  name: string;
  description?: string;
}

export type StopReason = "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";

export interface TokenUsage {
  input?: number;
  output?: number;
  thought?: number;
  total?: number;
}

/** A saved session the agent can load. */
export interface SessionSummary {
  sessionId: string;
  title?: string;
  updatedAt?: string;
}

export type AgentEvent =
  | {
      type: "session_ready";
      sessionId: string;
      modes?: { current: string; available: SessionMode[] };
      config?: ConfigOption[];
      /** The user's plan with the agent's provider, such as "Google AI Ultra"; set by the profile from `meta`. */
      subscription?: string;
      /** The response's ACP `_meta`, for the profile's normalizer. */
      meta?: unknown;
    }
  /** `meta` carries the update's ACP `_meta` for the agent profile's normalizer; nothing else reads it. */
  | { type: "message_chunk"; role: "assistant" | "user"; text: string; attachment?: Attachment; meta?: unknown }
  | { type: "thought_chunk"; text: string; meta?: unknown }
  | { type: "tool_call"; id: string; fields: ToolCallFields; meta?: unknown }
  | { type: "tool_call_update"; id: string; fields: ToolCallFields; meta?: unknown }
  /** A subagent the agent started has finished its work. */
  | { type: "subagent_finished"; name: string; failed: boolean }
  | { type: "plan"; entries: PlanEntry[] }
  | { type: "commands"; commands: AvailableCommand[] }
  | { type: "mode"; current: string }
  | { type: "config"; options: ConfigOption[] }
  /** One option changed value; agents that do not resend the full option list report this. */
  | { type: "config_value"; id: string; value: string }
  | { type: "session_info"; title?: string }
  | { type: "usage"; used: number; size: number }
  | {
      type: "permission_request";
      requestId: string;
      toolCallId?: string;
      tool?: ToolCallFields;
      options: PermissionOption[];
    }
  | { type: "permission_resolved"; requestId: string; kind: PermissionOptionKind | "cancelled" }
  /**
   * The running turn waits for answers to the questions of a tool call (its `summary.questions`);
   * they go back through the session rather than as the next message.
   */
  | { type: "question_request"; requestId: string; toolCallId: string }
  /** The questions were answered or withdrawn. */
  | { type: "question_resolved"; requestId: string }
  /** Another session takes over the screen: the transcript starts over. */
  | { type: "session_switched" }
  /** The user named the session; the name stays through a new session started in its place. */
  | { type: "session_named"; name: string }
  /** Session history replayed by `session/load` arrives between these two events. */
  | { type: "history_started" }
  | { type: "history_ended" }
  | { type: "turn_started"; prompt: string; at: number; attachments?: Attachment[] }
  /** A message the user sent during the running turn, which the agent took into it. */
  | { type: "prompt_steered"; prompt: string; attachments?: Attachment[] }
  | { type: "turn_ended"; stopReason: StopReason; at: number; usage?: TokenUsage }
  | { type: "turn_failed"; message: string; at: number }
  | { type: "cancel_requested" }
  /** The user asked to see the full output of a tool call. */
  | { type: "expand_requested"; toolCallId: string }
  /** A shell-mode command (`!` in the input box) started or finished in the user's terminal. */
  | { type: "shell_started"; command: string }
  | { type: "shell_finished"; output: string; exitCode: number; interrupted?: boolean }
  /** A command ccish ran itself, such as `/model`, and its result. */
  | { type: "local_command"; command: string; output: string; tone: "info" | "error" }
  | { type: "agent_exited"; message: string }
  | { type: "notice"; tone: "info" | "warning" | "error"; text: string };
