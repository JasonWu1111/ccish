import { pick } from "../../core/json.ts";
import type { AgentProfile } from "../types.ts";
import { AGY_LOGO } from "./logo.ts";
import { AGY_NATIVE_COMMANDS } from "./native.ts";
import { createAgyNormalizer } from "./normalize.ts";

export const agy: AgentProfile = {
  id: "agy",
  displayName: "Antigravity",
  protocol: "acp",
  executables: ["agy"],
  versionArgs: ["--version"],
  minVersion: "1.5.18",
  launchArgs: ["acp"],
  loginHint: "Run `agy` in a terminal and finish the Google sign-in.",
  options: {
    addDir: (dir) => ["--add-dir", dir],
    skipPermissions: ["--dangerously-skip-permissions"],
    print: (prompt) => ["-p", prompt],
  },
  native: {
    resumeArgs: (sessionId) => ["--conversation", sessionId],
    commands: AGY_NATIVE_COMMANDS,
    printUnavailable: (output) => /not available in print mode/u.test(output),
    // ACP has no rename agy implements, and its print mode has no conversation to rename.
    rename: (name) => [`/rename ${name}`, "/exit"],
  },
  logo: AGY_LOGO,
  modeStyles: { default: "manual", "accept-edits": "acceptEdits", auto: "auto", plan: "plan" },
  adjustCapabilities(capabilities, handshake) {
    const systemPromptAppend = pick(handshake, "agentCapabilities", "_meta", "antigravity", "systemPrompt", "append");
    return systemPromptAppend === true ? { ...capabilities, systemPrompt: true } : capabilities;
  },
  createNormalizer: () => createAgyNormalizer(),
};
