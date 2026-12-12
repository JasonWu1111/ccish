import { readFileSync } from "node:fs";
import { WORKSPACE_FILES } from "../../scripts/capture-claude/workspace.ts";
import type { AgentProfile } from "../agents/types.ts";
import type { AgentEvent, PermissionOptionKind, StopReason } from "../core/events.ts";
import { pick } from "../core/json.ts";
import { initialTranscript, reduce, type Transcript } from "../core/transcript.ts";
import { configOptions, permissionOptions, sessionModes } from "../drivers/acp/mapping.ts";
import { createEventPipeline } from "../drivers/acp/pipeline.ts";
import { answersOfResponse, CodexTranslator, optionOfResponse, type PendingRequest } from "../drivers/codex/events.ts";
import {
  type CodexModel,
  parseModels,
  parseRequirements,
  type Requirements,
  readyEvents,
  type ThreadState,
  threadState,
  turnEndEvent,
} from "../drivers/codex/mapping.ts";
import { placeEventDiffs } from "../drivers/diff-context.ts";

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
  const entries = readFixture(profile.id, name, fixtures);
  const events = profile.protocol === "codex-app-server" ? replayCodex(entries) : replayAcp(profile, entries);
  return { events, transcript: events.reduce(reduce, initialTranscript()) };
}

function replayAcp(profile: AgentProfile, entries: readonly Entry[]): AgentEvent[] {
  const events: AgentEvent[] = [];
  const pipeline = createEventPipeline(profile, FIXTURE_CWD, workspaceFile, (event) => events.push(event));
  const requests = new Map<unknown, string>();
  const steers = new Map<unknown, string>();
  const permissionKinds = new Map<string, Map<string, PermissionOptionKind>>();
  const steer = profile.extensions?.steer;

  for (const { t, dir, msg } of entries) {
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
  return events;
}

/** The text a recorded `turn/start` or `turn/steer` sent. */
function inputText(params: unknown): string {
  const input = pick(params, "input");
  return Array.isArray(input) ? String(pick(input[0], "text") ?? "") : "";
}

/** Requests that start a turn, and the prompt each stands for. */
const TURN_REQUESTS: Record<string, (params: unknown) => string> = {
  "turn/start": inputText,
  "thread/compact/start": () => "/compact",
  "review/start": (params) => {
    const instructions = pick(params, "target", "instructions");
    return typeof instructions === "string" ? `/review ${instructions}` : "/review";
  },
};

/** Feeds a recorded app-server session through the same mapping the Codex driver uses. */
function replayCodex(entries: readonly Entry[]): AgentEvent[] {
  const events: AgentEvent[] = [];
  const emit = (event: AgentEvent) => events.push(placeEventDiffs(event, workspaceFile));
  const translator = new CodexTranslator();
  const requests = new Map<unknown, { method: string; params: unknown }>();
  const pending = new Map<string, PendingRequest>();
  let models: CodexModel[] = [];
  let requirements: Requirements = {};
  let resumed: ThreadState | undefined;
  let turns: unknown[] = [];
  let tokens: number | undefined;
  let tokensBefore: number | undefined;

  const ready = (state: ThreadState) => {
    translator.reset(state.threadId);
    tokens = undefined;
    for (const event of readyEvents(state, models, requirements)) emit(event);
  };

  for (const { t, dir, msg } of entries) {
    if (dir === "note") continue;
    const method = typeof msg.method === "string" ? msg.method : undefined;
    const id = msg.id;
    if (dir === "out" && method) {
      if (id !== undefined) requests.set(id, { method, params: msg.params });
      const prompt = TURN_REQUESTS[method]?.(msg.params);
      if (prompt !== undefined) {
        tokensBefore = tokens;
        emit({ type: "turn_started", prompt, at: t });
      }
      if (method === "turn/interrupt") emit({ type: "cancel_requested" });
      if (method === "thread/resume") emit({ type: "history_started" });
      continue;
    }
    if (dir === "out" && id !== undefined) {
      // The answer to a request from the app-server.
      const requestId = String(id);
      const request = pending.get(requestId);
      if (!request) continue;
      pending.delete(requestId);
      if (request.questionsResponse) {
        for (const event of translator.questionsClosed(requestId, request, answersOfResponse(request, msg.result)))
          emit(event);
      } else {
        const option = optionOfResponse(msg.result);
        const kind = option === undefined ? undefined : request.kinds.get(option);
        emit({ type: "permission_resolved", requestId, kind: kind ?? "cancelled" });
      }
      continue;
    }
    if (dir !== "in") continue;
    if (method && id !== undefined) {
      const outcome = translator.serverRequest(String(id), method, msg.params);
      if (outcome.pending) pending.set(String(id), outcome.pending);
      for (const event of outcome.events) emit(event);
      continue;
    }
    if (method) {
      const params = msg.params;
      const ours = pick(params, "threadId") === undefined || pick(params, "threadId") === translator.threadId;
      if (ours && method === "turn/completed") {
        const usage = tokens !== undefined ? { total: tokens - (tokensBefore ?? 0) } : undefined;
        emit(turnEndEvent(pick(params, "turn"), t, usage));
        continue;
      }
      if (ours && method === "thread/tokenUsage/updated") {
        const total = pick(params, "tokenUsage", "total", "totalTokens");
        if (typeof total === "number") tokens = total;
      }
      if (ours && method === "serverRequest/resolved") {
        const requestId = String(pick(params, "requestId"));
        const request = pending.get(requestId);
        if (request) {
          pending.delete(requestId);
          if (request.questionsResponse)
            for (const event of translator.questionsClosed(requestId, request, undefined)) emit(event);
          else emit({ type: "permission_resolved", requestId, kind: "cancelled" });
        }
        continue;
      }
      for (const event of translator.notification(method, params)) emit(event);
      continue;
    }
    // A response to one of ccish's requests.
    const request = requests.get(id);
    if (!request) continue;
    const result = msg.result;
    if (request.method === "model/list") models = [...models, ...parseModels(pick(result, "data"))];
    if (request.method === "configRequirements/read") requirements = parseRequirements(result);
    if (request.method === "thread/start") {
      const state = threadState(result);
      if (state) ready(state);
    }
    if (request.method === "thread/resume") {
      resumed = threadState(result);
      turns = [];
    }
    if (request.method === "thread/turns/list") {
      const data = pick(result, "data");
      if (Array.isArray(data)) turns.push(...data);
      if (typeof pick(result, "nextCursor") !== "string" && resumed) {
        ready(resumed);
        for (const event of translator.history(turns)) emit(event);
        emit({ type: "history_ended" });
        resumed = undefined;
      }
    }
    if (request.method === "turn/steer" && msg.error === undefined) {
      emit({ type: "prompt_steered", prompt: inputText(request.params) });
    }
    if (request.method in TURN_REQUESTS && msg.error !== undefined) {
      emit({ type: "turn_failed", message: String(pick(msg.error, "message") ?? "request failed"), at: t });
    }
  }
  return events;
}
