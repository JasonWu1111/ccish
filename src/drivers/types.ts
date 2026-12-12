import type { AgentProfile } from "../agents/types.ts";
import type { Capabilities } from "../core/capabilities.ts";
import type { SessionSummary } from "../core/events.ts";
import type { JsonRecord } from "../core/json.ts";
import type { PromptInput } from "../core/prompt.ts";
import type { Answer } from "../core/question.ts";

export interface SessionStartOptions {
  profile: AgentProfile;
  executable: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  logFile: string;
  clientVersion: string;
  /** Appended to the profile's launch arguments. */
  extraArgs?: readonly string[];
  /** Directories besides `cwd` the agent may read and write. */
  additionalDirectories?: readonly string[];
  recordFile?: string;
  handshakeTimeoutMs?: number;
}

/** A running agent with at most one session; every driver's session implements this. */
export interface DriverSession {
  readonly sessionId?: string;
  readonly capabilities: Capabilities;
  /** The session's directories: the working directory first. */
  readonly directories: readonly string[];
  /** Directories can join the running session. */
  readonly canAddDirectory: boolean;
  /** Messages can join a running turn through `steer`. */
  readonly canSteer: boolean;
  newSession(): Promise<void>;
  listSessions(): Promise<SessionSummary[]>;
  loadSession(sessionId: string): Promise<void>;
  /** Runs one turn; resolves when it has ended. */
  prompt(input: PromptInput): Promise<void>;
  /** Adds a message to the running turn; false when the agent did not take it in. */
  steer(input: PromptInput): Promise<boolean>;
  /** Withdraws open requests to the user and asks the agent to stop the turn. */
  cancel(): Promise<void>;
  respondPermission(requestId: string, optionId: string | undefined): void;
  /** Answers questions the agent asked within its turn; without answers the questions are withdrawn. */
  answerQuestions?(requestId: string, answers: readonly Answer[] | undefined): void;
  setMode(modeId: string): Promise<void>;
  setConfigOption(configId: string, value: string): Promise<void>;
  addDirectory(path: string): Promise<void>;
  /** Names the session in the agent's own records, when the protocol has a request for it. */
  renameSession?(name: string): Promise<void>;
  stderrTail(): string;
  close(): Promise<void>;
}

export class SessionError extends Error {
  constructor(
    message: string,
    readonly stderrTail: string,
  ) {
    super(message);
    this.name = "SessionError";
  }
}

export interface ProbeOptions {
  executable: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  logFile: string;
  timeoutMs: number;
  clientVersion: string;
  /** Writes the exchanged JSON-RPC messages here as NDJSON. */
  recordFile?: string;
}

export interface ProbeResult {
  handshake: JsonRecord;
  capabilities: Capabilities;
  elapsedMs: number;
  /** The protocol and its version, as `ccish probe` prints it, such as `ACP v1`. */
  protocol: string;
}

export class ProbeError extends Error {
  constructor(
    message: string,
    readonly stderrTail: string,
  ) {
    super(message);
    this.name = "ProbeError";
  }
}
