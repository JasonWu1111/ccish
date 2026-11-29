import type { AgentEvent } from "../../core/events.ts";
import { summarizeTool } from "../../core/tool-summary.ts";
import type { Transcript } from "../../core/transcript.ts";

const SENTINEL = "warp://cli-agent";
const PROTOCOL_VERSION = 1;
const RESPONSE_LIMIT = 500;

export type EventObserver = (event: AgentEvent, before: Transcript, after: Transcript) => void;

function sequence(payload: Record<string, unknown>, env: NodeJS.ProcessEnv): string {
  const osc = `\x1b]777;notify;${SENTINEL};${JSON.stringify(payload)}\x07`;
  return env.TMUX ? `\x1bPtmux;${osc.split("\x1b").join("\x1b\x1b")}\x1b\\` : osc;
}

function lastReply(transcript: Transcript): string | undefined {
  const reply = transcript.items.findLast((item) => item.kind === "assistant");
  return reply?.kind === "assistant" ? reply.text.trim().slice(0, RESPONSE_LIMIT) : undefined;
}

/** Reports session status to Warp's CLI agent integration; a no-op outside Warp. */
export function createWarpNotifier(
  options: { agent: string; cwd: string; env: NodeJS.ProcessEnv },
  write: (text: string) => void,
): EventObserver | undefined {
  if (options.env.TERM_PROGRAM !== "WarpTerminal") return undefined;
  const send = (event: string, after: Transcript, fields: Record<string, unknown> = {}) =>
    write(
      sequence(
        {
          v: PROTOCOL_VERSION,
          agent: options.agent,
          event,
          cwd: options.cwd,
          ...(after.sessionId ? { session_id: after.sessionId } : {}),
          ...fields,
        },
        options.env,
      ),
    );
  return (event, before, after) => {
    switch (event.type) {
      case "session_ready":
        send("session_start", after);
        break;
      case "turn_started":
        send("prompt_submit", after, { query: event.prompt });
        break;
      case "permission_request": {
        const tool = after.items.find((item) => item.kind === "tool" && item.id === event.toolCallId);
        const summary = tool?.kind === "tool" ? summarizeTool(tool, options.cwd) : undefined;
        send("permission_request", after, summary ? { tool_name: summary.label, tool_input: summary } : {});
        break;
      }
      case "permission_resolved":
        if (before.permission) send("permission_replied", after);
        break;
      case "tool_call_update": {
        const previous = before.items.find((item) => item.kind === "tool" && item.id === event.id);
        const current = after.items.find((item) => item.kind === "tool" && item.id === event.id);
        if (
          current?.kind === "tool" &&
          current.status === "completed" &&
          previous?.kind === "tool" &&
          previous.status !== "completed"
        ) {
          send("tool_complete", after, { tool_name: summarizeTool(current, options.cwd).label });
        }
        break;
      }
      case "turn_ended": {
        const response = lastReply(after);
        send("stop", after, response ? { response } : {});
        break;
      }
      case "turn_failed":
        send("stop_failure", after, { error_type: event.message.slice(0, 200) });
        break;
      default:
        break;
    }
  };
}
