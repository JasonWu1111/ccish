import type { Capabilities } from "../core/capabilities.ts";
import type { AgentEvent, ConfigValueNote } from "../core/events.ts";

/** How a session mode is presented, using the Claude Code mode styles. */
export type ModeStyle = "manual" | "acceptEdits" | "auto" | "plan" | "bypass";

/** One row of an agent's mark: runs of characters with their colours. */
export type LogoRow = readonly { text: string; fg?: string; bg?: string; bold?: boolean }[];

/** A command that exists only in the agent's own terminal interface. */
export interface NativeCommand {
  name: string;
  description: string;
  aliases?: readonly string[];
  /**
   * The command also runs in the agent's non-interactive mode (`options.print`) and only prints a
   * result, which ccish then shows in its own transcript instead of opening the interface.
   */
  print?: boolean;
}

export interface NormalizeContext {
  cwd: string;
}

/** Rewrites events whose shape is specific to one agent. Created once per session, so it may keep state. */
export type EventNormalizer = (event: AgentEvent) => AgentEvent[];

/** Everything ccish knows about one agent CLI. Agent-specific knowledge lives only in profiles. */
export interface AgentProfile {
  id: string;
  displayName: string;
  /** Which driver talks to the agent: ACP, or the app-server protocol of the Codex CLI. */
  protocol: "acp" | "codex-app-server";
  /** Executable names searched on PATH, in order. */
  executables: readonly string[];
  versionArgs: readonly string[];
  /** The oldest version verified against this profile; older versions start with a warning. */
  minVersion: string;
  /** Arguments that start the agent's structured interface. */
  launchArgs: readonly string[];
  /** Shown when the agent is not signed in. */
  loginHint: string;
  /** Launch arguments for the generic options this agent supports; an absent entry means unsupported. */
  options: {
    addDir?(dir: string): string[];
    skipPermissions?: readonly string[];
    /** Full argument list for the agent's own non-interactive mode. */
    print?(prompt: string): string[];
  };
  /**
   * The agent's own terminal interface. Commands listed here open it on the current session,
   * with the command typed in, and return to ccish when it exits.
   */
  native?: {
    /** Arguments that open the native interface on an existing session; without a session it starts fresh. */
    resumeArgs(sessionId: string): string[];
    commands: readonly NativeCommand[];
    /** The non-interactive mode's output says the command needs the interface after all. */
    printUnavailable?(output: string): boolean;
    /**
     * Whether ccish types the command into the interface once it is idle (the default). False
     * when the interface can open on dialogs of its own, such as trusting the folder, where the typed
     * keys and Enter would answer them for the user; the confirmation then asks the user to enter it.
     */
    typeCommand?: boolean;
    /**
     * Lines that rename the session and then leave, typed into the interface opened on the session
     * out of sight (`/rename`). ccish checks the new name in the session list afterwards.
     */
    rename?(name: string): string[];
  };
  /**
   * Fresh notes for the values of one config option, read each time its picker opens, for data the
   * session's copy holds only as it was when the session started (such as how busy each model is).
   * ccish runs the agent's executable with `args`, outside the session, and gives `parse` what it
   * printed to standard output; values `parse` leaves out keep the notes they had.
   */
  configNotes?: {
    /** The ACP config category the notes are for, such as `model`. */
    category: string;
    args: readonly string[];
    /** Value → note; throws or returns nothing when the output is not what was expected. */
    parse(output: string): Readonly<Record<string, ConfigValueNote>> | undefined;
  };
  /** The agent's own mark, drawn at the top of the transcript where Claude Code draws its logo. */
  logo?: readonly LogoRow[];
  /** Session mode id → presentation. Unlisted modes fall back to a style inferred from the id. */
  modeStyles?: Readonly<Record<string, ModeStyle>>;
  /** Agent-specific protocol extensions that carry out generic operations. */
  extensions?: {
    /** Adds a message to the running turn. */
    steer?: {
      method: string;
      params(sessionId: string, prompt: readonly unknown[]): Record<string, unknown>;
      /** Whether the agent took the message into the turn. */
      accepted(result: unknown): boolean;
    };
  };
  /** Corrects handshake-derived capabilities using the agent's extension fields. */
  adjustCapabilities?(capabilities: Capabilities, handshake: Readonly<Record<string, unknown>>): Capabilities;
  createNormalizer?(context: NormalizeContext): EventNormalizer;
}
