import { readFileSync } from "node:fs";
import { WORKSPACE_FILES } from "../../scripts/capture-claude/workspace.ts";
import type { AgentProfile } from "../agents/types.ts";
import type { AgentEvent, PermissionOptionKind, StopReason } from "../core/events.ts";
import { pick } from "../core/json.ts";
import { initialTranscript, reduce, type Transcript } from "../core/transcript.ts";
import { configOptions, permissionOptions, sessionModes } from "../drivers/acp/mapping.ts";
import { createEventPipeline } from "../drivers/acp/pipeline.ts";

/** Path the recorder substitutes for the capture workspace. */
export const FIXTURE_CWD = "/workspace";

interface Entry {
  t: number;
  dir: "out" | "in" | "note";
  msg: Record<string, unknown>;
}

/** Where this project's recorded sessions live, one directory per agent. */
const FIXTURES = new URL("../../fixtures/", import.meta.url);

export function readFixture(agentId: string, name: string, fixtures: URL = FIXTURES): Entry[] {
  const url = new URL(`${agentId}/${name}.ndjson`, fixtures);
  return readFileSync(url, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Entry);
}

function workspaceFile(path: string): string | undefined {
  const prefix = `${FIXTURE_CWD}/`;
  return path.startsWith(prefix) ? WORKSPACE_FILES[path.slice(prefix.length)] : undefined;
}

/**
 * Feeds a recorded session through the same pipeline the live session uses. `fixtures` is the
 * directory holding one directory of recordings per agent; this project's own by default.
 */
export function replay(
  profile: AgentProfile,
  name: string,
  fixtures: URL = FIXTURES,
): { events: AgentEvent[]; transcript: Transcript } {
  const events: AgentEvent[] = [];
  const pipeline = createEventPipeline(profile, FIXTURE_CWD, workspaceFile, (event) => events.push(event));
  const requests = new Map<unknown, string>();
  const steers = new Map<unknown, string>();
  const permissionKinds = new Map<string, Map<string, PermissionOptionKind>>();
  const steer = profile.extensions?.steer;

  for (const { t, dir, msg } of readFixture(profile.id, name, fixtures)) {
    if (dir === "note") continue;
    const method = typeof msg.method === "string" ? msg.method : undefined;
    if (dir === "out" && method && msg.id !== undefined) {
      requests.set(msg.id, method);
      if (method === "session/prompt") {
        const prompt = pick(msg.params, "prompt");
        const text = Array.isArray(prompt) ? String(pick(prompt[0], "text") ?? "") : "";
        events.push({ type: "turn_started", prompt: text, at: t });
      }
      if (method === "session/load") events.push({ type: "history_started" });
      if (method === steer?.method) {
        const prompt = pick(msg.params, "prompt");
        steers.set(msg.id, Array.isArray(prompt) ? String(pick(prompt[0], "text") ?? "") : "");
      }
      continue;
    }
    if (dir === "out" && method === "session/cancel") {
      events.push({ type: "cancel_requested" });
      continue;
    }
    if (dir === "out" && !method && msg.id !== undefined) {
      const requestId = String(msg.id);
      const outcome = pick(msg.result, "outcome");
      const optionId = pick(outcome, "optionId");
      const kind = typeof optionId === "string" ? permissionKinds.get(requestId)?.get(optionId) : undefined;
      events.push({ type: "permission_resolved", requestId, kind: kind ?? "cancelled" });
      continue;
    }
    if (dir === "in" && method === "session/update") {
      pipeline.update(pick(msg.params, "update"), pick(msg.params, "_meta"));
      continue;
    }
    if (dir === "in" && method === "session/request_permission") {
      const requestId = String(msg.id);
      const params = msg.params as { toolCall: unknown; options: unknown };
      permissionKinds.set(requestId, new Map(permissionOptions(params.options).map((o) => [o.id, o.kind])));
      pipeline.permission(requestId, params);
      continue;
    }
    if (dir === "in" && !method && msg.id !== undefined) {
      const request = requests.get(msg.id);
      if (request === "session/new" || request === "session/load") {
        const sessionId = pick(msg.result, "sessionId");
        const modes = sessionModes(pick(msg.result, "modes"));
        const meta = pick(msg.result, "_meta");
        pipeline.ready({
          type: "session_ready",
          sessionId: typeof sessionId === "string" ? sessionId : "",
          ...(modes ? { modes } : {}),
          config: configOptions(pick(msg.result, "configOptions")),
          ...(meta !== undefined ? { meta } : {}),
        });
        if (request === "session/load") events.push({ type: "history_ended" });
      }
      if (request === "session/prompt") {
        const reason = pick(msg.result, "stopReason");
        events.push({ type: "turn_ended", stopReason: (reason as StopReason) ?? "end_turn", at: t });
      }
      // As the session does: a message the agent took into its turn joins the transcript.
      const steered = steers.get(msg.id);
      if (steered !== undefined && steer?.accepted(msg.result))
        events.push({ type: "prompt_steered", prompt: steered });
    }
  }
  return { events, transcript: events.reduce(reduce, initialTranscript()) };
}
