import type { AgentEvent, ConfigValueNote, SessionSummary } from "../core/events.ts";
import type { PromptInput } from "../core/prompt.ts";
import type { Answer } from "../core/question.ts";
import { formatShellRecord } from "../core/shell.ts";
import { initialTranscript, reduce, type ToolItem, type Transcript } from "../core/transcript.ts";
import { alignColumns } from "../ui/render.ts";
import tokens from "../ui/style-tokens.json" with { type: "json" };
import type { ShellResult } from "./local-shell.ts";
import type { Preferences } from "./preferences.ts";

/** What a command of the agent's own interface printed when run without it. */
export interface PrintedCommand {
  exitCode: number;
  output: string;
  /** The agent said the command needs its interface. */
  needsInterface: boolean;
}

/** Sees every event with the transcript before and after it, for integrations such as terminal notifications. */
export type TranscriptObserver = (event: AgentEvent, before: Transcript, after: Transcript) => void;

/** The parts of a driver session the controller uses. */
export interface ControlledSession {
  prompt(input: PromptInput): Promise<void>;
  /** Messages can join a running turn through `steer`. */
  readonly canSteer?: boolean;
  /** Adds a message to the running turn; false when the agent did not take it in. */
  steer?(input: PromptInput): Promise<boolean>;
  cancel(): Promise<void>;
  respondPermission(requestId: string, optionId: string | undefined): void;
  /** Answers questions the running turn waits on; without answers they are withdrawn. */
  answerQuestions?(requestId: string, answers: readonly Answer[] | undefined): void;
  setMode(modeId: string): Promise<void>;
  setConfigOption(configId: string, value: string): Promise<void>;
  newSession(): Promise<void>;
  listSessions?(): Promise<SessionSummary[]>;
  loadSession?(sessionId: string): Promise<void>;
  /** Adds a directory to the running session's workspace. */
  addDirectory?(path: string): Promise<void>;
}

/** Runs shell-mode commands; `LocalShell` in the CLI, a stub in tests. */
export interface ShellRunner {
  run(command: string): Promise<ShellResult>;
  interrupt(): void;
}

/** Input waiting for the running turn or command to finish. */
export interface QueuedInput {
  kind: "prompt" | "shell";
  text: string;
  /** The images and mentions of a prompt. */
  input?: PromptInput;
  /** A command for the agent: it waits for the running turn instead of joining it. */
  command?: boolean;
}

/** A command to run in the agent's own interface, on this session when it has one. */
export interface HandoffRequest {
  text: string;
  sessionId?: string;
}

export interface ViewState {
  transcript: Transcript;
  /** Input submitted while busy, sent in order once the running work ends. */
  queued: QueuedInput[];
  /** A shell-mode command is running. */
  shellRunning: boolean;
  /** ccish is waiting for the agent outside a turn: a saved session loads, or a command runs. */
  waiting: boolean;
}

const FOLD_LINES = 4;
/** Documents show more before folding; see the renderer. */
const DOCUMENT_FOLD_LINES = 13;

const FINISHED = new Set(["completed", "failed"]);

/** The event finished a tool call: the point where messages can join the running turn. */
function toolFinished(event: AgentEvent, before: Transcript, after: Transcript): boolean {
  if (event.type !== "tool_call_update") return false;
  const find = (transcript: Transcript) =>
    transcript.items.find((item): item is ToolItem => item.kind === "tool" && item.id === event.id);
  const now = find(after);
  return now !== undefined && FINISHED.has(now.status) && !FINISHED.has(find(before)?.status ?? "pending");
}

function foldable(item: ToolItem): boolean {
  const document = item.summary?.document?.markdown;
  if (document) return document.split("\n").length > DOCUMENT_FOLD_LINES;
  const text = item.content.flatMap((content) => (content.type === "text" ? [content.text] : [])).join("\n");
  return text.split("\n").length > FOLD_LINES;
}

/** Owns the transcript and turns user intents into session calls. */
export class SessionController {
  private state: ViewState = { transcript: initialTranscript(), queued: [], shellRunning: false, waiting: false };
  private readonly listeners = new Set<() => void>();
  private session: ControlledSession | undefined;
  /** A cancel went out before the agent had sent anything for the turn; it is sent again if the turn goes on. */
  private cancelBeforeOutput = false;
  private expanded = new Set<string>();
  private handoffRequest: HandoffRequest | undefined;
  /** Submitted input is being worked through; new input waits in the queue. */
  private running = false;
  /** Queued messages are being handed to the running turn. */
  private steering = false;
  /** Stops what ccish is waiting for outside a turn, such as a command run without the interface. */
  private stopWaiting: (() => void) | undefined;

  constructor(
    private readonly observer?: TranscriptObserver,
    private readonly shell?: ShellRunner,
    /** Where the mode chosen with Shift+Tab is kept for the next session. */
    private readonly preferences?: Preferences,
  ) {}

  readonly dispatch = (event: AgentEvent): void => {
    const before = this.state.transcript;
    this.state = { ...this.state, transcript: reduce(before, event) };
    this.observer?.(event, before, this.state.transcript);
    const { turn } = this.state.transcript;
    if (this.cancelBeforeOutput && turn.active && turn.acknowledged) {
      this.cancelBeforeOutput = false;
      void this.session?.cancel();
    }
    if (!turn.active) this.cancelBeforeOutput = false;
    this.notify();
    if (toolFinished(event, before, this.state.transcript)) void this.steerQueued();
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getState = (): ViewState => this.state;

  attach(session: ControlledSession): void {
    this.session = session;
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  /** True while a turn or a shell-mode command runs. */
  get busy(): boolean {
    return this.running || this.state.transcript.turn.active || this.state.shellRunning || this.state.waiting;
  }

  /**
   * Sends a message. While something runs it waits in the queue; an agent that accepts messages
   * during a turn takes queued messages when a tool call finishes, the rest go out after the turn.
   */
  submit(input: string | PromptInput, options: { command?: boolean } = {}): void {
    const prompt = typeof input === "string" ? { text: input } : input;
    this.enqueue({ kind: "prompt", text: prompt.text, input: prompt, ...(options.command ? { command: true } : {}) });
  }

  /** Runs a shell-mode command in the user's terminal, then passes its output to the agent. */
  runShell(command: string): void {
    if (!this.shell) return;
    this.enqueue({ kind: "shell", text: command });
  }

  private enqueue(entry: QueuedInput): void {
    const text = entry.text.trim();
    if (!text || !this.session || this.state.transcript.exited) return;
    const trimmed: QueuedInput = { ...entry, text, ...(entry.input ? { input: { ...entry.input, text } } : {}) };
    if (this.busy) {
      this.state = { ...this.state, queued: [...this.state.queued, trimmed] };
      this.notify();
      return;
    }
    void this.run(trimmed);
  }

  /**
   * Hands the queued messages at the front of the queue to the running turn. Commands and shell
   * commands, and everything after them, keep waiting for the turn to end.
   */
  private async steerQueued(): Promise<void> {
    const session = this.session;
    if (!session?.canSteer || !session.steer || this.steering || !this.state.transcript.turn.active) return;
    const end = this.state.queued.findIndex((entry) => entry.kind !== "prompt" || entry.command);
    const taken = this.state.queued.slice(0, end === -1 ? undefined : end);
    if (taken.length === 0) return;
    this.steering = true;
    this.state = { ...this.state, queued: this.state.queued.slice(taken.length) };
    this.notify();
    try {
      for (const [index, entry] of taken.entries()) {
        if (await session.steer(entry.input ?? { text: entry.text })) continue;
        // The agent did not take it, usually because the turn has just ended: send it the usual way.
        const rest = taken.slice(index);
        if (this.busy) {
          this.state = { ...this.state, queued: [...rest, ...this.state.queued] };
          this.notify();
        } else for (const left of rest) this.enqueue(left);
        break;
      }
    } finally {
      this.steering = false;
    }
  }

  private async run(entry: QueuedInput): Promise<void> {
    this.running = true;
    try {
      if (entry.kind === "shell") await this.runShellCommand(entry.text);
      else await this.session?.prompt(entry.input ?? { text: entry.text });
    } finally {
      this.running = false;
    }
    const [next, ...rest] = this.state.queued;
    if (next === undefined || this.state.transcript.exited) {
      this.notify();
      return;
    }
    this.state = { ...this.state, queued: rest };
    this.notify();
    await this.run(next);
  }

  private async runShellCommand(command: string): Promise<void> {
    if (!this.shell) return;
    this.state = { ...this.state, shellRunning: true };
    this.dispatch({ type: "shell_started", command });
    let result: ShellResult;
    try {
      result = await this.shell.run(command);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { output: message, stdout: "", stderr: message, exitCode: 1, interrupted: false };
    }
    this.state = { ...this.state, shellRunning: false };
    this.dispatch({
      type: "shell_finished",
      output: result.output,
      exitCode: result.exitCode,
      ...(result.interrupted ? { interrupted: true } : {}),
    });
    if (result.interrupted || !this.session || this.state.transcript.exited) return;
    await this.session.prompt({
      text: formatShellRecord({ command, stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }),
    });
  }

  /** Takes the queued input back, for editing it in the input box. */
  takeQueued(): QueuedInput[] {
    const taken = this.state.queued;
    if (taken.length === 0) return [];
    this.state = { ...this.state, queued: [] };
    this.notify();
    return taken;
  }

  /**
   * Stops the running turn or command; queued input is sent as soon as it has stopped. The cancel goes
   * out at once, also before the agent has sent anything for the turn; an agent that still sends output
   * for the turn afterwards gets it again.
   */
  cancel(): void {
    if (this.stopWaiting) {
      this.stopWaiting();
      return;
    }
    if (this.state.shellRunning) {
      this.shell?.interrupt();
      return;
    }
    const { turn } = this.state.transcript;
    if (!turn.active || turn.cancelRequested || !this.session) return;
    this.cancelBeforeOutput = !turn.acknowledged;
    // Marked here rather than when the driver reports it, so a second press right after sends nothing.
    this.dispatch({ type: "cancel_requested" });
    void this.session.cancel();
  }

  answerPermission(optionId: string | undefined): void {
    const permission = this.state.transcript.permission;
    if (permission) this.session?.respondPermission(permission.requestId, optionId);
  }

  /** Answers the questions the running turn waits on. */
  answerQuestions(answers: readonly Answer[]): void {
    const asking = this.state.transcript.asking;
    if (asking) this.session?.answerQuestions?.(asking.requestId, answers);
  }

  async cycleMode(): Promise<void> {
    const modes = this.state.transcript.modes;
    if (!modes || modes.available.length < 2 || !this.session) return;
    const index = modes.available.findIndex((mode) => mode.id === modes.current);
    const next = modes.available[(index + 1) % modes.available.length];
    if (!next) return;
    try {
      await this.session.setMode(next.id);
      this.preferences?.setMode(next.id);
    } catch (error) {
      this.dispatch({
        type: "notice",
        tone: "error",
        text: `Could not switch mode: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  /** Puts a new or loaded session in the mode last chosen with Shift+Tab, when the agent offers it. */
  async applyPreferredMode(): Promise<void> {
    const wanted = this.preferences?.mode();
    const modes = this.state.transcript.modes;
    if (!wanted || !modes || !this.session || modes.current === wanted) return;
    if (!modes.available.some((mode) => mode.id === wanted)) return;
    try {
      await this.session.setMode(wanted);
    } catch {
      // The session simply stays in the agent's default mode.
    }
  }

  /** Records a command ccish handled itself. */
  localCommand(command: string, output: string, tone: "info" | "error" = "info"): void {
    this.dispatch({ type: "local_command", command, output, tone });
  }

  /** Sets a session config option, such as the model or the reasoning effort. */
  async setOption(command: string, optionId: string, value: string, name: string, label: string): Promise<void> {
    if (!this.session) return;
    try {
      await this.session.setConfigOption(optionId, value);
      this.localCommand(command, `Set ${label} to ${name}`);
    } catch (error) {
      this.localCommand(
        command,
        `Could not set ${label}: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  /**
   * Reads fresh notes for a config option's values, such as how busy each model is, and shows them in
   * place of the ones it has; when the read fails or returns nothing, the option keeps its notes.
   */
  async refreshOptionNotes(
    optionId: string,
    read: (category: string) => Promise<Readonly<Record<string, ConfigValueNote>> | undefined>,
  ): Promise<void> {
    const category = this.state.transcript.config.find((option) => option.id === optionId)?.category;
    if (!category) return;
    let notes: Readonly<Record<string, ConfigValueNote>> | undefined;
    try {
      notes = await read(category);
    } catch {
      return;
    }
    if (!notes) return;
    const fresh = notes;
    const options = this.state.transcript.config.map((option) =>
      option.id === optionId
        ? {
            ...option,
            values: option.values.map((value) => {
              const note = fresh[value.value];
              return note ? { ...value, note } : value;
            }),
          }
        : option,
    );
    this.dispatch({ type: "config", options });
  }

  /** Starts a new agent session; the screen keeps the earlier messages. */
  async clearSession(command: string): Promise<void> {
    if (!this.session) return;
    if (this.busy) {
      this.localCommand(command, "Wait for the current turn to finish, or press Esc to stop it.", "error");
      return;
    }
    try {
      await this.session.newSession();
      await this.applyPreferredMode();
      this.localCommand(command, "Started a new session · earlier messages stay above");
    } catch (error) {
      this.localCommand(
        command,
        `Could not start a new session: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  /** Saved sessions of this directory, newest first. */
  async listSessions(): Promise<SessionSummary[]> {
    if (!this.session?.listSessions) return [];
    try {
      return await this.session.listSessions();
    } catch (error) {
      this.dispatch({
        type: "notice",
        tone: "error",
        text: `Could not list sessions: ${error instanceof Error ? error.message : String(error)}`,
      });
      return [];
    }
  }

  /**
   * Loads a saved session in place of the current one. `command` is the input that asked for it;
   * with it the screen starts over, without it (at startup) the session simply loads.
   */
  async resumeSession(sessionId: string, command?: string): Promise<void> {
    if (!this.session?.loadSession) return;
    if (command && (this.busy || this.state.transcript.permission)) {
      this.localCommand(command, "Wait for the current turn to finish, or press Esc to stop it.", "error");
      return;
    }
    if (command) {
      this.state = { ...this.state, queued: [] };
      this.dispatch({ type: "session_switched" });
    }
    this.state = { ...this.state, waiting: true };
    this.notify();
    try {
      await this.session.loadSession(sessionId);
      await this.applyPreferredMode();
      this.restoreName();
      void this.lookUpTitle();
    } catch (error) {
      this.dispatch({
        type: "notice",
        tone: "error",
        text: `Could not resume session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      this.state = { ...this.state, waiting: false };
      this.notify();
    }
    // Input sent while the session loaded waited for it.
    this.sendQueued();
  }

  /** Shows the name a loaded session was given with /rename. */
  restoreName(): void {
    const { sessionId } = this.state.transcript;
    const name = sessionId ? this.preferences?.sessionName(sessionId) : undefined;
    if (name) this.dispatch({ type: "session_named", name });
  }

  /**
   * Gives a loaded session the title its entry in the session list has, when the agent reported
   * none while loading it.
   */
  async lookUpTitle(): Promise<void> {
    const { sessionId, title } = this.state.transcript;
    if (title || !sessionId || !this.session?.listSessions) return;
    try {
      const found = (await this.session.listSessions()).find((entry) => entry.sessionId === sessionId)?.title;
      const now = this.state.transcript;
      if (found && now.sessionId === sessionId && !now.title) this.dispatch({ type: "session_info", title: found });
    } catch {
      // The session keeps the title it has.
    }
  }

  /**
   * Renames the session in the agent's own records. `rename` resolves whether the agent's session
   * list then has the new name.
   */
  async renameSession(
    command: string,
    name: string,
    rename: (name: string, signal: AbortSignal) => Promise<boolean>,
    failure: string,
  ): Promise<void> {
    if (this.busy || this.state.transcript.permission) {
      this.localCommand(command, "Wait for the current turn to finish, or press Esc to stop it.", "error");
      return;
    }
    this.state = { ...this.state, waiting: true };
    this.notify();
    const abort = new AbortController();
    this.stopWaiting = () => abort.abort();
    let renamed = false;
    try {
      renamed = await rename(name, abort.signal);
    } catch {
      renamed = false;
    } finally {
      this.stopWaiting = undefined;
      this.state = { ...this.state, waiting: false };
      this.notify();
    }
    if (abort.signal.aborted) this.localCommand(command, "Interrupted");
    else if (renamed) {
      const { sessionId } = this.state.transcript;
      if (sessionId) this.preferences?.setSessionName(sessionId, name);
      this.dispatch({ type: "session_info", title: name });
      this.dispatch({ type: "session_named", name });
      this.localCommand(command, tokens.text.renamed.replace("{name}", name));
    } else this.localCommand(command, failure, "error");
    this.sendQueued();
  }

  /**
   * Runs a command of the agent's own interface in its non-interactive mode and records what it
   * printed. Resolves false when the agent says the command needs its interface after all.
   */
  async runPrinted(
    command: string,
    run: (command: string, signal: AbortSignal) => Promise<PrintedCommand>,
  ): Promise<boolean> {
    if (this.busy || this.state.transcript.permission) {
      this.localCommand(command, "Wait for the current turn to finish, or press Esc to stop it.", "error");
      return true;
    }
    this.state = { ...this.state, waiting: true };
    this.notify();
    const abort = new AbortController();
    this.stopWaiting = () => abort.abort();
    let result: PrintedCommand;
    try {
      result = await run(command, abort.signal);
    } catch (error) {
      result = { exitCode: 1, output: error instanceof Error ? error.message : String(error), needsInterface: false };
    } finally {
      this.stopWaiting = undefined;
      this.state = { ...this.state, waiting: false };
      this.notify();
    }
    if (abort.signal.aborted) {
      this.localCommand(command, "Interrupted");
      this.sendQueued();
      return true;
    }
    if (result.needsInterface) return false;
    const output = alignColumns(result.output.replace(/\s+$/u, ""));
    this.localCommand(command, output || "(no output)", result.exitCode === 0 ? "info" : "error");
    this.sendQueued();
    return true;
  }

  /** Sends the first queued input once nothing runs, after ccish waited for the agent. */
  private sendQueued(): void {
    const [next, ...rest] = this.state.queued;
    if (!next || this.busy) return;
    this.state = { ...this.state, queued: rest };
    void this.run(next);
  }

  /** Adds a directory to the running session's workspace; resolves with the error when it could not. */
  async addDirectory(path: string): Promise<string | undefined> {
    if (!this.session?.addDirectory) return "The agent cannot add directories to a running session.";
    try {
      await this.session.addDirectory(path);
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /** The text of the agent's last reply in this session. */
  lastReply(): string | undefined {
    const reply = this.state.transcript.items.findLast((item) => item.kind === "assistant");
    return reply?.kind === "assistant" ? reply.text.replace(/\s+$/u, "") : undefined;
  }

  /** Asks the shell to open the agent's own interface; false while a turn runs. */
  requestHandoff(text: string): boolean {
    if (this.busy || this.state.transcript.permission) {
      this.localCommand(text, "Wait for the current turn to finish, or press Esc to stop it.", "error");
      return false;
    }
    const { sessionId, items } = this.state.transcript;
    const used = items.some((item) => item.kind === "user" || item.kind === "assistant");
    this.handoffRequest = { text, ...(sessionId && used ? { sessionId } : {}) };
    return true;
  }

  get handoff(): HandoffRequest | undefined {
    return this.handoffRequest;
  }

  /** Appends the full output of the latest folded tool call to the transcript. */
  expandLatest(): boolean {
    const tool = [...this.state.transcript.items]
      .reverse()
      .find((item): item is ToolItem => item.kind === "tool" && !this.expanded.has(item.id) && foldable(item));
    if (!tool) return false;
    this.expanded.add(tool.id);
    this.dispatch({ type: "expand_requested", toolCallId: tool.id });
    return true;
  }
}
