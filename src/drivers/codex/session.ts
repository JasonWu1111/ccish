import { resolve } from "node:path";
import type { Capabilities } from "../../core/capabilities.ts";
import type { AgentEvent, SessionSummary, TokenUsage } from "../../core/events.ts";
import { pick } from "../../core/json.ts";
import { attachmentsOf, type PromptInput } from "../../core/prompt.ts";
import { type Answer, parseAnswers } from "../../core/question.ts";
import { placeEventDiffs, readFileOrUndefined } from "../diff-context.ts";
import { directoryListing, embeddableText } from "../mentions.ts";
import { type AgentProcess, describeExit, type ProcessExit, startAgentProcess } from "../process.ts";
import { createRecorder, tapStream } from "../recording.ts";
import { type DriverSession, SessionError, type SessionStartOptions } from "../types.ts";
import { codexCapabilities } from "./capabilities.ts";
import { CodexTranslator, type PendingRequest } from "./events.ts";
import {
  AUTO,
  type CodexModel,
  configOptionsFor,
  EFFORT_OPTION,
  FULL_ACCESS,
  IMPLEMENT_QUESTION,
  IMPLEMENT_YES,
  MODEL_OPTION,
  mentionText,
  modeList,
  PLAN,
  PRESETS,
  parseModels,
  parseRequirements,
  presetOf,
  type Requirements,
  readyEvents,
  threadState,
  turnEndEvent,
} from "./mapping.ts";
import { type RequestId, RpcPeer } from "./rpc.ts";

/**
 * Notifications ccish has no use for: they would only fill the log and recordings, and some name
 * the user's machine, MCP servers and hooks.
 */
export const IGNORED_NOTIFICATIONS = [
  "remoteControl/status/changed",
  "mcpServer/startupStatus/updated",
  "account/rateLimits/updated",
  "hook/started",
  "hook/completed",
  "thread/readState/changed",
  "thread/goal/updated",
  "thread/goal/cleared",
  "deprecationNotice",
  "skills/changed",
  "app/list/updated",
];

/** Turns are listed this many at a time when a saved session loads. */
const TURN_PAGE = 100;
/** Saved sessions shown in the session list. */
const SESSION_LIMIT = 50;

interface Turn {
  id?: string;
  /**
   * The app-server reported the turn running (`turn/started`). Its `turn/start` response comes
   * earlier, and an interrupt sent before this is refused as "no active turn".
   */
  running: boolean;
  /** Resolves once the turn has ended, however it ended. */
  done: Promise<void>;
  finish(): void;
  /** Interrupt as soon as the turn runs. */
  interrupt: boolean;
  /** The thread's total token count when the turn started. */
  tokensBefore?: number;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** One running `codex app-server` with at most one thread, emitting normalized events. */
export class CodexSession implements DriverSession {
  private readonly translator = new CodexTranslator();
  private readonly pending = new Map<string, { id: RequestId; request: PendingRequest }>();
  private readonly extraDirectories: string[];
  private threadId: string | undefined;
  private turn: Turn | undefined;
  private closing = false;
  private models: CodexModel[] = [];
  private model = "";
  private effort: string | undefined;
  /** The thread's permission preset; `plan` is kept apart as the collaboration mode. */
  private preset = AUTO;
  private planning = false;
  /** The thread's sandbox as Codex reports it, for adding writable directories to it. */
  private sandbox: unknown;
  /** Settings the user changed in this thread, sent with every turn from then on. */
  private overrides = { mode: false, model: false };
  private fullAccess = false;
  private requirements: Requirements = {};
  private tokensTotal: number | undefined;
  capabilities: Capabilities;
  readonly handshake: Readonly<Record<string, unknown>>;

  private constructor(
    private readonly options: SessionStartOptions,
    private readonly agent: AgentProcess,
    private readonly rpc: RpcPeer,
    private readonly emitEvent: (event: AgentEvent) => void,
    private readonly saveRecording: () => void,
    initialize: Readonly<Record<string, unknown>>,
  ) {
    this.extraDirectories = (options.additionalDirectories ?? []).map((dir) => resolve(dir));
    this.handshake = initialize;
    this.capabilities = codexCapabilities(initialize, false);
  }

  static async start(options: SessionStartOptions, emit: (event: AgentEvent) => void): Promise<CodexSession> {
    const agent = startAgentProcess({
      command: options.executable,
      args: [...options.profile.launchArgs, ...(options.extraArgs ?? [])],
      cwd: options.cwd,
      env: options.env,
      logFile: options.logFile,
    });
    const recorder = options.recordFile ? createRecorder(options.recordFile) : undefined;
    const stream = recorder ? tapStream(agent.stream, recorder.record) : agent.stream;
    let session: CodexSession | undefined;
    const early: Array<() => void> = [];
    const rpc = new RpcPeer(stream, {
      notification: (method, params) => (session ? session.handleNotification(method, params) : undefined),
      request: (id, method, params) => {
        if (session) session.handleRequest(id, method, params);
        else early.push(() => session?.handleRequest(id, method, params));
      },
    });
    let timer: NodeJS.Timeout | undefined;
    const timeoutMs = options.handshakeTimeoutMs ?? 20_000;
    try {
      const initialize = await Promise.race([
        rpc.request("initialize", {
          clientInfo: { name: "ccish", title: "ccish", version: options.clientVersion },
          capabilities: {
            experimentalApi: true,
            requestAttestation: false,
            optOutNotificationMethods: IGNORED_NOTIFICATIONS,
          },
        }),
        agent.exited.then((exit): never => {
          throw new SessionError(
            `${options.profile.id} exited before the handshake (${describeExit(exit)})`,
            agent.stderrTail(),
          );
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new SessionError(`no handshake response within ${timeoutMs}ms`, agent.stderrTail())),
            timeoutMs,
          );
        }),
      ]);
      rpc.notify("initialized", {});
      const record = typeof initialize === "object" && initialize ? (initialize as Record<string, unknown>) : {};
      const ready = new CodexSession(options, agent, rpc, emit, () => recorder?.save(), record);
      await ready.checkSignIn();
      await ready.readModels();
      await ready.readRequirements();
      session = ready;
      for (const run of early.splice(0)) run();
      void agent.exited.then((exit) => ready.handleExit(exit));
      return ready;
    } catch (error) {
      rpc.close();
      await agent.stop();
      recorder?.save();
      if (error instanceof SessionError) throw error;
      throw new SessionError(error instanceof Error ? error.message : String(error), agent.stderrTail());
    } finally {
      clearTimeout(timer);
    }
  }

  /** Codex signed in, or set up with a provider that needs no OpenAI account. */
  private async checkSignIn(): Promise<void> {
    const account = await this.rpc.request("account/read", {});
    if (pick(account, "requiresOpenaiAuth") === true && !pick(account, "account")) {
      throw new SessionError("Codex is not signed in (sign-in required)", this.agent.stderrTail());
    }
  }

  private async readModels(): Promise<void> {
    const models: CodexModel[] = [];
    let cursor: unknown;
    for (let page = 0; page < 10; page++) {
      const response = await this.rpc.request("model/list", { ...(cursor ? { cursor } : {}) });
      models.push(...parseModels(pick(response, "data")));
      cursor = pick(response, "nextCursor");
      if (typeof cursor !== "string") break;
    }
    this.models = models;
  }

  /** What Codex's managed policy allows; an older app-server without the request allows everything. */
  private async readRequirements(): Promise<void> {
    try {
      this.requirements = parseRequirements(await this.rpc.request("configRequirements/read", {}));
    } catch {
      this.requirements = {};
    }
  }

  get sessionId(): string | undefined {
    return this.threadId;
  }

  get directories(): readonly string[] {
    return [resolve(this.options.cwd), ...this.extraDirectories];
  }

  readonly canAddDirectory = true;

  get canSteer(): boolean {
    return true;
  }

  stderrTail(): string {
    return this.agent.stderrTail();
  }

  private emit(event: AgentEvent): void {
    this.emitEvent(placeEventDiffs(event, readFileOrUndefined));
  }

  private emitAll(events: readonly AgentEvent[]): void {
    for (const event of events) this.emit(event);
  }

  // ------------------------------------------------------------------------------------- messages

  private handleNotification(method: string, params: unknown): void {
    const threadId = pick(params, "threadId");
    const ours = threadId === undefined || threadId === this.threadId;
    if (ours) {
      switch (method) {
        case "turn/started":
          this.turnStarted(pick(params, "turn", "id"));
          break;
        case "turn/completed":
          this.turnCompleted(pick(params, "turn"));
          return;
        case "thread/tokenUsage/updated": {
          const total = pick(params, "tokenUsage", "total", "totalTokens");
          if (typeof total === "number") this.tokensTotal = total;
          break;
        }
        case "thread/settings/updated":
          this.settingsUpdated(pick(params, "threadSettings"));
          return;
        case "serverRequest/resolved":
          this.requestResolved(pick(params, "requestId"));
          return;
      }
    }
    this.emitAll(this.translator.notification(method, params));
  }

  private handleRequest(id: RequestId, method: string, params: unknown): void {
    const requestId = String(id);
    const outcome = this.translator.serverRequest(requestId, method, params);
    if (outcome.reply) {
      if ("result" in outcome.reply) this.rpc.respond(id, outcome.reply.result);
      else this.rpc.respondError(id, outcome.reply.error.code, outcome.reply.error.message);
    }
    if (outcome.pending) this.pending.set(requestId, { id, request: outcome.pending });
    this.emitAll(outcome.events);
  }

  /** The app-server settled a request itself, such as when the turn was interrupted. */
  private requestResolved(requestId: unknown): void {
    const key = String(requestId);
    const entry = this.pending.get(key);
    if (!entry) return;
    this.pending.delete(key);
    if (entry.request.questionsResponse) this.emitAll(this.translator.questionsClosed(key, entry.request, undefined));
    else this.emit({ type: "permission_resolved", requestId: key, kind: "cancelled" });
  }

  private handleExit(exit: ProcessExit): void {
    if (this.closing) return;
    this.withdrawAll(false);
    this.turn?.finish();
    const tail = this.agent.stderrTail().split("\n").filter(Boolean).slice(-3).join(" · ");
    this.emitEvent({
      type: "agent_exited",
      message: `${this.options.profile.displayName} exited (${describeExit(exit)})${tail ? `: ${tail}` : ""}`,
    });
  }

  // ------------------------------------------------------------------------------------ sessions

  private requireThread(): string {
    if (!this.threadId) throw new Error("no session");
    return this.threadId;
  }

  /**
   * Takes in the thread a request started or loaded, with its settings, and announces the session.
   * The previous thread is left only now, so a thread that fails to load leaves the session as it was.
   */
  private ready(response: unknown): void {
    const state = threadState(response);
    if (!state) throw new Error("the app-server returned no thread");
    const previous = this.threadId;
    if (previous && previous !== state.threadId) {
      this.withdrawAll(false);
      this.rpc.request("thread/unsubscribe", { threadId: previous }).catch(() => {});
    }
    this.threadId = state.threadId;
    this.translator.reset(state.threadId);
    this.overrides = { mode: false, model: false };
    this.tokensTotal = undefined;
    this.model = state.model;
    this.effort = state.effort;
    this.sandbox = state.sandbox;
    this.preset = state.preset;
    this.fullAccess = state.preset === FULL_ACCESS;
    this.planning = state.planning;
    // A model missing from Codex's catalog, such as one of a provider of the user's own, may take
    // images; Codex and the provider decide.
    const images = this.models.find((entry) => entry.id === this.model)?.images ?? true;
    this.capabilities = { ...this.capabilities, prompt: { ...this.capabilities.prompt, image: images } };
    this.emitAll(readyEvents(state, this.models, this.requirements));
  }

  private modeId(): string {
    return this.planning ? PLAN : this.preset;
  }

  async newSession(): Promise<void> {
    const response = await this.rpc.request("thread/start", { cwd: this.options.cwd });
    this.ready(response);
  }

  async listSessions(): Promise<SessionSummary[]> {
    const response = await this.rpc.request("thread/list", {
      cwd: this.options.cwd,
      limit: SESSION_LIMIT,
      sortKey: "updated_at",
    });
    const data = pick(response, "data");
    return (Array.isArray(data) ? data : [])
      .flatMap((entry): SessionSummary[] => {
        const sessionId = text(pick(entry, "id"));
        if (!sessionId) return [];
        const title = text(pick(entry, "name")) ?? text(pick(entry, "preview"))?.split("\n")[0]?.trim();
        const updated = pick(entry, "updatedAt");
        return [
          {
            sessionId,
            ...(title ? { title } : {}),
            ...(typeof updated === "number" && updated > 0
              ? { updatedAt: new Date(updated * 1000).toISOString() }
              : {}),
          },
        ];
      })
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  }

  async loadSession(sessionId: string): Promise<void> {
    this.emit({ type: "history_started" });
    try {
      const response = await this.rpc.request("thread/resume", {
        threadId: sessionId,
        cwd: this.options.cwd,
        excludeTurns: true,
      });
      const turns: unknown[] = [];
      let cursor: unknown;
      for (let page = 0; page < 50; page++) {
        const listed = await this.rpc.request("thread/turns/list", {
          threadId: sessionId,
          sortDirection: "asc",
          itemsView: "full",
          limit: TURN_PAGE,
          ...(typeof cursor === "string" ? { cursor } : {}),
        });
        const data = pick(listed, "data");
        if (Array.isArray(data)) turns.push(...data);
        cursor = pick(listed, "nextCursor");
        if (typeof cursor !== "string") break;
      }
      this.ready(response);
      this.emitAll(this.translator.history(turns));
    } finally {
      this.emit({ type: "history_ended" });
    }
  }

  async renameSession(name: string): Promise<void> {
    await this.rpc.request("thread/name/set", { threadId: this.requireThread(), name });
  }

  // --------------------------------------------------------------------------------------- turns

  /** What the user changed in this thread, for `turn/start`: Codex keeps it for later turns too. */
  private turnSettings(): Record<string, unknown> {
    const settings: Record<string, unknown> = {};
    if (this.overrides.model) {
      settings.model = this.model;
      if (this.effort) settings.effort = this.effort;
    }
    if (this.overrides.mode) {
      const preset = PRESETS[this.preset];
      if (preset) {
        settings.approvalPolicy = preset.approvalPolicy;
        settings.approvalsReviewer = preset.approvalsReviewer;
      }
      settings.collaborationMode = {
        mode: this.planning ? PLAN : "default",
        settings: { model: this.model, reasoning_effort: this.effort ?? null, developer_instructions: null },
      };
    }
    const sandbox = this.sandboxWithDirectories();
    if (sandbox !== undefined && (this.overrides.mode || this.extraDirectories.length > 0))
      settings.sandboxPolicy = sandbox;
    return settings;
  }

  /** The sandbox with the added directories writable, when it is the workspace sandbox. */
  private sandboxWithDirectories(): unknown {
    const sandbox = this.sandbox;
    if (pick(sandbox, "type") !== "workspaceWrite" || this.extraDirectories.length === 0) return sandbox;
    const roots = pick(sandbox, "writableRoots");
    const existing = Array.isArray(roots) ? roots.filter((root): root is string => typeof root === "string") : [];
    return { ...(sandbox as object), writableRoots: [...new Set([...existing, ...this.extraDirectories])] };
  }

  /**
   * The message, its images as data URLs, then each mentioned file's text (a directory's listing) as
   * a text input of its own. Large or binary files stay as the `@path` in the message, for Codex to read.
   */
  private userInput(input: PromptInput): unknown[] {
    const blocks: unknown[] = [{ type: "text", text: input.text, text_elements: [] }];
    if (this.capabilities.prompt.image) {
      for (const image of input.images ?? [])
        blocks.push({ type: "image", url: `data:${image.mimeType};base64,${image.data}` });
    }
    for (const mention of input.mentions ?? []) {
      const body = mention.directory ? directoryListing(mention.path) : embeddableText(mention.path);
      if (body === undefined) continue;
      const kind = mention.directory ? "directory" : "file";
      blocks.push({ type: "text", text: mentionText(kind, mention.label, body), text_elements: [] });
    }
    return blocks;
  }

  private newTurn(): Turn {
    let finish = () => {};
    const done = new Promise<void>((resolveDone) => {
      finish = resolveDone;
    });
    return {
      done,
      finish,
      running: false,
      interrupt: false,
      ...(this.tokensTotal !== undefined ? { tokensBefore: this.tokensTotal } : {}),
    };
  }

  private turnStarted(id: unknown): void {
    const turn = this.turn;
    if (!turn || typeof id !== "string" || (turn.id && turn.id !== id)) return;
    turn.id = id;
    turn.running = true;
    if (turn.interrupt) void this.interrupt(turn);
  }

  private turnCompleted(payload: unknown): void {
    const turn = this.turn;
    const id = text(pick(payload, "id"));
    if (!turn || (turn.id && id && turn.id !== id)) return;
    this.turn = undefined;
    this.withdrawAll(false);
    this.emit(turnEndEvent(payload, Date.now(), this.turnUsage(turn)));
    turn.finish();
  }

  private turnUsage(turn: Turn): TokenUsage | undefined {
    if (this.tokensTotal === undefined) return undefined;
    return { total: this.tokensTotal - (turn.tokensBefore ?? 0) };
  }

  /**
   * Runs one turn; resolves once it has ended. `/compact` and `/review` run the app-server's own
   * requests for them, which run as turns of their own.
   */
  async prompt(input: PromptInput): Promise<void> {
    const threadId = this.requireThread();
    const attachments = attachmentsOf(input);
    this.emit({
      type: "turn_started",
      prompt: input.text,
      at: Date.now(),
      ...(attachments.length > 0 ? { attachments } : {}),
    });
    this.leavePlanOnApproval(input.text);
    const turn = this.newTurn();
    this.turn = turn;
    try {
      const command = input.text.trim();
      if (command === "/compact") {
        await this.rpc.request("thread/compact/start", { threadId });
      } else if (command === "/review" || command.startsWith("/review ")) {
        const instructions = command.slice("/review".length).trim();
        const response = await this.rpc.request("review/start", {
          threadId,
          target: instructions ? { type: "custom", instructions } : { type: "uncommittedChanges" },
          delivery: "inline",
        });
        const id = text(pick(response, "turn", "id"));
        if (id && !turn.id) turn.id = id;
      } else {
        const response = await this.rpc.request("turn/start", {
          threadId,
          input: this.userInput(input),
          ...this.turnSettings(),
        });
        const id = text(pick(response, "turn", "id"));
        if (id && !turn.id) turn.id = id;
      }
    } catch (error) {
      if (this.turn === turn) this.turn = undefined;
      turn.finish();
      if (this.closing) return;
      this.emit({
        type: "turn_failed",
        message: error instanceof Error ? error.message : String(error),
        at: Date.now(),
      });
      return;
    }
    await turn.done;
  }

  /**
   * Answering "Yes, implement this plan" to the question after a proposed plan leaves plan mode, as
   * Codex's own interface does, so the turn can make the changes.
   */
  private leavePlanOnApproval(text: string): void {
    if (!this.planning) return;
    const answers = parseAnswers(text);
    if (!answers?.some((entry) => entry.question === IMPLEMENT_QUESTION && entry.answer === IMPLEMENT_YES)) return;
    this.planning = false;
    this.overrides.mode = true;
    this.emit({ type: "mode", current: this.modeId() });
  }

  async steer(input: PromptInput): Promise<boolean> {
    const turn = this.turn;
    if (!turn?.id || !turn.running || !this.threadId) return false;
    try {
      await this.rpc.request("turn/steer", {
        threadId: this.threadId,
        input: this.userInput(input),
        expectedTurnId: turn.id,
      });
    } catch {
      return false;
    }
    const attachments = attachmentsOf(input);
    this.emit({ type: "prompt_steered", prompt: input.text, ...(attachments.length > 0 ? { attachments } : {}) });
    return true;
  }

  private async interrupt(turn: Turn): Promise<void> {
    if (!turn.id || !this.threadId) return;
    try {
      await this.rpc.request("turn/interrupt", { threadId: this.threadId, turnId: turn.id });
    } catch {
      // The turn has already ended.
    }
  }

  async cancel(): Promise<void> {
    this.withdrawAll(true);
    this.emit({ type: "cancel_requested" });
    const turn = this.turn;
    if (!turn) return;
    if (turn.running) await this.interrupt(turn);
    else turn.interrupt = true;
  }

  // ------------------------------------------------------------------------------------ requests

  respondPermission(requestId: string, optionId: string | undefined): void {
    const entry = this.pending.get(requestId);
    if (!entry?.request.permissionResponse) return;
    this.pending.delete(requestId);
    const kind = optionId ? entry.request.kinds.get(optionId) : undefined;
    const chosen = kind ? optionId : undefined;
    this.rpc.respond(entry.id, entry.request.permissionResponse(chosen));
    this.emit({ type: "permission_resolved", requestId, kind: kind ?? "cancelled" });
  }

  answerQuestions(requestId: string, answers: readonly Answer[] | undefined): void {
    const entry = this.pending.get(requestId);
    if (!entry?.request.questionsResponse) return;
    this.pending.delete(requestId);
    this.rpc.respond(entry.id, entry.request.questionsResponse(answers));
    this.emitAll(this.translator.questionsClosed(requestId, entry.request, answers));
  }

  /** Withdraws every request waiting for the user; `reply` answers them, as a cancel does. */
  private withdrawAll(reply: boolean): void {
    for (const [requestId, entry] of [...this.pending]) {
      if (reply) {
        if (entry.request.permissionResponse) this.respondPermission(requestId, undefined);
        else this.answerQuestions(requestId, undefined);
        continue;
      }
      this.pending.delete(requestId);
      if (entry.request.questionsResponse)
        this.emitAll(this.translator.questionsClosed(requestId, entry.request, undefined));
      else this.emit({ type: "permission_resolved", requestId, kind: "cancelled" });
    }
  }

  // ------------------------------------------------------------------------------------ settings

  async setMode(modeId: string): Promise<void> {
    if (!modeList(this.fullAccess, this.requirements).some((mode) => mode.id === modeId))
      throw new Error(`unknown mode ${modeId}`);
    if (modeId === PLAN) this.planning = true;
    else {
      this.planning = false;
      this.preset = modeId;
      this.sandbox = PRESETS[modeId]?.sandbox ?? this.sandbox;
    }
    this.overrides.mode = true;
    this.emit({ type: "mode", current: this.modeId() });
  }

  async setConfigOption(configId: string, value: string): Promise<void> {
    if (configId === MODEL_OPTION) {
      const model = this.models.find((entry) => entry.id === value);
      if (!model) throw new Error(`unknown model ${value}`);
      this.model = value;
      // An effort the new model does not offer falls back to its default.
      if (this.effort && !model.efforts.some((entry) => entry.value === this.effort)) this.effort = model.defaultEffort;
      this.capabilities = { ...this.capabilities, prompt: { ...this.capabilities.prompt, image: model.images } };
    } else if (configId === EFFORT_OPTION) {
      const model = this.models.find((entry) => entry.id === this.model);
      if (model && !model.efforts.some((entry) => entry.value === value)) throw new Error(`unknown effort ${value}`);
      this.effort = value;
    } else throw new Error(`unknown option ${configId}`);
    this.overrides.model = true;
    this.emit({ type: "config", options: configOptionsFor(this.models, this.model, this.effort) });
  }

  /** Settings Codex changed for the thread, such as from another client. */
  private settingsUpdated(settings: unknown): void {
    const model = text(pick(settings, "model"));
    const effort = text(pick(settings, "effort"));
    const sandbox = pick(settings, "sandboxPolicy");
    const planning = pick(settings, "collaborationMode", "mode") === PLAN;
    const previous = this.modeId();
    if (sandbox !== undefined) {
      this.sandbox = sandbox;
      this.preset = presetOf(sandbox, pick(settings, "approvalsReviewer"));
    }
    this.planning = planning;
    if (this.modeId() !== previous) this.emit({ type: "mode", current: this.modeId() });
    if ((model && model !== this.model) || (effort && effort !== this.effort)) {
      if (model) this.model = model;
      if (effort) this.effort = effort;
      this.emit({ type: "config", options: configOptionsFor(this.models, this.model, this.effort) });
    }
  }

  async addDirectory(path: string): Promise<void> {
    const absolute = resolve(path);
    if (!this.extraDirectories.includes(absolute)) this.extraDirectories.push(absolute);
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.withdrawAll(false);
    this.turn?.finish();
    this.rpc.close();
    await this.agent.stop();
    this.saveRecording();
  }
}
