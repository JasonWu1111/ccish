import type {
  AgentEvent,
  AvailableCommand,
  ConfigOption,
  PermissionOption,
  PlanEntry,
  SessionMode,
  StopReason,
  ToolCallFields,
  ToolContent,
  ToolKind,
  ToolLocation,
  ToolStatus,
  ToolSummary,
} from "./events.ts";
import type { Attachment } from "./prompt.ts";

export interface ToolItem {
  kind: "tool";
  id: string;
  title: string;
  toolKind: ToolKind;
  status: ToolStatus;
  content: ToolContent[];
  locations: ToolLocation[];
  rawInput?: unknown;
  summary?: ToolSummary;
  /** The user declined the permission request for this call. */
  rejected: boolean;
  /** The turn ended while this call was still open. */
  interrupted: boolean;
  /** A command the agent left running while it went on; a turn ending does not stop it. */
  background?: boolean;
}

export type Item =
  | UserItem
  | { kind: "assistant"; id: string; text: string }
  | { kind: "thought"; id: string; text: string }
  | ToolItem
  | {
      kind: "turn_end";
      id: string;
      stopReason: StopReason;
      elapsedMs: number;
      at: number;
      /** Background commands still running when the turn ended. */
      background?: number;
    }
  /** A subagent finished; the agent reports this for subagents it started in the background. */
  | { kind: "subagent_done"; id: string; name: string; failed: boolean }
  /** A background command finished, after the agent had moved on. */
  | { kind: "background_done"; id: string; toolCallId: string; exitCode?: number; failed: boolean }
  | { kind: "expanded"; id: string; toolCallId: string }
  | { kind: "local_command"; id: string; command: string; output: string; tone: "info" | "error" }
  | ShellItem
  | { kind: "notice"; id: string; tone: "info" | "warning" | "error"; text: string };

export interface UserItem {
  kind: "user";
  id: string;
  text: string;
  /** Images and files sent with the message. */
  attachments?: Attachment[];
  /** Sent while the agent was working and taken into its running turn. */
  steered?: boolean;
}

/** A command the user ran in shell mode; `output` interleaves stdout and stderr as they arrived. */
export interface ShellItem {
  kind: "shell";
  id: string;
  command: string;
  status: "running" | "done" | "interrupted";
  output: string;
  exitCode?: number;
}

export interface PendingPermission {
  requestId: string;
  toolCallId?: string;
  options: PermissionOption[];
}

export interface TurnState {
  active: boolean;
  startedAt?: number;
  /** The agent has sent something for this turn, so a cancel can be delivered. */
  acknowledged: boolean;
  cancelRequested: boolean;
  /** The latest output of the turn is reasoning rather than a reply. */
  thinking: boolean;
  /** Characters of reply and reasoning streamed this turn. */
  outputChars: number;
}

export interface Transcript {
  sessionId?: string;
  /** The session's title as the agent reports it. */
  title?: string;
  /** The name the user gave the session, shown on the input box's top rule. */
  name?: string;
  items: Item[];
  turn: TurnState;
  /** The latest plan of the active turn. */
  plan?: PlanEntry[];
  permission?: PendingPermission;
  /** Questions the running turn waits on, answered on the question card. */
  asking?: { requestId: string; toolCallId: string };
  modes?: { current: string; available: SessionMode[] };
  config: ConfigOption[];
  commands: AvailableCommand[];
  usage?: { used: number; size: number };
  replaying: boolean;
  exited?: string;
  nextId: number;
  /** Counts the times another session took over; the screen is redrawn when it changes. */
  generation: number;
  /** The user's plan with the agent's provider, shown at the top of the transcript. */
  subscription?: string;
}

const IDLE_TURN: TurnState = {
  active: false,
  acknowledged: false,
  cancelRequested: false,
  thinking: false,
  outputChars: 0,
};

export function initialTranscript(): Transcript {
  return { items: [], turn: IDLE_TURN, config: [], commands: [], replaying: false, nextId: 1, generation: 0 };
}

function withId(state: Transcript, prefix: string): [string, number] {
  return [`${prefix}-${state.nextId}`, state.nextId + 1];
}

function appendText(state: Transcript, kind: "user" | "assistant" | "thought", text: string): Transcript {
  const last = state.items.at(-1);
  if (last && last.kind === kind) {
    const items = state.items.slice(0, -1);
    items.push({ ...last, text: last.text + text });
    return { ...state, items };
  }
  const [id, nextId] = withId(state, kind);
  return { ...state, items: [...state.items, { kind, id, text }], nextId };
}

/** Adds an image or file to the user message being replayed, or starts one. */
function attach(state: Transcript, attachment: Attachment): Transcript {
  const last = state.items.at(-1);
  if (last?.kind === "user") {
    const items = state.items.slice(0, -1);
    items.push({ ...last, attachments: [...(last.attachments ?? []), attachment] });
    return { ...state, items };
  }
  const [id, nextId] = withId(state, "user");
  return { ...state, items: [...state.items, { kind: "user", id, text: "", attachments: [attachment] }], nextId };
}

function mergeTool(item: ToolItem | undefined, id: string, fields: ToolCallFields): ToolItem {
  const base: ToolItem = item ?? {
    kind: "tool",
    id,
    title: "",
    toolKind: "other",
    status: "pending",
    content: [],
    locations: [],
    rejected: false,
    interrupted: false,
  };
  return {
    ...base,
    ...(fields.title !== undefined ? { title: fields.title } : {}),
    ...(fields.kind !== undefined ? { toolKind: fields.kind } : {}),
    ...(fields.status !== undefined ? { status: fields.status } : {}),
    ...(fields.content !== undefined ? { content: fields.content } : {}),
    ...(fields.locations !== undefined ? { locations: fields.locations } : {}),
    ...(fields.rawInput !== undefined ? { rawInput: fields.rawInput } : {}),
    ...(fields.summary !== undefined ? { summary: fields.summary } : {}),
  };
}

function upsertTool(state: Transcript, id: string, fields: ToolCallFields): Transcript {
  const index = state.items.findIndex((item) => item.kind === "tool" && item.id === id);
  if (index === -1) return { ...state, items: [...state.items, mergeTool(undefined, id, fields)] };
  const items = state.items.slice();
  const before = items[index] as ToolItem;
  const after = mergeTool(before, id, fields);
  items[index] = after;
  const running = (tool: ToolItem) => tool.status === "pending" || tool.status === "in_progress";
  const finished = before.background === true && running(before) && !running(after);
  if (!finished) return { ...state, items };
  // The agent moved on long ago, so the end of a background command gets its own line.
  const [doneId, nextId] = withId(state, "background");
  const done: Item = {
    kind: "background_done",
    id: doneId,
    toolCallId: id,
    failed: after.status === "failed",
    ...(after.summary?.exitCode !== undefined ? { exitCode: after.summary.exitCode } : {}),
  };
  return { ...state, items: [...items, done], nextId };
}

/**
 * A command still running when the agent streams more text has been left running in the background
 * (agy, for example, stops waiting after `WaitMsBeforeAsync`). Calls started alongside it do not count:
 * agents also run several calls at once.
 */
function markBackground(state: Transcript, activeToolId?: string): Transcript {
  if (!state.turn.active) return state;
  const awaiting = state.permission?.toolCallId;
  let changed = false;
  const items = state.items.map((item) => {
    if (
      item.kind !== "tool" ||
      item.toolKind !== "execute" ||
      item.status !== "in_progress" ||
      item.background ||
      item.id === activeToolId ||
      item.id === awaiting
    ) {
      return item;
    }
    changed = true;
    return { ...item, background: true };
  });
  return changed ? { ...state, items } : state;
}

function updateTool(state: Transcript, id: string | undefined, change: (item: ToolItem) => ToolItem): Transcript {
  if (!id) return state;
  return {
    ...state,
    items: state.items.map((item) => (item.kind === "tool" && item.id === id ? change(item) : item)),
  };
}

/** Closes everything a finished turn left open. */
function isOpen(item: Item): item is ToolItem {
  return item.kind === "tool" && (item.status === "pending" || item.status === "in_progress");
}

/** Background commands still running. */
export function runningInBackground(state: Transcript): ToolItem[] {
  return state.items.filter((item): item is ToolItem => isOpen(item) && item.background === true);
}

/**
 * Ends the turn: open calls are marked interrupted, except background commands, which keep running
 * unless the agent itself is gone.
 */
function settle(state: Transcript, agentGone = false): Transcript {
  const items = state.items.map((item) =>
    isOpen(item) && (agentGone || !item.background) ? { ...item, status: "failed" as const, interrupted: true } : item,
  );
  const { permission: _permission, plan: _plan, asking: _asking, ...rest } = state;
  return { ...rest, items, turn: IDLE_TURN };
}

function acknowledge(state: Transcript): Transcript {
  return state.turn.active && !state.turn.acknowledged
    ? { ...state, turn: { ...state.turn, acknowledged: true } }
    : state;
}

function streamed(state: Transcript, chars: number, thinking: boolean): Transcript {
  if (!state.turn.active) return state;
  return { ...state, turn: { ...state.turn, thinking, outputChars: state.turn.outputChars + chars } };
}

export function reduce(state: Transcript, event: AgentEvent): Transcript {
  switch (event.type) {
    case "session_ready":
      return {
        ...state,
        sessionId: event.sessionId,
        ...(event.modes ? { modes: event.modes } : {}),
        ...(event.config ? { config: event.config } : {}),
        ...(event.subscription ? { subscription: event.subscription } : {}),
      };
    case "message_chunk": {
      if (event.attachment) return attach(acknowledge(state), event.attachment);
      const base = event.role === "assistant" && event.text.trim() ? markBackground(state) : state;
      const next = appendText(acknowledge(base), event.role, event.text);
      return event.role === "assistant" ? streamed(next, event.text.length, false) : next;
    }
    case "thought_chunk": {
      const base = event.text.trim() ? markBackground(state) : state;
      return streamed(appendText(acknowledge(base), "thought", event.text), event.text.length, true);
    }
    case "subagent_finished": {
      const [id, nextId] = withId(state, "subagent");
      const item: Item = { kind: "subagent_done", id, name: event.name, failed: event.failed };
      return { ...state, items: [...state.items, item], nextId };
    }
    case "tool_call":
      return upsertTool(acknowledge(state), event.id, event.fields);
    case "tool_call_update":
      return upsertTool(acknowledge(state), event.id, event.fields);
    case "plan":
      return { ...acknowledge(state), plan: event.entries };
    case "commands":
      return { ...state, commands: event.commands };
    case "mode":
      return state.modes ? { ...state, modes: { ...state.modes, current: event.current } } : state;
    case "config":
      return { ...state, config: event.options };
    case "config_value":
      return {
        ...state,
        config: state.config.map((option) =>
          option.id === event.id ? { ...option, currentValue: event.value } : option,
        ),
      };
    case "session_info":
      return event.title !== undefined ? { ...state, title: event.title } : state;
    case "session_named":
      return { ...state, name: event.name };
    case "usage":
      return { ...state, usage: { used: event.used, size: event.size } };
    case "permission_request": {
      const withTool =
        event.toolCallId !== undefined
          ? upsertTool(state, event.toolCallId, { status: "pending", ...(event.tool ?? {}) })
          : state;
      return {
        ...acknowledge(withTool),
        permission: {
          requestId: event.requestId,
          options: event.options,
          ...(event.toolCallId !== undefined ? { toolCallId: event.toolCallId } : {}),
        },
      };
    }
    case "permission_resolved": {
      if (state.permission?.requestId !== event.requestId) return state;
      const declined = event.kind === "cancelled" || event.kind === "reject_once" || event.kind === "reject_always";
      const { permission, ...rest } = state;
      return declined
        ? updateTool(rest, permission.toolCallId, (item) => ({ ...item, rejected: true, status: "failed" }))
        : rest;
    }
    case "question_request":
      return { ...acknowledge(state), asking: { requestId: event.requestId, toolCallId: event.toolCallId } };
    case "question_resolved": {
      if (state.asking?.requestId !== event.requestId) return state;
      const { asking: _asking, ...rest } = state;
      return rest;
    }
    case "session_switched":
      // Ids keep counting so items of the new session never share a key with what was shown before.
      return { ...initialTranscript(), nextId: state.nextId, generation: state.generation + 1 };
    case "history_started":
      return { ...state, replaying: true };
    case "history_ended":
      return { ...state, replaying: false };
    case "turn_started": {
      const [id, nextId] = withId(state, "user");
      const { plan: _plan, ...rest } = state;
      return {
        ...rest,
        items: [
          ...state.items,
          { kind: "user", id, text: event.prompt, ...(event.attachments ? { attachments: event.attachments } : {}) },
        ],
        nextId,
        turn: { ...IDLE_TURN, active: true, startedAt: event.at },
      };
    }
    case "prompt_steered": {
      const [id, nextId] = withId(state, "user");
      const item: UserItem = {
        kind: "user",
        id,
        text: event.prompt,
        steered: true,
        ...(event.attachments ? { attachments: event.attachments } : {}),
      };
      return { ...state, items: [...state.items, item], nextId };
    }
    case "local_command": {
      const [id, nextId] = withId(state, "local");
      const item = {
        kind: "local_command" as const,
        id,
        command: event.command,
        output: event.output,
        tone: event.tone,
      };
      return { ...state, items: [...state.items, item], nextId };
    }
    case "shell_started": {
      const [id, nextId] = withId(state, "shell");
      const item: ShellItem = { kind: "shell", id, command: event.command, status: "running", output: "" };
      return { ...state, items: [...state.items, item], nextId };
    }
    case "shell_finished": {
      const index = state.items.findLastIndex((item) => item.kind === "shell" && item.status === "running");
      const running = state.items[index];
      if (running?.kind !== "shell") return state;
      const items = state.items.slice();
      items[index] = {
        ...running,
        status: event.interrupted ? "interrupted" : "done",
        output: event.output,
        exitCode: event.exitCode,
      };
      return { ...state, items };
    }
    case "expand_requested": {
      const [id, nextId] = withId(state, "expanded");
      return { ...state, items: [...state.items, { kind: "expanded", id, toolCallId: event.toolCallId }], nextId };
    }
    case "cancel_requested":
      return state.turn.active ? { ...state, turn: { ...state.turn, cancelRequested: true } } : state;
    case "turn_ended": {
      if (!state.turn.active) return state;
      const elapsedMs = event.at - (state.turn.startedAt ?? event.at);
      const settled = settle(state);
      const [id, nextId] = withId(settled, "turn");
      const background = runningInBackground(settled).length;
      const end: Item = {
        kind: "turn_end",
        id,
        stopReason: event.stopReason,
        elapsedMs,
        at: event.at,
        ...(background > 0 ? { background } : {}),
      };
      return { ...settled, items: [...settled.items, end], nextId };
    }
    case "turn_failed": {
      const settled = settle(state);
      const [id, nextId] = withId(settled, "notice");
      return {
        ...settled,
        items: [...settled.items, { kind: "notice", id, tone: "error", text: event.message }],
        nextId,
      };
    }
    case "agent_exited": {
      const settled = settle(state, true);
      const [id, nextId] = withId(settled, "notice");
      return {
        ...settled,
        exited: event.message,
        items: [...settled.items, { kind: "notice", id, tone: "error", text: event.message }],
        nextId,
      };
    }
    case "notice": {
      const [id, nextId] = withId(state, "notice");
      return { ...state, items: [...state.items, { kind: "notice", id, tone: event.tone, text: event.text }], nextId };
    }
  }
}
