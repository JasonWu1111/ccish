import { fileURLToPath } from "node:url";
import type {
  AgentEvent,
  AvailableCommand,
  ConfigOption,
  ConfigValue,
  PermissionOption,
  PermissionOptionKind,
  PlanEntry,
  SessionMode,
  ToolCallFields,
  ToolContent,
  ToolKind,
  ToolLocation,
  ToolStatus,
} from "../../core/events.ts";
import { isRecord, pick } from "../../core/json.ts";
import type { Attachment } from "../../core/prompt.ts";

const TOOL_KINDS = new Set<ToolKind>([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
]);
const TOOL_STATUSES = new Set<ToolStatus>(["pending", "in_progress", "completed", "failed"]);
const PERMISSION_KINDS = new Set<PermissionOptionKind>(["allow_once", "allow_always", "reject_once", "reject_always"]);

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** What a user message carries besides its text: an image or a file, as replayed session history shows it. */
function contentAttachment(block: unknown): Attachment | undefined {
  const type = pick(block, "type");
  if (type === "image") return { kind: "image", label: "[Image]" };
  const uri =
    type === "resource_link"
      ? str(pick(block, "uri"))
      : type === "resource"
        ? str(pick(block, "resource", "uri"))
        : undefined;
  if (!uri) return undefined;
  let label = uri;
  if (uri.startsWith("file://")) {
    try {
      label = fileURLToPath(uri);
    } catch {
      // Not a local path; show the URI.
    }
  }
  return { kind: label.endsWith("/") ? "directory" : "file", label };
}

/** Text of an ACP content block; non-text blocks become a short placeholder. */
export function contentBlockText(block: unknown): string {
  const type = pick(block, "type");
  if (type === "text") return str(pick(block, "text")) ?? "";
  if (type === "image") return "[image]";
  if (type === "audio") return "[audio]";
  if (type === "resource_link") return str(pick(block, "name")) ?? str(pick(block, "uri")) ?? "";
  if (type === "resource") return str(pick(block, "resource", "uri")) ?? "";
  return "";
}

function toolContent(value: unknown): ToolContent[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry): ToolContent[] => {
    const type = pick(entry, "type");
    if (type === "content") {
      const text = contentBlockText(pick(entry, "content"));
      return text ? [{ type: "text", text }] : [];
    }
    if (type === "diff") {
      const path = str(pick(entry, "path"));
      const newText = str(pick(entry, "newText"));
      if (path === undefined || newText === undefined) return [];
      return [{ type: "diff", path, newText, oldText: str(pick(entry, "oldText")) ?? null }];
    }
    if (type === "terminal") {
      const terminalId = str(pick(entry, "terminalId"));
      return terminalId ? [{ type: "terminal", terminalId }] : [];
    }
    return [];
  });
}

function locations(value: unknown): ToolLocation[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry): ToolLocation[] => {
    const path = str(pick(entry, "path"));
    if (!path) return [];
    const line = pick(entry, "line");
    return [typeof line === "number" ? { path, line } : { path }];
  });
}

/** ACP `ToolCall` / `ToolCallUpdate` fields; absent fields stay absent so updates merge. */
export function toolFields(update: unknown): ToolCallFields {
  const fields: ToolCallFields = {};
  const title = str(pick(update, "title"));
  const kind = pick(update, "kind");
  const status = pick(update, "status");
  const content = toolContent(pick(update, "content"));
  const locs = locations(pick(update, "locations"));
  if (title !== undefined) fields.title = title;
  if (typeof kind === "string" && TOOL_KINDS.has(kind as ToolKind)) fields.kind = kind as ToolKind;
  if (typeof status === "string" && TOOL_STATUSES.has(status as ToolStatus)) fields.status = status as ToolStatus;
  if (content) fields.content = content;
  if (locs) fields.locations = locs;
  if (isRecord(update) && "rawInput" in update) fields.rawInput = update.rawInput;
  if (isRecord(update) && "rawOutput" in update) fields.rawOutput = update.rawOutput;
  return fields;
}

function planEntries(value: unknown): PlanEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): PlanEntry[] => {
    const content = str(pick(entry, "content"));
    const status = pick(entry, "status");
    if (!content) return [];
    return [{ content, status: status === "in_progress" || status === "completed" ? status : "pending" }];
  });
}

function commands(value: unknown): AvailableCommand[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): AvailableCommand[] => {
    const name = str(pick(entry, "name"));
    if (!name) return [];
    const description = str(pick(entry, "description"));
    return [description ? { name, description } : { name }];
  });
}

export function configOptions(value: unknown): ConfigOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): ConfigOption[] => {
    const id = str(pick(entry, "id"));
    if (!id) return [];
    const values = Array.isArray(pick(entry, "options"))
      ? (pick(entry, "options") as unknown[]).flatMap((option): ConfigValue[] => {
          const value = str(pick(option, "value"));
          if (!value) return [];
          const description = str(pick(option, "description"));
          const meta = pick(option, "_meta");
          return [
            {
              value,
              name: str(pick(option, "name")) ?? value,
              ...(description ? { description } : {}),
              ...(isRecord(meta) ? { meta } : {}),
            },
          ];
        })
      : [];
    const category = str(pick(entry, "category"));
    const currentValue = str(pick(entry, "currentValue"));
    return [
      {
        id,
        name: str(pick(entry, "name")) ?? id,
        values,
        ...(category ? { category } : {}),
        ...(currentValue ? { currentValue } : {}),
      },
    ];
  });
}

export function sessionModes(value: unknown): { current: string; available: SessionMode[] } | undefined {
  const current = str(pick(value, "currentModeId"));
  const available = pick(value, "availableModes");
  if (!current || !Array.isArray(available)) return undefined;
  return {
    current,
    available: available.flatMap((mode): SessionMode[] => {
      const id = str(pick(mode, "id"));
      if (!id) return [];
      const description = str(pick(mode, "description"));
      return [{ id, name: str(pick(mode, "name")) ?? id, ...(description ? { description } : {}) }];
    }),
  };
}

export function permissionOptions(value: unknown): PermissionOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): PermissionOption[] => {
    const id = str(pick(entry, "optionId"));
    const kind = pick(entry, "kind");
    if (!id || typeof kind !== "string" || !PERMISSION_KINDS.has(kind as PermissionOptionKind)) return [];
    return [{ id, name: str(pick(entry, "name")) ?? id, kind: kind as PermissionOptionKind }];
  });
}

/** Maps one ACP `session/update` payload to normalized events; unknown kinds map to nothing. */
export function mapSessionUpdate(update: unknown): AgentEvent[] {
  const kind = pick(update, "sessionUpdate");
  switch (kind) {
    case "agent_message_chunk":
    case "user_message_chunk": {
      const attachment = kind === "user_message_chunk" ? contentAttachment(pick(update, "content")) : undefined;
      if (attachment) return [{ type: "message_chunk", role: "user", text: "", attachment }];
      const text = contentBlockText(pick(update, "content"));
      return text ? [{ type: "message_chunk", role: kind === "user_message_chunk" ? "user" : "assistant", text }] : [];
    }
    case "agent_thought_chunk": {
      const text = contentBlockText(pick(update, "content"));
      return text ? [{ type: "thought_chunk", text }] : [];
    }
    case "tool_call":
    case "tool_call_update": {
      const id = str(pick(update, "toolCallId"));
      return id ? [{ type: kind, id, fields: toolFields(update) }] : [];
    }
    case "plan":
      return [{ type: "plan", entries: planEntries(pick(update, "entries")) }];
    case "available_commands_update":
      return [{ type: "commands", commands: commands(pick(update, "availableCommands")) }];
    case "current_mode_update": {
      const current = str(pick(update, "currentModeId"));
      return current ? [{ type: "mode", current }] : [];
    }
    case "config_option_update":
      return [{ type: "config", options: configOptions(pick(update, "configOptions")) }];
    case "session_info_update": {
      const title = str(pick(update, "title"));
      return title !== undefined ? [{ type: "session_info", title }] : [];
    }
    case "usage_update": {
      const used = pick(update, "used");
      const size = pick(update, "size");
      return typeof used === "number" && typeof size === "number" ? [{ type: "usage", used, size }] : [];
    }
    default:
      return [];
  }
}
