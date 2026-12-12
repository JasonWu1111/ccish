import { agy } from "./agy/profile.ts";
import { codex } from "./codex/profile.ts";
import type { AgentProfile } from "./types.ts";

/** The agents ccish supports out of the box; a distribution can add more through `run({ agents })`. */
export const BUILTIN_AGENTS: readonly AgentProfile[] = [agy, codex];
