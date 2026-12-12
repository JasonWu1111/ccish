import type { AgentEvent, PermissionOption, PermissionOptionKind, ToolCallFields } from "../../core/events.ts";
import { isRecord, pick } from "../../core/json.ts";
import type { Answer, Question } from "../../core/question.ts";
import {
  commandApprovalFields,
  commandFields,
  dynamicToolFields,
  fileChangeFields,
  mcpFields,
  parseMention,
  planEntries,
  planFields,
  webSearchFields,
} from "./mapping.ts";

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** A request from the app-server waiting for the user. */
export interface PendingRequest {
  method: string;
  /** Permission option id → its kind; empty for questions. */
  kinds: Map<string, PermissionOptionKind>;
  /** The response for a permission option, or for no option at all (withdrawn). */
  permissionResponse?(optionId: string | undefined): unknown;
  /** The response for answers to questions, or for none (withdrawn). */
  questionsResponse?(answers: readonly Answer[] | undefined): unknown;
  /** The tool call created for questions, closed once they are answered. */
  toolCallId?: string;
  questions?: readonly Question[];
  /** The app-server's id of each question, in order. */
  questionIds?: readonly string[];
}

export interface ServerRequestOutcome {
  events: AgentEvent[];
  pending?: PendingRequest;
  /** An answer given at once, for requests ccish does not put to the user. */
  reply?: { result: unknown } | { error: { code: number; message: string } };
}

/** How an automatic review that did not approve ended, for its notice. */
const REVIEW_ENDS: Record<string, string> = { denied: "denied", timedOut: "timed out" };

/**
 * The automatic reviewer of Approve for me answers requests in the user's place. What it approves goes
 * ahead quietly, as in Claude Code's auto mode; what it denies, or did not decide in time, is noted.
 */
function autoReviewNotice(review: unknown): AgentEvent[] {
  const status = pick(review, "status");
  const end = typeof status === "string" ? REVIEW_ENDS[status] : undefined;
  if (!end) return [];
  const risk = text(pick(review, "riskLevel"));
  const rationale = text(pick(review, "rationale"));
  return [
    {
      type: "notice",
      tone: "warning",
      text: `Auto-review ${end} the request${risk ? ` (risk: ${risk})` : ""}${rationale ? `: ${rationale}` : ""}`,
    },
  ];
}

/** Subagent states that mean it is done with its task. */
const AGENT_ENDED = new Set(["completed", "errored", "interrupted", "shutdown"]);

/** Subagent names are cut to this many characters. */
const AGENT_NAME_WIDTH = 48;

/** Collaboration calls that give a subagent more work. */
const GIVES_WORK = new Set(["sendInput", "sendMessage", "followupTask", "resumeAgent"]);

const COLLAB_LABELS: Record<string, string> = {
  spawnAgent: "Agent",
  sendInput: "Message agent",
  sendMessage: "Message agent",
  followupTask: "Message agent",
  resumeAgent: "Resume agent",
  wait: "Wait",
  closeAgent: "Close agent",
  interruptAgent: "Stop agent",
  listAgents: "List agents",
};

/**
 * Maps the app-server's messages about one thread to normalized events. It keeps what it needs across
 * messages: which messages streamed, the output of running commands, the names of subagents.
 */
export class CodexTranslator {
  threadId: string | undefined;
  /** Items whose text arrived in deltas, so their completed copy is not shown twice. */
  private readonly streamed = new Set<string>();
  /** The latest summary part of each reasoning item. */
  private readonly summaryParts = new Map<string, number>();
  private readonly outputs = new Map<string, string>();
  /** Tool calls already announced; later changes are updates. */
  private readonly tools = new Set<string>();
  /** Subagent thread id → name. */
  private readonly agents = new Map<string, string>();
  /** Subagents working on a task, whose end is still to be reported. */
  private readonly working = new Set<string>();
  /** The item the last streamed text came from, to keep separate messages apart. */
  private lastText: { kind: "assistant" | "thought"; item: string } | undefined;
  private readonly warned = new Set<string>();

  /** Clears what belonged to the previous thread. */
  reset(threadId: string | undefined): void {
    this.threadId = threadId;
    this.streamed.clear();
    this.summaryParts.clear();
    this.outputs.clear();
    this.tools.clear();
    this.agents.clear();
    this.working.clear();
    this.lastText = undefined;
  }

  private chunk(kind: "assistant" | "thought", item: string, value: string): AgentEvent[] {
    if (!value) return [];
    const separate = this.lastText && this.lastText.kind === kind && this.lastText.item !== item;
    this.lastText = { kind, item };
    const body = separate ? `\n\n${value}` : value;
    return kind === "assistant"
      ? [{ type: "message_chunk", role: "assistant", text: body }]
      : [{ type: "thought_chunk", text: body }];
  }

  private tool(id: string, fields: ToolCallFields): AgentEvent[] {
    this.lastText = undefined;
    if (this.tools.has(id)) return [{ type: "tool_call_update", id, fields }];
    this.tools.add(id);
    return [{ type: "tool_call", id, fields }];
  }

  private agentName(threadId: string | undefined): string {
    return (threadId && this.agents.get(threadId)) ?? "agent";
  }

  /**
   * A subagent's name: the nickname Codex gave it, or else the start of the task it was given, as
   * Claude Code names a background agent by its description.
   */
  private spawnedName(item: unknown, receiver: string | undefined): string {
    const known = receiver ? this.agents.get(receiver) : undefined;
    if (known) return known;
    const prompt = text(pick(item, "prompt"))?.trim().split("\n")[0] ?? "";
    const sentence = prompt.split(/(?<=[.!?])\s/u)[0] ?? prompt;
    if (!sentence) return "agent";
    return sentence.length > AGENT_NAME_WIDTH ? `${sentence.slice(0, AGENT_NAME_WIDTH - 1).trimEnd()}…` : sentence;
  }

  /** Subagents whose state a collaboration call reports as ended, announced once each. */
  private finishedAgents(item: unknown): AgentEvent[] {
    const states = pick(item, "agentsStates");
    if (!isRecord(states)) return [];
    return Object.entries(states).flatMap(([threadId, state]): AgentEvent[] => {
      const status = pick(state, "status");
      if (typeof status !== "string" || !AGENT_ENDED.has(status)) return [];
      return this.agentFinished(threadId, status === "errored" || status === "interrupted");
    });
  }

  /**
   * A subagent ended the task it was working on. Codex reports this twice, as an activity item and as
   * the subagent's own thread completing its turn; only the first counts, until it is given more work.
   */
  private agentFinished(threadId: string, failed: boolean): AgentEvent[] {
    if (!this.agents.has(threadId) || !this.working.has(threadId)) return [];
    this.working.delete(threadId);
    return [{ type: "subagent_finished", name: this.agentName(threadId), failed }];
  }

  /**
   * Multi-agent v2 reports subagents as activity items: `started` (shown as a background agent, named
   * by the last part of its path), `interacted` (given more work) and `completed` or `interrupted`.
   */
  private subagentActivity(id: string, item: unknown, phase: "started" | "completed" | "history"): AgentEvent[] {
    const kind = pick(item, "kind");
    const threadId = text(pick(item, "agentThreadId"));
    const path = text(pick(item, "agentPath"))?.split("/").filter(Boolean).at(-1);
    if (threadId && path && !this.agents.has(threadId)) this.agents.set(threadId, path);
    const name = this.agentName(threadId);
    const status = phase === "started" ? "in_progress" : "completed";
    if (kind === "started") {
      if (threadId && phase !== "history") this.working.add(threadId);
      return this.tool(id, {
        kind: "other",
        status,
        title: name,
        summary: { label: "Agent", argument: name, agent: { name } },
      });
    }
    if (phase === "history") return [];
    if (kind === "interacted") {
      if (threadId) this.working.add(threadId);
      return this.tool(id, { kind: "other", status, title: name, summary: { label: "Message agent", argument: name } });
    }
    if ((kind === "completed" || kind === "interrupted") && threadId)
      return this.agentFinished(threadId, kind === "interrupted");
    return [];
  }

  private collabFields(item: unknown): ToolCallFields {
    const tool = text(pick(item, "tool")) ?? "agent";
    const receivers = list(pick(item, "receiverThreadIds")).filter((id): id is string => typeof id === "string");
    const status = pick(item, "status");
    const names = receivers.map((id) => this.agentName(id));
    const prompt = text(pick(item, "prompt"));
    const toolStatus = status === "failed" ? "failed" : status === "inProgress" ? "in_progress" : "completed";
    if (tool === "spawnAgent") {
      const name = this.spawnedName(item, receivers[0]);
      for (const receiver of receivers) {
        if (!this.agents.has(receiver)) this.agents.set(receiver, name);
        this.working.add(receiver);
      }
      return {
        kind: "other",
        status: toolStatus,
        title: name,
        summary: { label: "Agent", argument: name, ...(prompt ? { description: prompt } : {}), agent: { name } },
      };
    }
    // A subagent given more work will report its end again.
    if (GIVES_WORK.has(tool)) for (const receiver of receivers) this.working.add(receiver);
    return {
      kind: "other",
      status: toolStatus,
      title: tool,
      summary: { label: COLLAB_LABELS[tool] ?? tool, ...(names.length > 0 ? { argument: names.join(", ") } : {}) },
    };
  }

  /** One item, as it starts, completes or replays from history. */
  item(item: unknown, phase: "started" | "completed" | "history"): AgentEvent[] {
    const id = text(pick(item, "id"));
    const type = pick(item, "type");
    if (!id) return [];
    const done = phase !== "started";
    switch (type) {
      case "userMessage": {
        // A live turn shows the prompt already; only history needs it.
        if (phase !== "history") return [];
        this.lastText = undefined;
        const events: AgentEvent[] = [];
        let images = 0;
        for (const part of list(pick(item, "content"))) {
          const kind = pick(part, "type");
          const value = text(pick(part, "text"));
          const mention = kind === "text" && value ? parseMention(value) : undefined;
          if (mention) {
            events.push({
              type: "message_chunk",
              role: "user",
              text: "",
              attachment: {
                kind: mention.kind,
                label: mention.label,
                ...(mention.kind === "file" ? { lines: mention.lines } : {}),
              },
            });
          } else if (kind === "text" && value) events.push({ type: "message_chunk", role: "user", text: value });
          else if (kind === "image" || kind === "localImage") {
            images++;
            events.push({
              type: "message_chunk",
              role: "user",
              text: "",
              attachment: { kind: "image", label: `[Image #${images}]` },
            });
          }
        }
        return events;
      }
      case "agentMessage": {
        if (!done || this.streamed.has(id)) return [];
        return this.chunk("assistant", id, text(pick(item, "text")) ?? "");
      }
      case "reasoning": {
        if (!done || this.streamed.has(id)) return [];
        const summary = list(pick(item, "summary")).filter((part): part is string => typeof part === "string");
        const content = list(pick(item, "content")).filter((part): part is string => typeof part === "string");
        return this.chunk("thought", id, (summary.length > 0 ? summary : content).join("\n\n").trim());
      }
      case "commandExecution":
        return this.tool(id, commandFields(item, this.outputs.get(id)));
      case "fileChange":
        return this.tool(id, fileChangeFields(item));
      case "mcpToolCall":
        return this.tool(id, mcpFields(item));
      case "dynamicToolCall":
        return this.tool(id, dynamicToolFields(item));
      case "webSearch":
        return this.tool(id, webSearchFields(item, done ? "completed" : "in_progress"));
      case "imageView": {
        const path = text(pick(item, "path"));
        return this.tool(id, {
          kind: "read",
          status: done ? "completed" : "in_progress",
          title: path ?? "image",
          ...(path ? { locations: [{ path }] } : {}),
        });
      }
      case "collabAgentToolCall": {
        const events = this.tool(id, this.collabFields(item));
        return phase === "history" ? events : [...events, ...this.finishedAgents(item)];
      }
      case "subAgentActivity":
        return this.subagentActivity(id, item, phase);
      case "plan":
        return this.tool(id, planFields(item, done ? "completed" : "in_progress"));
      case "imageGeneration": {
        const saved = text(pick(item, "savedPath"));
        return this.tool(id, {
          kind: "other",
          status: done ? (pick(item, "failure") ? "failed" : "completed") : "in_progress",
          title: "Image",
          summary: { label: "Image", ...(saved ? { argument: saved } : {}) },
        });
      }
      case "sleep": {
        const ms = pick(item, "durationMs");
        return this.tool(id, {
          kind: "other",
          status: done ? "completed" : "in_progress",
          title: "Wait",
          summary: { label: "Wait", ...(typeof ms === "number" ? { argument: `${Math.round(ms / 1000)}s` } : {}) },
        });
      }
      case "contextCompaction":
        if (!done) return [];
        this.lastText = undefined;
        return [{ type: "notice", tone: "info", text: "Context compacted" }];
      case "enteredReviewMode": {
        if (phase === "completed") return [];
        this.lastText = undefined;
        const review = text(pick(item, "review"));
        return [{ type: "notice", tone: "info", text: `Code review started${review ? `: ${review}` : ""}` }];
      }
      case "exitedReviewMode": {
        if (!done) return [];
        return this.chunk("assistant", id, text(pick(item, "review")) ?? "");
      }
      default:
        return [];
    }
  }

  /** Turns of a loaded thread, oldest first, as history. */
  history(turns: readonly unknown[]): AgentEvent[] {
    const events: AgentEvent[] = [];
    for (const turn of turns) {
      for (const item of list(pick(turn, "items"))) events.push(...this.item(item, "history"));
      // An interrupted turn keeps its prompt apart from the next one.
      if (pick(turn, "status") === "interrupted") events.push({ type: "notice", tone: "info", text: "Interrupted" });
      this.lastText = undefined;
    }
    return events;
  }

  /**
   * A notification from the app-server, as events. Turn starts and ends are the session's business;
   * notifications about other threads are dropped, except the start of this thread's subagents.
   */
  notification(method: string, params: unknown): AgentEvent[] {
    if (method === "thread/started") {
      const thread = pick(params, "thread");
      const id = text(pick(thread, "id"));
      if (id && this.threadId && pick(thread, "parentThreadId") === this.threadId) {
        this.agents.set(id, text(pick(thread, "agentNickname")) ?? text(pick(thread, "agentRole")) ?? "agent");
      }
      return [];
    }
    if (method === "configWarning") return this.warning(text(pick(params, "summary")));
    const threadId = pick(params, "threadId");
    if (typeof threadId === "string" && threadId !== this.threadId) {
      // A subagent's own thread ending its turn has finished the task it was given.
      if (method !== "turn/completed") return [];
      return this.agentFinished(threadId, pick(params, "turn", "status") === "failed");
    }
    switch (method) {
      case "item/started":
        return this.item(pick(params, "item"), "started");
      case "item/completed":
        return this.item(pick(params, "item"), "completed");
      case "item/agentMessage/delta": {
        const id = text(pick(params, "itemId"));
        if (!id) return [];
        this.streamed.add(id);
        return this.chunk("assistant", id, String(pick(params, "delta") ?? ""));
      }
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta": {
        const id = text(pick(params, "itemId"));
        if (!id) return [];
        this.streamed.add(id);
        const index = pick(params, "summaryIndex");
        const delta = String(pick(params, "delta") ?? "");
        if (typeof index === "number") {
          const last = this.summaryParts.get(id);
          this.summaryParts.set(id, index);
          // A new part of a reasoning summary starts a new paragraph.
          if (last !== undefined && index !== last) return this.chunk("thought", id, `\n\n${delta}`);
        }
        return this.chunk("thought", id, delta);
      }
      case "item/commandExecution/outputDelta": {
        const id = text(pick(params, "itemId"));
        if (!id || !this.tools.has(id)) return [];
        const output = (this.outputs.get(id) ?? "") + String(pick(params, "delta") ?? "");
        this.outputs.set(id, output);
        const trimmed = output.replace(/\n+$/u, "");
        return [
          { type: "tool_call_update", id, fields: { content: trimmed ? [{ type: "text", text: trimmed }] : [] } },
        ];
      }
      case "item/fileChange/patchUpdated": {
        const id = text(pick(params, "itemId"));
        if (!id) return [];
        return this.tool(id, { ...fileChangeFields({ changes: pick(params, "changes") }), status: "in_progress" });
      }
      case "turn/plan/updated":
        return [{ type: "plan", entries: planEntries(pick(params, "plan")) }];
      case "thread/tokenUsage/updated": {
        const used = pick(params, "tokenUsage", "last", "totalTokens");
        const size = pick(params, "tokenUsage", "modelContextWindow");
        return typeof used === "number" && typeof size === "number" && size > 0 ? [{ type: "usage", used, size }] : [];
      }
      case "thread/name/updated": {
        const name = text(pick(params, "threadName"));
        return name ? [{ type: "session_info", title: name }] : [];
      }
      case "error": {
        if (pick(params, "willRetry") !== true) return [];
        const message = text(pick(params, "error", "message")) ?? "request failed";
        return [{ type: "notice", tone: "warning", text: `${message} · retrying` }];
      }
      case "model/rerouted": {
        const from = text(pick(params, "fromModel"));
        const to = text(pick(params, "toModel"));
        return to
          ? [{ type: "notice", tone: "info", text: `Switched model${from ? ` from ${from}` : ""} to ${to}` }]
          : [];
      }
      case "warning":
        return this.warning(text(pick(params, "message")));
      case "item/autoApprovalReview/completed":
        return autoReviewNotice(pick(params, "review"));
      default:
        return [];
    }
  }

  /** A warning Codex reports, such as an unknown setting in its config; each is shown once. */
  private warning(message: string | undefined): AgentEvent[] {
    if (!message || this.warned.has(message)) return [];
    this.warned.add(message);
    return [{ type: "notice", tone: "warning", text: message }];
  }

  /** A request from the app-server: put to the user, or answered at once. */
  serverRequest(requestId: string, method: string, params: unknown): ServerRequestOutcome {
    const threadId = pick(params, "threadId");
    if (typeof threadId === "string" && this.threadId && threadId !== this.threadId) {
      return { events: [], reply: { error: { code: -32000, message: "ccish only answers for its own thread" } } };
    }
    switch (method) {
      case "item/commandExecution/requestApproval":
        return this.commandApproval(requestId, params);
      case "item/fileChange/requestApproval":
        return this.fileApproval(requestId, params);
      case "item/permissions/requestApproval":
        return this.permissionsApproval(requestId, params);
      case "item/tool/requestUserInput":
        return this.questions(requestId, params);
      case "mcpServer/elicitation/request":
        return this.elicitation(requestId, params);
      default:
        return { events: [], reply: { error: { code: -32601, message: `ccish does not handle ${method}` } } };
    }
  }

  private permission(
    requestId: string,
    method: string,
    toolCallId: string | undefined,
    tool: ToolCallFields | undefined,
    options: PermissionOption[],
    response: (optionId: string | undefined) => unknown,
  ): ServerRequestOutcome {
    this.lastText = undefined;
    if (toolCallId) this.tools.add(toolCallId);
    return {
      events: [
        {
          type: "permission_request",
          requestId,
          options,
          ...(toolCallId ? { toolCallId } : {}),
          ...(tool ? { tool } : {}),
        },
      ],
      pending: {
        method,
        kinds: new Map(options.map((option) => [option.id, option.kind])),
        permissionResponse: response,
      },
    };
  }

  private commandApproval(requestId: string, params: unknown): ServerRequestOutcome {
    const itemId = text(pick(params, "itemId"));
    const amendment = list(pick(params, "proposedExecpolicyAmendment")).filter(
      (token): token is string => typeof token === "string",
    );
    const always: PermissionOption =
      amendment.length > 0
        ? {
            id: "acceptWithExecpolicyAmendment",
            name: `Yes, and don't ask again for \`${amendment.join(" ")}\` commands`,
            kind: "allow_always",
          }
        : { id: "acceptForSession", name: "Yes, and don't ask again this session", kind: "allow_always" };
    const options: PermissionOption[] = [
      { id: "accept", name: "Yes", kind: "allow_once" },
      always,
      { id: "decline", name: "No", kind: "reject_once" },
    ];
    // A command asks before it starts; its item follows once approved.
    const fields = itemId && this.tools.has(itemId) ? undefined : commandApprovalFields(params);
    return this.permission(requestId, "item/commandExecution/requestApproval", itemId, fields, options, (optionId) => {
      if (optionId === "acceptWithExecpolicyAmendment")
        return { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment } } };
      return { decision: optionId ?? "cancel" };
    });
  }

  private fileApproval(requestId: string, params: unknown): ServerRequestOutcome {
    const itemId = text(pick(params, "itemId"));
    const reason = text(pick(params, "reason"));
    const options: PermissionOption[] = [
      { id: "accept", name: "Yes", kind: "allow_once" },
      { id: "acceptForSession", name: "Yes, and don't ask again this session", kind: "allow_always" },
      { id: "decline", name: "No", kind: "reject_once" },
    ];
    const fields: ToolCallFields | undefined =
      itemId && this.tools.has(itemId)
        ? undefined
        : { kind: "edit", status: "pending", title: reason ?? "file change" };
    return this.permission(requestId, "item/fileChange/requestApproval", itemId, fields, options, (optionId) => ({
      decision: optionId ?? "cancel",
    }));
  }

  private permissionsApproval(requestId: string, params: unknown): ServerRequestOutcome {
    const requested = pick(params, "permissions");
    const granted: Record<string, unknown> = {};
    if (isRecord(pick(requested, "network"))) granted.network = pick(requested, "network");
    if (isRecord(pick(requested, "fileSystem"))) granted.fileSystem = pick(requested, "fileSystem");
    const wants = [
      pick(requested, "network", "enabled") === true ? "network access" : undefined,
      list(pick(requested, "fileSystem", "write")).length > 0 ? "writing outside the workspace" : undefined,
      list(pick(requested, "fileSystem", "read")).length > 0 ? "reading outside the workspace" : undefined,
    ].filter(Boolean);
    const reason = text(pick(params, "reason"));
    const toolCallId = `permissions-${requestId}`;
    const options: PermissionOption[] = [
      { id: "turn", name: "Allow for this turn", kind: "allow_once" },
      { id: "session", name: "Allow for this session", kind: "allow_always" },
      { id: "decline", name: "Deny", kind: "reject_once" },
    ];
    const fields: ToolCallFields = {
      kind: "other",
      status: "pending",
      title: `Allow ${wants.length > 0 ? wants.join(" and ") : "additional permissions"}?`,
      ...(reason ? { content: [{ type: "text", text: reason }] } : {}),
    };
    return this.permission(requestId, "item/permissions/requestApproval", toolCallId, fields, options, (optionId) =>
      optionId === "turn" || optionId === "session"
        ? { permissions: granted, scope: optionId }
        : { permissions: {}, scope: "turn" },
    );
  }

  /**
   * An MCP server asks the user. A confirmation without fields becomes a permission request; forms
   * with fields, links and verifications are declined, with a notice to use Codex's own interface.
   */
  private elicitation(requestId: string, params: unknown): ServerRequestOutcome {
    const server = text(pick(params, "serverName")) ?? "an MCP server";
    const mode = pick(params, "mode");
    const message = text(pick(params, "message")) ?? text(pick(params, "title")) ?? `${server} asks for confirmation`;
    const properties = pick(params, "requestedSchema", "properties");
    const confirmation = mode === "form" && (!isRecord(properties) || Object.keys(properties).length === 0);
    if (!confirmation) {
      return {
        events: [
          {
            type: "notice",
            tone: "warning",
            text: `${server} asked for input ccish cannot collect, so it was declined: ${message}. Run \`codex\` to answer it there.`,
          },
        ],
        reply: { result: { action: "decline", content: null, _meta: null } },
      };
    }
    const options: PermissionOption[] = [
      { id: "accept", name: "Accept", kind: "allow_once" },
      { id: "decline", name: "Decline", kind: "reject_once" },
    ];
    const fields: ToolCallFields = {
      kind: "other",
      status: "pending",
      title: message.trim().endsWith("?") ? message.trim() : `${server}: ${message}`,
    };
    return this.permission(
      requestId,
      "mcpServer/elicitation/request",
      `elicitation-${requestId}`,
      fields,
      options,
      (optionId) =>
        optionId === "accept"
          ? { action: "accept", content: {}, _meta: null }
          : { action: optionId === "decline" ? "decline" : "cancel", content: null, _meta: null },
    );
  }

  /** `request_user_input`: questions the turn waits on, answered on the question card. */
  private questions(requestId: string, params: unknown): ServerRequestOutcome {
    const entries = list(pick(params, "questions"));
    const ids: string[] = [];
    const questions: Question[] = entries.flatMap((entry): Question[] => {
      const id = text(pick(entry, "id"));
      const question = text(pick(entry, "question"));
      if (!id || !question) return [];
      ids.push(id);
      const header = text(pick(entry, "header"));
      return [
        {
          question,
          ...(header ? { header } : {}),
          options: list(pick(entry, "options")).flatMap((option) => {
            const label = text(pick(option, "label"));
            const description = text(pick(option, "description"));
            return label ? [{ label, ...(description ? { description } : {}) }] : [];
          }),
          multiSelect: false,
        },
      ];
    });
    if (questions.length === 0) return { events: [], reply: { result: { answers: {} } } };
    this.lastText = undefined;
    const toolCallId = `question-${requestId}`;
    this.tools.add(toolCallId);
    return {
      events: [
        {
          type: "tool_call",
          id: toolCallId,
          fields: {
            kind: "other",
            status: "pending",
            title: questions[0]?.question ?? "Question",
            summary: { label: "Question", argument: questions[0]?.question ?? "", questions },
          },
        },
        { type: "question_request", requestId, toolCallId },
      ],
      pending: {
        method: "item/tool/requestUserInput",
        kinds: new Map(),
        toolCallId,
        questions,
        questionIds: ids,
        questionsResponse: (answers) => ({
          answers: Object.fromEntries(
            (answers ?? []).flatMap((answer, index) => {
              const id = ids[index];
              return id ? [[id, { answers: [answer.answer] }]] : [];
            }),
          ),
        }),
      },
    };
  }

  /** The events that close questions once answered or withdrawn; the answers show as the answer record. */
  questionsClosed(requestId: string, pending: PendingRequest, answers: readonly Answer[] | undefined): AgentEvent[] {
    const events: AgentEvent[] = [{ type: "question_resolved", requestId }];
    if (!pending.toolCallId) return events;
    const questions = [...(pending.questions ?? [])];
    events.push({
      type: "tool_call_update",
      id: pending.toolCallId,
      fields: {
        status: answers ? "completed" : "failed",
        summary: {
          label: "Question",
          argument: questions[0]?.question ?? "",
          questions,
          answers: [...(answers ?? [])],
        },
      },
    });
    return events;
  }
}

/**
 * The permission option a recorded response chose, for replaying recordings: the inverse of
 * `permissionResponse`. Undefined for a withdrawn request.
 */
export function optionOfResponse(result: unknown): string | undefined {
  const decision = pick(result, "decision");
  if (typeof decision === "string") return decision === "cancel" ? undefined : decision;
  if (isRecord(decision)) return Object.keys(decision)[0];
  const scope = pick(result, "scope");
  if (typeof scope === "string") {
    const permissions = pick(result, "permissions");
    return isRecord(permissions) && Object.keys(permissions).length > 0 ? scope : "decline";
  }
  const action = pick(result, "action");
  return action === "accept" || action === "decline" ? action : undefined;
}

/** The answers a recorded response gave to questions, for replaying recordings. */
export function answersOfResponse(pending: PendingRequest, result: unknown): Answer[] | undefined {
  const answers = pick(result, "answers");
  if (!isRecord(answers) || Object.keys(answers).length === 0) return undefined;
  return (pending.questionIds ?? []).flatMap((id, index): Answer[] => {
    const answer = list(pick(answers, id, "answers"))[0];
    const question = pending.questions?.[index]?.question;
    return typeof answer === "string" && question ? [{ question, answer }] : [];
  });
}
