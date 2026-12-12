import type {
  AgentEvent,
  ConfigOption,
  PlanEntry,
  SessionMode,
  StopReason,
  TokenUsage,
  ToolCallFields,
  ToolContent,
  ToolKind,
  ToolStatus,
} from "../../core/events.ts";
import { isRecord, pick } from "../../core/json.ts";

/** Codex app-server v2 item and setting shapes, as far as ccish reads them. */

export type JsonValue = unknown;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// ---------------------------------------------------------------------------------------- commands

/**
 * The command a shell runs, without the `/bin/zsh -lc '…'` wrapper Codex puts around it: Codex's own
 * interface shows the inner command too.
 */
export function unwrapShell(command: string): string {
  const match = /^(?:\S*\/)?(?:ba|z|da|k)?sh\s+-l?c\s+([\s\S]+)$/u.exec(command.trim());
  const quoted = match?.[1];
  if (!quoted) return command;
  if (quoted.length >= 2 && quoted.startsWith("'") && quoted.endsWith("'")) {
    return quoted.slice(1, -1).replace(/'\\''/gu, "'");
  }
  if (quoted.length >= 2 && quoted.startsWith('"') && quoted.endsWith('"')) {
    return quoted.slice(1, -1).replace(/\\(["\\$`])/gu, "$1");
  }
  return quoted;
}

const COMMAND_STATUS: Record<string, ToolStatus> = {
  inProgress: "in_progress",
  completed: "completed",
  failed: "failed",
  declined: "failed",
};

export function itemStatus(value: unknown): ToolStatus {
  return (typeof value === "string" ? COMMAND_STATUS[value] : undefined) ?? "in_progress";
}

/**
 * A command whose parsed actions only read (`cat`, `sed -n`, `ls`, `rg`) shows as a read or a search,
 * which the interface folds into its read-only summary; anything else is a shell command.
 */
function commandKind(actions: unknown[]): ToolKind {
  if (actions.length === 0) return "execute";
  const types = actions.map((action) => pick(action, "type"));
  if (types.every((type) => type === "read")) return "read";
  if (types.every((type) => type === "read" || type === "listFiles" || type === "search")) return "search";
  return "execute";
}

export function commandFields(item: unknown, output?: string): ToolCallFields {
  const command = unwrapShell(text(pick(item, "command")) ?? "");
  const actions = list(pick(item, "commandActions"));
  const kind = commandKind(actions);
  const status = itemStatus(pick(item, "status"));
  const aggregated = text(pick(item, "aggregatedOutput")) ?? output;
  const exitCode = pick(item, "exitCode");
  const fields: ToolCallFields = {
    kind,
    status,
    title: command,
    rawInput: { command, cwd: pick(item, "cwd") },
  };
  if (kind === "read") {
    fields.locations = actions.flatMap((action) => {
      const path = text(pick(action, "path"));
      return path ? [{ path }] : [];
    });
  } else if (kind === "search") {
    const query = actions.map((action) => text(pick(action, "query"))).find(Boolean);
    fields.title = query ?? command;
  } else {
    fields.summary = {
      label: "Bash",
      argument: command,
      ...(typeof exitCode === "number" ? { exitCode } : {}),
    };
  }
  if (aggregated !== undefined) {
    const trimmed = aggregated.replace(/\n+$/u, "");
    fields.content = trimmed ? [{ type: "text", text: trimmed }] : [];
  }
  return fields;
}

/** The tool fields of a command that asks for approval before it has started. */
export function commandApprovalFields(params: unknown): ToolCallFields {
  const command = unwrapShell(text(pick(params, "command")) ?? "");
  const reason = text(pick(params, "reason"));
  const host = text(pick(params, "networkApprovalContext", "host"));
  const description = reason ?? (host ? `Network access to ${host}` : undefined);
  return {
    kind: "execute",
    status: "pending",
    title: command,
    rawInput: { command, cwd: pick(params, "cwd") },
    summary: { label: "Bash", argument: command, ...(description ? { description } : {}) },
  };
}

// ------------------------------------------------------------------------------------- file changes

type Diff = Extract<ToolContent, { type: "diff" }>;

/**
 * The hunks of a unified diff as before-and-after snippets placed at their line in the old file.
 * Lines outside hunks (headers) are skipped; `\ No newline at end of file` markers are dropped.
 */
export function diffHunks(path: string, diff: string): Diff[] {
  const hunks: Diff[] = [];
  let current: { start: number; old: string[]; new: string[] } | undefined;
  const flush = () => {
    if (!current) return;
    const join = (lines: string[]) => (lines.length > 0 ? `${lines.join("\n")}\n` : "");
    hunks.push({
      type: "diff",
      path,
      oldText: join(current.old),
      newText: join(current.new),
      startLine: current.start,
    });
    current = undefined;
  };
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/u.exec(line);
    if (header) {
      flush();
      const start = Number(header[1]);
      // A hunk that removes nothing names the line before the insertion.
      current = { start: header[2] === "0" ? start + 1 : Math.max(start, 1), old: [], new: [] };
      continue;
    }
    if (!current || line.startsWith("\\")) continue;
    const body = line.slice(1);
    if (line.startsWith("+")) current.new.push(body);
    else if (line.startsWith("-")) current.old.push(body);
    else {
      current.old.push(body);
      current.new.push(body);
    }
  }
  flush();
  return hunks;
}

function changeKind(change: unknown): "add" | "delete" | "update" {
  const type = pick(change, "kind", "type");
  return type === "add" || type === "delete" ? type : "update";
}

/** One change of a `fileChange` item as diffs: a new file, a deleted one, or the hunks of an update. */
export function changeDiffs(change: unknown): ToolContent[] {
  const path = text(pick(change, "path")) ?? "";
  const diff = typeof pick(change, "diff") === "string" ? (pick(change, "diff") as string) : "";
  const kind = changeKind(change);
  if (kind === "add") return [{ type: "diff", path, oldText: null, newText: diff }];
  if (kind === "delete") return [{ type: "diff", path, oldText: diff, newText: "", startLine: 1 }];
  const hunks = diffHunks(path, diff);
  return hunks.length > 0 ? hunks : diff ? [{ type: "text", text: diff }] : [];
}

export function fileChangeFields(item: unknown): ToolCallFields {
  const changes = list(pick(item, "changes"));
  const kinds = changes.map(changeKind);
  const moved = changes.some((change) => text(pick(change, "kind", "move_path")) !== undefined);
  const kind: ToolKind = kinds.length > 0 && kinds.every((k) => k === "delete") ? "delete" : moved ? "move" : "edit";
  const paths = changes.flatMap((change) => {
    const path = text(pick(change, "path"));
    return path ? [path] : [];
  });
  return {
    kind,
    status: itemStatus(pick(item, "status")),
    title: paths.join(", "),
    locations: paths.map((path) => ({ path })),
    content: changes.flatMap(changeDiffs),
    rawInput: { changes },
  };
}

// ------------------------------------------------------------------------------------- other tools

/** `{ path: "a", limit: 3 }` → `path: "a", limit: 3`, cut to a line. */
function briefArguments(value: unknown, width = 80): string | undefined {
  if (value === undefined || value === null) return undefined;
  const textValue = isRecord(value)
    ? Object.entries(value)
        .map(([key, entry]) => `${key}: ${JSON.stringify(entry)}`)
        .join(", ")
    : JSON.stringify(value);
  if (!textValue || textValue === "{}") return undefined;
  return textValue.length > width ? `${textValue.slice(0, width - 1)}…` : textValue;
}

/** The text parts of an MCP result (`{ type: "text", text }` entries). */
function mcpText(result: unknown): string {
  return list(pick(result, "content"))
    .flatMap((entry) =>
      pick(entry, "type") === "text" && typeof pick(entry, "text") === "string" ? [pick(entry, "text") as string] : [],
    )
    .join("\n");
}

const MCP_STATUS: Record<string, ToolStatus> = { inProgress: "in_progress", completed: "completed", failed: "failed" };

export function mcpFields(item: unknown): ToolCallFields {
  const server = text(pick(item, "server")) ?? "mcp";
  const tool = text(pick(item, "tool")) ?? "tool";
  const args = pick(item, "arguments");
  const argument = briefArguments(args);
  const error = text(pick(item, "error", "message"));
  const output = error ?? mcpText(pick(item, "result"));
  const status = pick(item, "status");
  return {
    kind: "other",
    status: (typeof status === "string" ? MCP_STATUS[status] : undefined) ?? "in_progress",
    title: `${server} - ${tool}`,
    rawInput: args,
    summary: { label: `${server} - ${tool} (MCP)`, ...(argument ? { argument } : {}) },
    ...(output ? { content: [{ type: "text", text: output }] } : {}),
  };
}

export function dynamicToolFields(item: unknown): ToolCallFields {
  const tool = text(pick(item, "tool")) ?? "tool";
  const namespace = text(pick(item, "namespace"));
  const args = pick(item, "arguments");
  const argument = briefArguments(args);
  const output = list(pick(item, "contentItems"))
    .flatMap((entry) =>
      pick(entry, "type") === "inputText" && typeof pick(entry, "text") === "string"
        ? [pick(entry, "text") as string]
        : [],
    )
    .join("\n");
  const success = pick(item, "success");
  const status = pick(item, "status");
  return {
    kind: "other",
    status: status === "inProgress" ? "in_progress" : success === false || status === "failed" ? "failed" : "completed",
    title: namespace ? `${namespace}.${tool}` : tool,
    rawInput: args,
    summary: { label: namespace ? `${namespace}.${tool}` : tool, ...(argument ? { argument } : {}) },
    ...(output ? { content: [{ type: "text", text: output }] } : {}),
  };
}

export function webSearchFields(item: unknown, status: ToolStatus): ToolCallFields {
  const action = pick(item, "action");
  const query =
    text(pick(item, "query")) ??
    text(pick(action, "query")) ??
    list(pick(action, "queries")).find((entry): entry is string => typeof entry === "string") ??
    text(pick(action, "url"));
  return {
    kind: "fetch",
    status,
    title: query ?? "web search",
    summary: { label: "Web Search", ...(query ? { argument: query } : {}) },
  };
}

/** A proposed plan from plan mode: a document to read, then the question whether to go ahead. */
export const IMPLEMENT_QUESTION = "Implement this plan?";
export const IMPLEMENT_YES = "Yes, implement this plan";

export function planFields(item: unknown, status: ToolStatus): ToolCallFields {
  const markdown = text(pick(item, "text"))?.trim() ?? "";
  return {
    kind: "other",
    status,
    title: "Plan",
    summary: {
      label: "Plan",
      ...(markdown ? { document: { markdown } } : {}),
      ...(status === "completed" && markdown
        ? {
            questions: [
              {
                question: IMPLEMENT_QUESTION,
                options: [{ label: IMPLEMENT_YES }, { label: "No, keep planning" }],
                multiSelect: false,
              },
            ],
          }
        : {}),
    },
  };
}

// -------------------------------------------------------------------------------------- mentions

/**
 * A file or directory mentioned with `@`, as a text input of its own after the message: the app-server
 * has no input for file contents. Replayed history shows it as an attachment again.
 */
export function mentionText(kind: "file" | "directory", label: string, body: string): string {
  return `<${kind} path="${label}">\n${body}${body.endsWith("\n") ? "" : "\n"}</${kind}>`;
}

/** Reads back a text input made by `mentionText`. */
export function parseMention(value: string): { kind: "file" | "directory"; label: string; lines: number } | undefined {
  const match = /^<(file|directory) path="([^"]*)">\n([\s\S]*)<\/\1>$/u.exec(value);
  if (!match) return undefined;
  const body = match[3] ?? "";
  return {
    kind: match[1] === "directory" ? "directory" : "file",
    label: match[2] ?? "",
    lines: body.split("\n").length - (body.endsWith("\n") ? 1 : 0),
  };
}

// ----------------------------------------------------------------------------------------- plans

export function planEntries(plan: unknown): PlanEntry[] {
  return list(plan).flatMap((step): PlanEntry[] => {
    const content = text(pick(step, "step"));
    if (!content) return [];
    const status = pick(step, "status");
    return [
      { content, status: status === "completed" ? "completed" : status === "inProgress" ? "in_progress" : "pending" },
    ];
  });
}

// ----------------------------------------------------------------------------------------- turns

export function stopReasonOf(status: unknown): StopReason {
  return status === "interrupted" ? "cancelled" : "end_turn";
}

/** The text of a `TurnError`: its message and the details Codex adds. */
export function turnErrorText(error: unknown): string {
  const message = text(pick(error, "message")) ?? "the turn failed";
  const details = text(pick(error, "additionalDetails"));
  return details && !message.includes(details) ? `${message} (${details})` : message;
}

// -------------------------------------------------------------------------------- models and modes

export interface CodexModel {
  id: string;
  displayName: string;
  description?: string;
  hidden: boolean;
  isDefault: boolean;
  efforts: { value: string; description?: string }[];
  defaultEffort?: string;
  images: boolean;
}

export function parseModels(data: unknown): CodexModel[] {
  return list(data).flatMap((entry): CodexModel[] => {
    const id = text(pick(entry, "id")) ?? text(pick(entry, "model"));
    if (!id) return [];
    const description = text(pick(entry, "description"));
    const defaultEffort = text(pick(entry, "defaultReasoningEffort"));
    return [
      {
        id,
        displayName: text(pick(entry, "displayName")) ?? id,
        ...(description ? { description } : {}),
        hidden: pick(entry, "hidden") === true,
        isDefault: pick(entry, "isDefault") === true,
        efforts: list(pick(entry, "supportedReasoningEfforts")).flatMap((option) => {
          const value = text(pick(option, "reasoningEffort"));
          const about = text(pick(option, "description"));
          return value ? [{ value, ...(about ? { description: about } : {}) }] : [];
        }),
        ...(defaultEffort ? { defaultEffort } : {}),
        images: list(pick(entry, "inputModalities")).includes("image"),
      },
    ];
  });
}

const EFFORT_NAMES: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

function effortName(value: string): string {
  return EFFORT_NAMES[value] ?? `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

export const MODEL_OPTION = "model";
export const EFFORT_OPTION = "reasoning_effort";

/** The model and reasoning-effort pickers, from the models Codex lists and the thread's choices. */
export function configOptionsFor(
  models: readonly CodexModel[],
  model: string,
  effort: string | undefined,
): ConfigOption[] {
  const shown = models.filter((entry) => !entry.hidden || entry.id === model);
  const current = models.find((entry) => entry.id === model);
  const options: ConfigOption[] = [];
  if (shown.length > 0 || model) {
    const values = shown.map((entry) => ({
      value: entry.id,
      name: entry.displayName,
      ...(entry.description ? { description: entry.description } : {}),
    }));
    if (model && !values.some((value) => value.value === model)) values.unshift({ value: model, name: model });
    options.push({ id: MODEL_OPTION, name: "Model", category: "model", currentValue: model, values });
  }
  if (current && current.efforts.length > 0) {
    options.push({
      id: EFFORT_OPTION,
      name: "Reasoning effort",
      category: "thought_level",
      ...((effort ?? current.defaultEffort) ? { currentValue: effort ?? current.defaultEffort } : {}),
      values: current.efforts.map((entry) => ({
        value: entry.value,
        name: effortName(entry.value),
        ...(entry.description ? { description: entry.description } : {}),
      })),
    });
  }
  return options;
}

/** The permission presets of Codex's own interface, plus plan mode. */
export interface PermissionPreset {
  approvalPolicy: "on-request" | "never";
  /** Who answers requests for more access: the user, or Codex's automatic reviewer. */
  approvalsReviewer: "user" | "auto_review";
  /** The sandbox as Codex's config and managed policy name it. */
  sandboxMode: "read-only" | "workspace-write" | "danger-full-access";
  sandbox: JsonValue;
}

export const READ_ONLY = "read-only";
export const AUTO = "auto";
export const AUTO_REVIEW = "auto-review";
export const PLAN = "plan";
export const FULL_ACCESS = "full-access";

const WORKSPACE_WRITE = {
  type: "workspaceWrite",
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false,
};

export const PRESETS: Readonly<Record<string, PermissionPreset>> = {
  [READ_ONLY]: {
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandboxMode: "read-only",
    sandbox: { type: "readOnly", networkAccess: false },
  },
  [AUTO]: {
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandboxMode: "workspace-write",
    sandbox: WORKSPACE_WRITE,
  },
  [AUTO_REVIEW]: {
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
    sandboxMode: "workspace-write",
    sandbox: WORKSPACE_WRITE,
  },
  [FULL_ACCESS]: {
    approvalPolicy: "never",
    approvalsReviewer: "user",
    sandboxMode: "danger-full-access",
    sandbox: { type: "dangerFullAccess" },
  },
};

const MODE_LIST: readonly SessionMode[] = [
  {
    id: READ_ONLY,
    name: "Read Only",
    description:
      "Codex can read files in the current workspace. Approval is required to edit files or access the internet.",
  },
  {
    id: AUTO,
    name: "Default",
    description:
      "Codex can read and edit files in the current workspace, and run commands. Approval is required to access the internet or edit other files.",
  },
  {
    id: AUTO_REVIEW,
    name: "Approve for me",
    description:
      "As Default, but Codex's automatic reviewer weighs each request for more access and approves or denies it in your place.",
  },
  { id: PLAN, name: "Plan", description: "Codex plans the work and asks before it changes anything." },
  {
    id: FULL_ACCESS,
    name: "Full Access",
    description: "Codex can edit files outside this workspace and access the internet without asking for approval.",
  },
];

/** The preset a thread's sandbox and approvals reviewer correspond to. */
export function presetOf(sandbox: unknown, reviewer?: unknown): string {
  const type = pick(sandbox, "type");
  if (type === "dangerFullAccess") return FULL_ACCESS;
  if (type === "readOnly") return READ_ONLY;
  return reviewer === "auto_review" ? AUTO_REVIEW : AUTO;
}

/**
 * What Codex's managed policy allows (`configRequirements/read`): approval policies, reviewers and
 * sandbox modes. A list left out allows everything.
 */
export interface Requirements {
  approvalPolicies?: readonly unknown[];
  reviewers?: readonly unknown[];
  sandboxModes?: readonly unknown[];
}

export function parseRequirements(response: unknown): Requirements {
  const requirements = pick(response, "requirements");
  const allowed = (key: string) => {
    const value = pick(requirements, key);
    return Array.isArray(value) ? { [key]: value } : {};
  };
  const { allowedApprovalPolicies, allowedApprovalsReviewers, allowedSandboxModes } = {
    ...allowed("allowedApprovalPolicies"),
    ...allowed("allowedApprovalsReviewers"),
    ...allowed("allowedSandboxModes"),
  } as Record<string, unknown[] | undefined>;
  return {
    ...(allowedApprovalPolicies ? { approvalPolicies: allowedApprovalPolicies } : {}),
    ...(allowedApprovalsReviewers ? { reviewers: allowedApprovalsReviewers } : {}),
    ...(allowedSandboxModes ? { sandboxModes: allowedSandboxModes } : {}),
  };
}

function presetAllowed(preset: PermissionPreset, requirements: Requirements): boolean {
  return (
    (requirements.approvalPolicies?.includes(preset.approvalPolicy) ?? true) &&
    (requirements.reviewers?.includes(preset.approvalsReviewer) ?? true) &&
    (requirements.sandboxModes?.includes(preset.sandboxMode) ?? true)
  );
}

/**
 * The modes to cycle through: the presets Codex's managed policy allows, and plan mode. Full access,
 * which asks for nothing, is offered only when the session already runs with it: started with
 * `--dangerously-skip-permissions` or set so in Codex's config.
 */
export function modeList(fullAccess: boolean, requirements: Requirements = {}): SessionMode[] {
  return MODE_LIST.filter((mode) => {
    if (mode.id === FULL_ACCESS && !fullAccess) return false;
    const preset = PRESETS[mode.id];
    return !preset || presetAllowed(preset, requirements);
  });
}

// ---------------------------------------------------------------------------------------- threads

/** Commands ccish carries out with the app-server's own requests, offered in the `/` list. */
export const COMMANDS = [
  { name: "compact", description: "Summarize the conversation to free up context" },
  { name: "review", description: "Review the uncommitted changes, or what the words after it ask" },
];

/** What a thread started or loaded with, from the `thread/start` or `thread/resume` response. */
export interface ThreadState {
  threadId: string;
  model: string;
  effort?: string;
  sandbox: unknown;
  /** The permission preset the sandbox and the approvals reviewer correspond to. */
  preset: string;
  planning: boolean;
  title?: string;
}

export function threadState(response: unknown): ThreadState | undefined {
  const thread = pick(response, "thread");
  const threadId = text(pick(thread, "id"));
  if (!threadId) return undefined;
  const sandbox = pick(response, "sandbox");
  const effort = text(pick(response, "reasoningEffort"));
  const title = text(pick(thread, "name"));
  return {
    threadId,
    model: text(pick(response, "model")) ?? text(pick(thread, "model")) ?? "",
    ...(effort ? { effort } : {}),
    sandbox,
    preset: presetOf(sandbox, pick(response, "approvalsReviewer")),
    planning: pick(response, "collaborationMode", "mode") === PLAN,
    ...(title ? { title } : {}),
  };
}

/** The events that announce a thread: the session with its modes and options, its commands, its title. */
export function readyEvents(
  state: ThreadState,
  models: readonly CodexModel[],
  requirements: Requirements = {},
): AgentEvent[] {
  const available = modeList(state.preset === FULL_ACCESS, requirements);
  const events: AgentEvent[] = [
    {
      type: "session_ready",
      sessionId: state.threadId,
      modes: { current: state.planning ? PLAN : state.preset, available },
      config: configOptionsFor(models, state.model, state.effort),
    },
    { type: "commands", commands: COMMANDS },
  ];
  if (state.title) events.push({ type: "session_info", title: state.title });
  return events;
}

/** How a turn ended, from the turn in `turn/completed`. */
export function turnEndEvent(turn: unknown, at: number, usage?: TokenUsage): AgentEvent {
  const status = pick(turn, "status");
  if (status === "failed") return { type: "turn_failed", message: turnErrorText(pick(turn, "error")), at };
  return { type: "turn_ended", stopReason: stopReasonOf(status), at, ...(usage ? { usage } : {}) };
}
