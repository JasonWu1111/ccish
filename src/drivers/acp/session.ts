import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type ClientConnection, client, methods } from "@agentclientprotocol/sdk";
import type { AgentProfile } from "../../agents/types.ts";
import type { Capabilities } from "../../core/capabilities.ts";
import type { AgentEvent, PermissionOptionKind, SessionSummary, StopReason, TokenUsage } from "../../core/events.ts";
import { type JsonRecord, pick } from "../../core/json.ts";
import { attachmentsOf, type PromptInput } from "../../core/prompt.ts";
import { asRecord, capabilitiesFromInitialize } from "./capabilities.ts";
import { readFileOrUndefined } from "./diff-context.ts";
import { configOptions, permissionOptions, sessionModes } from "./mapping.ts";
import { createEventPipeline, type EventPipeline } from "./pipeline.ts";
import { type AgentProcess, type ProcessExit, startAgentProcess } from "./process.ts";
import { createRecorder, tapStream } from "./recording.ts";

export const ACP_PROTOCOL_VERSION = 1;

export interface SessionStartOptions {
  profile: AgentProfile;
  executable: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  logFile: string;
  clientVersion: string;
  /** Appended to the profile's launch arguments. */
  extraArgs?: readonly string[];
  /** Directories besides `cwd` the agent may read and write through the client. */
  additionalDirectories?: readonly string[];
  recordFile?: string;
  handshakeTimeoutMs?: number;
}

export type { SessionSummary } from "../../core/events.ts";

export class SessionError extends Error {
  constructor(
    message: string,
    readonly stderrTail: string,
  ) {
    super(message);
    this.name = "SessionError";
  }
}

type PermissionOutcome = { outcome: "cancelled" } | { outcome: "selected"; optionId: string };

const STOP_REASONS = new Set<StopReason>(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]);

/** Mentioned files up to this size go inside the prompt; larger ones are sent as links. */
const EMBED_LIMIT_BYTES = 256 * 1024;

/** A mentioned file's text when it is small and not binary. */
function embeddableText(path: string): string | undefined {
  try {
    const size = statSync(path).size;
    if (size > EMBED_LIMIT_BYTES) return undefined;
    const head = Buffer.alloc(Math.min(size, 8192));
    const fd = openSync(path, "r");
    try {
      readSync(fd, head, 0, head.length, 0);
    } finally {
      closeSync(fd);
    }
    if (head.includes(0)) return undefined;
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Entries listed for a mentioned directory. */
const LISTING_LIMIT = 500;

/** A mentioned directory's entries, one a line, directories ending in `/`. */
function directoryListing(path: string): string | undefined {
  try {
    const entries = readdirSync(path, { withFileTypes: true })
      .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`)
      .sort();
    const shown = entries.slice(0, LISTING_LIMIT);
    if (entries.length > shown.length) shown.push(`… ${entries.length - shown.length} more`);
    return `${shown.join("\n")}\n`;
  } catch {
    return undefined;
  }
}

function describeExit(exit: ProcessExit): string {
  if (exit.error) return exit.error.message;
  if (exit.signal) return `signal ${exit.signal}`;
  return `exit code ${exit.code}`;
}

function usageOf(response: unknown): TokenUsage | undefined {
  const usage = pick(response, "usage");
  if (usage === undefined) return undefined;
  const number = (key: string) => {
    const value = pick(usage, key);
    return typeof value === "number" ? value : undefined;
  };
  const result: TokenUsage = {};
  const input = number("inputTokens");
  const output = number("outputTokens");
  const thought = number("thoughtTokens");
  const total = number("totalTokens");
  if (input !== undefined) result.input = input;
  if (output !== undefined) result.output = output;
  if (thought !== undefined) result.thought = thought;
  if (total !== undefined) result.total = total;
  return result;
}

/** One running agent process with at most one ACP session, emitting normalized events. */
export class AcpSession {
  sessionId?: string;
  private readonly permissions = new Map<
    string,
    { resolve: (outcome: PermissionOutcome) => void; kinds: Map<string, PermissionOptionKind> }
  >();
  private closing = false;
  private readonly pipeline: EventPipeline;
  private readonly roots: string[];
  /** Directories besides `cwd` in the session's workspace, absolute. */
  private readonly extraDirectories: string[];

  private constructor(
    private readonly options: SessionStartOptions,
    private readonly agent: AgentProcess,
    private readonly connection: ClientConnection,
    private readonly emitEvent: (event: AgentEvent) => void,
    private readonly saveRecording: () => void,
    readonly capabilities: Capabilities,
    readonly handshake: JsonRecord,
  ) {
    this.pipeline = createEventPipeline(options.profile, options.cwd, readFileOrUndefined, emitEvent);
    this.extraDirectories = (options.additionalDirectories ?? []).map((root) => resolve(root));
    this.roots = [resolve(options.cwd), ...this.extraDirectories];
  }

  static async start(options: SessionStartOptions, emit: (event: AgentEvent) => void): Promise<AcpSession> {
    const agent = startAgentProcess({
      command: options.executable,
      args: [...options.profile.launchArgs, ...(options.extraArgs ?? [])],
      cwd: options.cwd,
      env: options.env,
      logFile: options.logFile,
    });
    const recorder = options.recordFile ? createRecorder(options.recordFile) : undefined;
    const stream = recorder ? tapStream(agent.stream, recorder.record) : agent.stream;
    let session: AcpSession | undefined;
    const pending: Array<(target: AcpSession) => void> = [];
    const whenReady = (run: (target: AcpSession) => void) => (session ? run(session) : pending.push(run));

    const app = client({ name: "ccish" })
      .onNotification(methods.client.session.update, ({ params }) => {
        whenReady((target) => target.handleUpdate(params.update, (params as { _meta?: unknown })._meta));
      })
      .onRequest(methods.client.session.requestPermission, ({ params, requestId }) => {
        return new Promise<PermissionOutcome>((resolveOutcome) => {
          whenReady((target) => target.handlePermission(String(requestId), params, resolveOutcome));
        }).then((outcome) => ({ outcome }));
      })
      .onRequest(methods.client.fs.readTextFile, ({ params }) => {
        const target = session;
        if (!target) throw new Error("session is not ready");
        return { content: target.readText(params.path, params.line ?? undefined, params.limit ?? undefined) };
      })
      .onRequest(methods.client.fs.writeTextFile, ({ params }) => {
        const target = session;
        if (!target) throw new Error("session is not ready");
        target.writeText(params.path, params.content);
        return {};
      });

    const connection = app.connect(stream);
    let timer: NodeJS.Timeout | undefined;
    const timeoutMs = options.handshakeTimeoutMs ?? 20_000;
    try {
      const response = await Promise.race([
        connection.agent.request(methods.agent.initialize, {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
          clientInfo: { name: "ccish", version: options.clientVersion },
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
      const handshake = asRecord(response);
      const generic = capabilitiesFromInitialize(handshake);
      const capabilities = options.profile.adjustCapabilities?.(generic, handshake) ?? generic;
      session = new AcpSession(options, agent, connection, emit, () => recorder?.save(), capabilities, handshake);
      const ready = session;
      for (const run of pending.splice(0)) run(ready);
      void agent.exited.then((exit) => ready.handleExit(exit));
      return ready;
    } catch (error) {
      connection.close();
      await agent.stop();
      recorder?.save();
      if (error instanceof SessionError) throw error;
      throw new SessionError(error instanceof Error ? error.message : String(error), agent.stderrTail());
    } finally {
      clearTimeout(timer);
    }
  }

  private handleUpdate(update: unknown, meta: unknown): void {
    this.pipeline.update(update, meta);
  }

  private handlePermission(
    requestId: string,
    params: { toolCall: unknown; options: unknown },
    resolveOutcome: (outcome: PermissionOutcome) => void,
  ): void {
    const options = permissionOptions(params.options);
    this.permissions.set(requestId, {
      resolve: resolveOutcome,
      kinds: new Map(options.map((option) => [option.id, option.kind])),
    });
    this.pipeline.permission(requestId, params);
  }

  private handleExit(exit: ProcessExit): void {
    if (this.closing) return;
    this.resolveAllPermissions();
    const tail = this.agent.stderrTail().split("\n").filter(Boolean).slice(-3).join(" · ");
    this.emitEvent({
      type: "agent_exited",
      message: `${this.options.profile.displayName} exited (${describeExit(exit)})${tail ? `: ${tail}` : ""}`,
    });
  }

  private insideRoots(path: string): string {
    const absolute = resolve(this.options.cwd, path);
    const allowed = this.roots.some((root) => {
      const rel = relative(root, absolute);
      return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
    });
    if (!allowed) throw new Error(`${path} is outside the session's directories`);
    return absolute;
  }

  private readText(path: string, line?: number, limit?: number): string {
    const lines = readFileSync(this.insideRoots(path), "utf8").split("\n");
    const start = Math.max((line ?? 1) - 1, 0);
    return lines.slice(start, limit ? start + limit : undefined).join("\n");
  }

  private writeText(path: string, content: string): void {
    const absolute = this.insideRoots(path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }

  private requireSession(): string {
    if (!this.sessionId) throw new Error("no session");
    return this.sessionId;
  }

  /** The added directories, for agents that take them on session requests. */
  private directoriesField(): { additionalDirectories?: string[] } {
    return this.capabilities.sessions.additionalDirectories && this.extraDirectories.length > 0
      ? { additionalDirectories: [...this.extraDirectories] }
      : {};
  }

  /** Directories can join the running session: the agent resumes sessions with a new directory list. */
  get canAddDirectory(): boolean {
    return this.capabilities.sessions.additionalDirectories && this.capabilities.sessions.resume;
  }

  /** The session's directories: the working directory first. */
  get directories(): readonly string[] {
    return [...this.roots];
  }

  /** Adds a directory to the session's workspace by resuming the session with the longer list. */
  async addDirectory(path: string): Promise<void> {
    const sessionId = this.requireSession();
    const absolute = resolve(path);
    const list = [...this.extraDirectories, absolute];
    await this.connection.agent.request("session/resume", {
      sessionId,
      cwd: this.options.cwd,
      mcpServers: [],
      additionalDirectories: list,
    });
    this.extraDirectories.push(absolute);
    this.roots.push(absolute);
  }

  async newSession(): Promise<void> {
    const response = await this.connection.agent.request(methods.agent.session.new, {
      cwd: this.options.cwd,
      mcpServers: [],
      ...this.directoriesField(),
    });
    this.readySession(response.sessionId, response);
  }

  /** Sessions of this working directory, newest first; agents that ignore the `cwd` filter are filtered here. */
  async listSessions(): Promise<SessionSummary[]> {
    const response = await this.connection.agent.request(methods.agent.session.list, { cwd: this.options.cwd });
    const cwd = resolve(this.options.cwd);
    return response.sessions
      .filter((entry) => !entry.cwd || resolve(entry.cwd) === cwd)
      .map((entry) => ({
        sessionId: entry.sessionId,
        ...(entry.title ? { title: entry.title } : {}),
        // A time before 1970 (such as a zero `0001-01-01`) stands for no time at all.
        ...(entry.updatedAt && Date.parse(entry.updatedAt) > 0 ? { updatedAt: entry.updatedAt } : {}),
      }))
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  }

  async loadSession(sessionId: string): Promise<void> {
    this.emitEvent({ type: "history_started" });
    try {
      const response = await this.connection.agent.request(methods.agent.session.load, {
        sessionId,
        cwd: this.options.cwd,
        mcpServers: [],
        ...this.directoriesField(),
      });
      this.readySession(sessionId, response);
    } finally {
      this.emitEvent({ type: "history_ended" });
    }
  }

  private readySession(sessionId: string, response: unknown): void {
    this.sessionId = sessionId;
    const modes = sessionModes(pick(response, "modes"));
    const meta = pick(response, "_meta");
    this.pipeline.ready({
      type: "session_ready",
      sessionId,
      ...(modes ? { modes } : {}),
      config: configOptions(pick(response, "configOptions")),
      ...(meta !== undefined ? { meta } : {}),
    });
  }

  /**
   * ACP content for a message: the text, the images, then the mentioned files and directories,
   * embedded (a directory as its listing) when the agent accepts embedded context, linked otherwise.
   */
  private promptBlocks(input: PromptInput): unknown[] {
    const { prompt } = this.capabilities;
    const blocks: unknown[] = [{ type: "text", text: input.text }];
    if (prompt.image) {
      for (const image of input.images ?? [])
        blocks.push({ type: "image", mimeType: image.mimeType, data: image.data });
    }
    for (const mention of input.mentions ?? []) {
      const href = pathToFileURL(mention.path).href;
      // A directory's URI ends in a slash, so a replayed history can tell it from a file.
      const uri = mention.directory && !href.endsWith("/") ? `${href}/` : href;
      const text = !prompt.embeddedContext
        ? undefined
        : mention.directory
          ? directoryListing(mention.path)
          : embeddableText(mention.path);
      blocks.push(
        text !== undefined
          ? { type: "resource", resource: { uri, text } }
          : { type: "resource_link", uri, name: mention.label },
      );
    }
    return blocks;
  }

  /** Runs one turn; resolves when the agent answers the prompt. */
  async prompt(input: PromptInput): Promise<void> {
    const sessionId = this.requireSession();
    const attachments = attachmentsOf(input);
    this.emitEvent({
      type: "turn_started",
      prompt: input.text,
      at: Date.now(),
      ...(attachments.length > 0 ? { attachments } : {}),
    });
    try {
      const response = await this.connection.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: this.promptBlocks(input) as never,
      });
      const reason = pick(response, "stopReason");
      const usage = usageOf(response);
      this.emitEvent({
        type: "turn_ended",
        stopReason:
          typeof reason === "string" && STOP_REASONS.has(reason as StopReason) ? (reason as StopReason) : "end_turn",
        at: Date.now(),
        ...(usage ? { usage } : {}),
      });
    } catch (error) {
      if (this.closing) return;
      this.emitEvent({
        type: "turn_failed",
        message: error instanceof Error ? error.message : String(error),
        at: Date.now(),
      });
    }
  }

  /** Whether messages can join a running turn. */
  get canSteer(): boolean {
    return this.capabilities.steering && this.options.profile.extensions?.steer !== undefined;
  }

  /** Adds a message to the running turn; false when the agent did not take it in. */
  async steer(input: PromptInput): Promise<boolean> {
    const extension = this.options.profile.extensions?.steer;
    if (!extension || !this.capabilities.steering || !this.sessionId) return false;
    try {
      const result = await this.connection.agent.request(
        extension.method,
        extension.params(this.sessionId, this.promptBlocks(input)),
      );
      if (!extension.accepted(result)) return false;
    } catch {
      return false;
    }
    const attachments = attachmentsOf(input);
    this.emitEvent({ type: "prompt_steered", prompt: input.text, ...(attachments.length > 0 ? { attachments } : {}) });
    return true;
  }

  /** Answers every open permission request with `cancelled` and asks the agent to stop the turn. */
  async cancel(): Promise<void> {
    const sessionId = this.requireSession();
    this.resolveAllPermissions();
    this.emitEvent({ type: "cancel_requested" });
    await this.connection.agent.notify(methods.agent.session.cancel, { sessionId });
  }

  respondPermission(requestId: string, optionId: string | undefined): void {
    const entry = this.permissions.get(requestId);
    if (!entry) return;
    this.permissions.delete(requestId);
    const kind = optionId ? entry.kinds.get(optionId) : undefined;
    if (optionId && kind) {
      entry.resolve({ outcome: "selected", optionId });
      this.emitEvent({ type: "permission_resolved", requestId, kind });
    } else {
      entry.resolve({ outcome: "cancelled" });
      this.emitEvent({ type: "permission_resolved", requestId, kind: "cancelled" });
    }
  }

  private resolveAllPermissions(): void {
    for (const requestId of [...this.permissions.keys()]) this.respondPermission(requestId, undefined);
  }

  async setMode(modeId: string): Promise<void> {
    await this.connection.agent.request(methods.agent.session.setMode, { sessionId: this.requireSession(), modeId });
    this.emitEvent({ type: "mode", current: modeId });
  }

  async setConfigOption(configId: string, value: string): Promise<void> {
    const response = await this.connection.agent.request(methods.agent.session.setConfigOption, {
      sessionId: this.requireSession(),
      configId,
      value,
    });
    const options = pick(response, "configOptions");
    this.emitEvent(
      Array.isArray(options)
        ? { type: "config", options: configOptions(options) }
        : { type: "config_value", id: configId, value },
    );
  }

  stderrTail(): string {
    return this.agent.stderrTail();
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.resolveAllPermissions();
    this.connection.close();
    await this.agent.stop();
    this.saveRecording();
  }
}
