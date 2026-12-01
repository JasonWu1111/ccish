import { describe, expect, it } from "vitest";
import { initialTranscript, reduce, type Transcript } from "../core/transcript.ts";
import { paint, stripAnsi, visibleWidth } from "./ansi.ts";
import {
  builtinCommands,
  type CommandContext,
  contextReport,
  helpReport,
  menuCommands,
  type NativeCommandInfo,
  resolveInput,
} from "./commands.ts";
import { renderLocalCommand, renderOptionPicker } from "./render.ts";

const MODEL_VALUES = [
  { value: "gemini-4-neon", name: "Gemini 4 Neon" },
  { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
];
const EFFORT_VALUES = [
  { value: "low", name: "low" },
  { value: "high", name: "high" },
];
const NATIVE: NativeCommandInfo[] = [
  { name: "usage", description: "View model quota usage", aliases: ["quota"], print: true },
  { name: "compact", description: "Native compact" },
  { name: "mcp", description: "Manage MCP servers" },
];

function session(withOptions: boolean): Transcript {
  let state = reduce(initialTranscript(), {
    type: "session_ready",
    sessionId: "s",
    config: withOptions
      ? [
          { id: "model", name: "Model", category: "model", currentValue: "gemini-4-neon", values: MODEL_VALUES },
          {
            id: "thought_level",
            name: "Effort",
            category: "thought_level",
            currentValue: "high",
            values: EFFORT_VALUES,
          },
        ]
      : [],
  });
  state = reduce(state, { type: "commands", commands: [{ name: "compact", description: "Compact" }] });
  return state;
}

const context = (transcript: Transcript): CommandContext => ({ transcript, agentName: "Antigravity", native: NATIVE });

describe("resolveInput", () => {
  const ctx = context(session(true));

  it("sends plain text and advertised agent commands to the agent", () => {
    expect(resolveInput("hello", ctx)).toEqual({ kind: "prompt", text: "hello" });
    expect(resolveInput("/compact now", ctx)).toEqual({ kind: "agent_command", text: "/compact now" });
  });

  it("opens a picker for /model and /effort and sets values given as arguments", () => {
    expect(resolveInput("/model", ctx)).toEqual({ kind: "picker", optionId: "model" });
    expect(resolveInput("/effort", ctx)).toEqual({ kind: "picker", optionId: "thought_level" });
    expect(resolveInput("/model Gemini 3.8 Flash", ctx)).toEqual({
      kind: "set_option",
      command: "/model Gemini 3.8 Flash",
      optionId: "model",
      value: "gemini-3.8-flash",
      name: "Gemini 3.8 Flash",
    });
    expect(resolveInput("/effort low", ctx)).toMatchObject({
      kind: "set_option",
      optionId: "thought_level",
      value: "low",
    });
    expect(resolveInput("/model nope", ctx)).toMatchObject({ kind: "local_error" });
  });

  it("handles /clear, /context and /help locally", () => {
    expect(resolveInput("/clear", ctx)).toEqual({ kind: "clear" });
    expect(resolveInput("/context", ctx)).toEqual({ kind: "context" });
    expect(resolveInput("/help", ctx)).toEqual({ kind: "help" });
    expect(resolveInput("/exit", ctx)).toEqual({ kind: "exit" });
  });

  it("opens native-interface commands, including aliases, unless the agent advertises them", () => {
    expect(resolveInput("/usage", ctx)).toEqual({ kind: "native", text: "/usage", print: true });
    expect(resolveInput("/quota", ctx)).toEqual({ kind: "native", text: "/quota", print: true });
    expect(resolveInput("/mcp", ctx)).toEqual({ kind: "native", text: "/mcp", print: false });
    expect(resolveInput("/compact", ctx)).toEqual({ kind: "agent_command", text: "/compact" });
  });

  it("keeps unknown slash commands away from the agent", () => {
    expect(resolveInput("/nope", ctx)).toEqual({
      kind: "local_error",
      command: "/nope",
      message: "Unknown command: /nope",
    });
  });

  it("offers option commands only when the agent exposes the option", () => {
    const bare = context(session(false));
    expect(builtinCommands(bare.transcript).map((c) => c.name)).not.toContain("model");
    expect(builtinCommands(bare.transcript).map((c) => c.name)).not.toContain("effort");
    expect(resolveInput("/effort", bare)).toMatchObject({ kind: "local_error" });
  });
});

describe("menuCommands", () => {
  it("lists built-ins, then agent commands, then native commands, without duplicates", () => {
    const names = menuCommands(context(session(true))).map((c) => c.name);
    expect(names.slice(0, 2)).toEqual(["model", "effort"]);
    expect(names.indexOf("compact")).toBeLessThan(names.indexOf("usage"));
    expect(names.filter((name) => name === "compact")).toHaveLength(1);
    const menu = menuCommands(context(session(true)));
    // A command that only prints is run in place; one that needs the interface says it opens it.
    expect(menu.find((c) => c.name === "usage")?.description).toBe("View model quota usage");
    expect(menu.find((c) => c.name === "mcp")?.description).toBe("Manage MCP servers · opens Antigravity");
  });
});

describe("reports", () => {
  it("formats context usage with the percentage and what is left", () => {
    const withUsage = reduce(session(true), { type: "usage", used: 19_927, size: 1_048_576 });
    expect(contextReport(withUsage)).toBe("Context: 19,927 / 1,048,576 tokens (1.9%) · 1,028,649 left");
    expect(contextReport(session(true))).toBe("The agent has not reported context usage yet.");
  });

  it("lists commands, native commands and keys in /help", () => {
    const help = helpReport(context(session(true)));
    expect(help).toContain("/effort");
    expect(help).toContain("Antigravity commands: /compact");
    expect(help).toContain("Run by Antigravity and shown here: /usage");
    expect(help).toMatch(/Opened in Antigravity's own interface[^\n]*\n {2}\/compact \/mcp/u);
    expect(help).toContain("Shift+Tab mode");
  });
});

describe("config_value", () => {
  it("updates one option without dropping the rest of the config", () => {
    const next = reduce(session(true), { type: "config_value", id: "model", value: "gemini-3.8-flash" });
    expect(next.config[0]).toMatchObject({ currentValue: "gemini-3.8-flash", values: MODEL_VALUES });
  });
});

describe("local command rendering", () => {
  it("echoes the command and shows multi-line results under the connector", () => {
    const lines = stripAnsi(renderLocalCommand("/help", "Commands\n  /model", "info", 40)).split("\n");
    expect(lines[0]?.startsWith("❯ /help")).toBe(true);
    expect(lines.slice(1)).toEqual(["  ⎿  Commands", "       /model"]);
  });

  it("lists option values with the current one checked and the selection marked", () => {
    const text = { title: "Select model", subtitle: "Switch the model for this session." };
    const lines = stripAnsi(renderOptionPicker(text, MODEL_VALUES, "gemini-4-neon", 1, 40)).split("\n");
    expect(lines[1]).toBe("  Select model");
    expect(lines[2]).toBe("  Switch the model for this session.");
    expect(lines).toContain("    1.  Gemini 4 Neon ✔");
    expect(lines).toContain("  ❯ 2.  Gemini 3.8 Flash");
    expect(lines.at(-1)).toBe("  Enter to confirm · Esc to cancel");
  });

  it("draws the current value green, the selection in the accent color and the hint in italics", () => {
    const text = { title: "Select model", subtitle: "Switch the model for this session." };
    const picker = renderOptionPicker(text, MODEL_VALUES, "gemini-4-neon", 1, 40);
    expect(picker).toContain(paint("Gemini 4 Neon", { fg: "#4eba65" }));
    expect(picker).toContain(paint("✔", { fg: "#4eba65" }));
    expect(picker).toContain(paint("Gemini 3.8 Flash", { fg: "#b1b9f9" }));
    expect(picker).toContain(paint("Enter to confirm · Esc to cancel", { fg: "#999999", italic: true }));
  });

  const DESCRIBED = [
    { value: "neon", name: "Gemini 4 Neon", description: "Most capable", note: { text: "load 34%" } },
    {
      value: "flash",
      name: "Gemini 3.8 Flash",
      description: "Fast and cheap for everyday tasks",
      note: { text: "load 213%", tone: "warning" as const },
    },
    { value: "lite", name: "Lite" },
  ];

  it("puts descriptions and notes in a column after the longest name, wrapping within it", () => {
    const text = { title: "Select model", subtitle: "Switch the model for this session." };
    const picker = renderOptionPicker(text, DESCRIBED, "neon", 0, 60);
    const lines = stripAnsi(picker).split("\n");
    // Names start at column 8; the description column follows the longest name ("Gemini 3.8 Flash") and two spaces.
    expect(lines).toContain("  ❯ 1.  Gemini 4 Neon ✔   Most capable · load 34%");
    const flash = lines.findIndex((line) => line.startsWith("    2.  Gemini 3.8 Flash  Fast and cheap"));
    expect(flash).toBeGreaterThan(0);
    expect(lines[flash + 1]).toBe(`${" ".repeat(26)}· load 213%`);
    expect(lines).toContain("    3.  Lite");
    expect(picker).toContain(paint("load 213%", { fg: "#ffc107" }));
    expect(picker).toContain(paint("load 34%", { fg: "#999999" }));
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(60);
  });

  it("moves descriptions under the names when the column would be too narrow", () => {
    const text = { title: "Select model", subtitle: "Switch the model for this session." };
    const lines = stripAnsi(renderOptionPicker(text, DESCRIBED, "neon", 0, 40)).split("\n");
    const flash = lines.indexOf("    2.  Gemini 3.8 Flash");
    expect(flash).toBeGreaterThan(0);
    expect(lines[flash + 1]).toBe(`${" ".repeat(8)}Fast and cheap for everyday`);
    expect(lines[flash + 2]).toBe(`${" ".repeat(8)}tasks · load 213%`);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(40);
  });

  it("wraps a note with the separator before it as one piece", () => {
    const text = { title: "Select model", subtitle: "Switch the model for this session." };
    const values = [
      { value: "busy", name: "Busy", description: "support reasoning, beta.", note: { text: "load 128%" } },
    ];
    // The column is 32 wide: "… beta. · load" would fit and leave "128%" alone on the next row.
    const lines = stripAnsi(renderOptionPicker(text, values, undefined, 0, 46)).split("\n");
    const row = lines.findIndex((line) => line.startsWith("  ❯ 1.  Busy  "));
    expect(lines.slice(row, row + 2).map((line) => line.slice(14))).toEqual([
      "support reasoning, beta.",
      "· load 128%",
    ]);
    expect(lines.join("\n")).not.toContain("\u00a0");
  });
});

describe("commands ccish runs itself", () => {
  it("offers /copy, /diff and /tasks always, and /add-dir when the agent can take a directory", () => {
    const ctx = context(session(true));
    expect(resolveInput("/copy", ctx)).toEqual({ kind: "copy" });
    expect(resolveInput("/diff", ctx)).toEqual({ kind: "diff" });
    expect(resolveInput("/tasks", ctx)).toEqual({ kind: "tasks" });
    expect(resolveInput("/add-dir ../x", ctx).kind).toBe("local_error");
    const withDirs = { ...ctx, canAddDirectory: true };
    expect(resolveInput("/add-dir ../x", withDirs)).toEqual({ kind: "add_dir", path: "../x" });
    expect(resolveInput("/add-dir", withDirs)).toEqual({ kind: "add_dir" });
    expect(menuCommands(withDirs).map((command) => command.name)).toEqual(
      expect.arrayContaining(["add-dir", "copy", "diff", "tasks"]),
    );
  });
});

describe("/rename", () => {
  const renaming = (transcript: Transcript): CommandContext => ({ ...context(transcript), canRename: true });

  it("renames when the agent can, with the name on one line", () => {
    const ctx = renaming(initialTranscript());
    expect(resolveInput("/rename  Terminal\nlayout ", ctx)).toEqual({ kind: "rename", name: "Terminal layout" });
    expect(resolveInput("/rename", ctx)).toEqual({ kind: "rename" });
    expect(menuCommands(ctx).some((command) => command.name === "rename")).toBe(true);
  });

  it("is not offered otherwise", () => {
    const ctx = context(initialTranscript());
    expect(resolveInput("/rename x", ctx).kind).not.toBe("rename");
    expect(builtinCommands(initialTranscript()).some((command) => command.name === "rename")).toBe(false);
  });
});
