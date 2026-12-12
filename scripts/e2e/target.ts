import type tokens from "../../src/ui/style-tokens.json";
import type { KeyName } from "../capture-claude/driver.ts";

/** What differs between the agents under test; everything else is checked the same way. */
export interface Target {
  id: string;
  name: string;
  /** A model to pick with --model and /model, and the name the footer shows for it. */
  model: { value: string; name: string };
  /** Mode labels after each Shift+Tab from the default mode, ending back at it. */
  modeCycle: { text: string; role: keyof typeof tokens.color }[];
  /** Shift+Tab presses from the default mode to plan mode. */
  planShiftTabs: number;
  /** How a plan is put to the user: a document with a review card, or a permission panel. */
  planReview: "document" | "panel";
  /** Scenarios that do not apply, with the reason. */
  skip: Record<string, string>;
  /** The agent asks before running commands in the workspace. */
  asksBeforeCommands: boolean;
  /** The profile lists commands that open the agent's own interface. */
  nativeCommands: boolean;
  /**
   * A command that opens the agent's own interface, and what shows it ran there. Without `shown`,
   * ccish opens the interface without typing the command, and the user enters it.
   */
  native: { command: string; shown?: RegExp };
  /** The agent reports session titles, and ccish can rename sessions in its records. */
  reportsTitle: boolean;
  renames: boolean;
  /** An edit the agent asks permission for, and what the file would show had it been made. */
  rejectEdit: { prompt: string; changed: RegExp };
  /** Messages sent during a turn join it (ACP steering extension). */
  steering: boolean;
  /** The profile draws the agent's own logo in the welcome area; true when left out. */
  logo?: boolean;
  /**
   * Shift+Tab presses from the default mode before the agent can ask questions (0 when left out), and
   * whether it asks multiple-choice ones (true when left out).
   */
  questions?: { shiftTabs: number; multiSelect: boolean };
  /**
   * The agent's own interface, opened without typing the command: what shows it is ready, what shows
   * it is still loading the session, and the dialogs it may open on first, with the keys a user would
   * answer them with. agy's when left out.
   */
  nativeInterface?: { ready: RegExp; loading?: RegExp; dialogs: { pattern: RegExp; keys: KeyName[] }[] };
  /** The transcript row of a plan document under review; `⏺ Plan(<name>.md)` when left out. */
  planTitle?: RegExp;
  /**
   * For `--clean-home`: the environment of an agent home without the user's own hooks, MCP servers
   * and instructions, which would otherwise reach the model and the report, and a reset that puts the
   * home's settings back before each scenario.
   */
  cleanHome?(): { env: Record<string, string>; reset(): void };
  differences: string[];
  /** The built command that knows this agent, when it is not this project's own `dist/cli.js`. */
  cli?: string;
  /** Where the report goes by default; `docs/acceptance/<id>.md` otherwise. */
  report?: string;
}
