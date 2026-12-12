import type { AgentProfile } from "../../agents/types.ts";
import type { AgentEvent } from "../../core/events.ts";
import { pick } from "../../core/json.ts";
import { placeEventDiffs } from "../diff-context.ts";
import { mapSessionUpdate, permissionOptions, toolFields } from "./mapping.ts";

export interface EventPipeline {
  /** A `session/update` payload, with the notification's `_meta` when it has one. */
  update(update: unknown, meta?: unknown): void;
  /** A `session/request_permission` request. */
  permission(requestId: string, params: { toolCall: unknown; options: unknown }): void;
  /** A session started or loaded; the response's `_meta` rides along for the normalizer. */
  ready(event: Extract<AgentEvent, { type: "session_ready" }>): void;
}

/** ACP messages → schema mapping → the agent's normalizer → diff placement → `emit`. */
export function createEventPipeline(
  profile: AgentProfile,
  cwd: string,
  readFile: (path: string) => string | undefined,
  emit: (event: AgentEvent) => void,
): EventPipeline {
  const normalize = profile.createNormalizer?.({ cwd }) ?? ((event: AgentEvent) => [event]);
  const send = (event: AgentEvent) => {
    for (const normalized of normalize(event)) emit(placeEventDiffs(normalized, readFile));
  };
  return {
    update(update, meta) {
      // The agent's extension data may sit on the notification or on the update; normalizers see both.
      const own = pick(update, "_meta");
      const combined =
        meta !== undefined || own !== undefined
          ? { ...(typeof meta === "object" && meta ? meta : {}), ...(typeof own === "object" && own ? own : {}) }
          : undefined;
      for (const event of mapSessionUpdate(update)) {
        const withMeta =
          combined !== undefined &&
          (event.type === "message_chunk" ||
            event.type === "thought_chunk" ||
            event.type === "tool_call" ||
            event.type === "tool_call_update")
            ? { ...event, meta: combined }
            : event;
        send(withMeta);
      }
    },
    ready(event) {
      send(event);
    },
    permission(requestId, params) {
      const toolCallId = pick(params.toolCall, "toolCallId");
      send({
        type: "permission_request",
        requestId,
        options: permissionOptions(params.options),
        ...(typeof toolCallId === "string" ? { toolCallId } : {}),
        tool: toolFields(params.toolCall),
      });
    },
  };
}
