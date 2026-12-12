import type { NativeCommand } from "../types.ts";

/**
 * Commands of Codex's own interface that the app-server has no request for. ccish's built-in
 * commands, and `/compact` and `/review`, which the driver runs over the app-server, are not listed.
 */
export const CODEX_NATIVE_COMMANDS: readonly NativeCommand[] = [
  { name: "status", description: "Show current session configuration and token usage" },
  { name: "mcp", description: "List configured MCP tools" },
  { name: "skills", description: "Use skills to improve how Codex performs specific tasks" },
  { name: "apps", description: "Manage apps" },
  { name: "plugins", description: "Browse plugins" },
  { name: "init", description: "Create an AGENTS.md file with instructions for Codex" },
  { name: "experimental", description: "Toggle experimental features" },
  { name: "feedback", description: "Send logs to maintainers" },
  { name: "logout", description: "Log out of Codex" },
];
