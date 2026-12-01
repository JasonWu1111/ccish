/**
 * The library side of ccish: run the command with agents of your own, and the types a profile is
 * written against. See `ccish/testing` for replaying recorded sessions in tests.
 */
export type {
  AgentProfile,
  EventNormalizer,
  LogoRow,
  ModeStyle,
  NativeCommand,
  NormalizeContext,
} from "./agents/types.ts";
export { type RunOptions, run } from "./cli/run.ts";
export type { Capabilities } from "./core/capabilities.ts";
export type {
  AgentEvent,
  ConfigOption,
  ConfigValue,
  ConfigValueNote,
  SessionSummary,
  ToolCallFields,
} from "./core/events.ts";
export { flag, isRecord, type JsonRecord, pick } from "./core/json.ts";
export type { Attachment } from "./core/prompt.ts";
export type { ToolItem, Transcript } from "./core/transcript.ts";
