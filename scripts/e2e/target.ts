import type tokens from "../../src/ui/style-tokens.json";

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
  differences: string[];
  /** The built command that knows this agent, when it is not this project's own `dist/cli.js`. */
  cli?: string;
  /** Where the report goes by default; `docs/acceptance/<id>.md` otherwise. */
  report?: string;
}
