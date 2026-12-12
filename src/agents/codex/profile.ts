import type { AgentProfile } from "../types.ts";
import { CODEX_LOGO } from "./logo.ts";
import { CODEX_NATIVE_COMMANDS } from "./native.ts";

export const codex: AgentProfile = {
  id: "codex",
  displayName: "Codex",
  protocol: "codex-app-server",
  executables: ["codex"],
  versionArgs: ["--version"],
  minVersion: "0.169.0",
  launchArgs: ["app-server"],
  loginHint: "Run `codex login` in a terminal and finish the sign-in.",
  options: {
    // The app-server takes no approval flags; these config overrides are what `codex`'s own
    // `--dangerously-bypass-approvals-and-sandbox` sets.
    skipPermissions: ["-c", 'approval_policy="never"', "-c", 'sandbox_mode="danger-full-access"'],
    print: (prompt) => ["exec", prompt],
  },
  native: {
    // Without the shared background server: that server keeps the thread open after Codex's
    // interface exits, and ccish could then not load the session again ("already has an active writer").
    resumeArgs: (sessionId) => ["resume", sessionId, "--no-daemon"],
    commands: CODEX_NATIVE_COMMANDS,
    // Codex's interface can open on dialogs of its own, such as trusting the folder.
    typeCommand: false,
  },
  logo: CODEX_LOGO,
  modeStyles: {
    "read-only": "manual",
    auto: "acceptEdits",
    "auto-review": "auto",
    plan: "plan",
    "full-access": "bypass",
  },
};
