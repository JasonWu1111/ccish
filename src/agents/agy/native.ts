import type { NativeCommand } from "../types.ts";

/**
 * Commands agy implements only in its own terminal interface (agy 1.5.19). Commands ccish
 * handles itself (such as /copy, /diff and /tasks) and commands agy advertises over ACP are not
 * listed; /add-dir stays for agents that cannot add directories to a running session. Those marked `print` only
 * report something and also run in `agy -p` (checked against 1.5.19); commands that manage
 * settings, need the current conversation or open a view of their own keep the interface.
 */
export const AGY_NATIVE_COMMANDS: readonly NativeCommand[] = [
  { name: "add-dir", description: "Add a directory to the workspace" },
  { name: "agents", description: "List available custom agents", print: true },
  { name: "artifact", description: "View and review artifacts" },
  { name: "btw", description: "Ask a side question without interrupting the task" },
  { name: "changelog", description: "Show release notes and changes" },
  { name: "codesearch", description: "Search code in the workspace", aliases: ["cs"] },
  { name: "config", description: "Open settings panel", aliases: ["settings"] },
  { name: "credits", description: "Show remaining credits", print: true },
  { name: "feedback", description: "Submit feedback" },
  { name: "fork", description: "Create a branch of the conversation", aliases: ["branch"] },
  { name: "hooks", description: "Manage hook configurations" },
  { name: "keybindings", description: "Set custom keybindings" },
  { name: "logout", description: "Log out" },
  { name: "mcp", description: "Manage MCP servers" },
  { name: "open", description: "Open a file or view opened and edited files" },
  { name: "permissions", description: "Manage tool permissions" },
  { name: "plugin", description: "Manage plugins", print: true },
  { name: "projects", description: "Create and edit projects" },
  { name: "record", description: "Dictate a prompt with the microphone" },
  { name: "remote-control", description: "Turn on remote control for this session" },
  { name: "rename", description: "Rename the current conversation" },
  { name: "resume", description: "Browse and resume past conversations", aliases: ["switch"] },
  { name: "rewind", description: "Rewind the conversation to a previous message", aliases: ["undo"] },
  { name: "skills", description: "List available skills", print: true },
  { name: "statusline", description: "Toggle the status line" },
  { name: "thinking", description: "Toggle streaming the full thinking" },
  { name: "title", description: "Toggle the custom terminal window title" },
  { name: "usage", description: "View model quota usage", print: true, aliases: ["quota"] },
  { name: "voice", description: "Dictate a prompt or talk by voice" },
];
