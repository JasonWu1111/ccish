import { padTo, paint, type Style, truncateTo, visibleWidth } from "./ansi.ts";
import { renderDiff } from "./diff.ts";
import { displayText } from "./input.ts";
import { wrapText } from "./markdown.ts";
import tokens from "./style-tokens.json" with { type: "json" };

/**
 * Panels that replace the input area for commands ccish runs itself (/tasks, /diff, /add-dir)
 * and the confirmation before opening an agent's own interface. Layouts follow the measured
 * Claude Code panels; see docs/style-spec.md.
 */

const color = tokens.color;
const glyph = tokens.glyph;
const text = tokens.text;
const secondary: Style = { fg: color["text.secondary"] };
const accent = color["accent.interactive"];
const hintStyle: Style = { ...secondary, italic: true };

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/gu, (whole, key: string) => (key in values ? String(values[key]) : whole));
}

function wrapped(content: string, width: number, style?: Style): string[] {
  // A wrapped line starts with the word after the break, not the space before it.
  return wrapText(content, Math.max(10, width)).map(
    (line) => `  ${style ? paint(line.trimStart(), style) : line.trimStart()}`,
  );
}

/** A numbered choice, as in the permission panel: the chosen one marked and in the accent colour. */
function optionRows(options: readonly string[], selected: number): string[] {
  return options.map((option, index) => {
    const number = paint(`${index + 1}.`, secondary);
    return index === selected
      ? `  ${paint(glyph.prompt, { fg: accent })} ${number} ${paint(option, { fg: accent })}`
      : `    ${number} ${option}`;
  });
}

// ---------------------------------------------------------------- /tasks

export interface TaskView {
  id: string;
  title: string;
  kind: "shell" | "agent";
  status: "running" | "completed" | "failed";
  runtime?: string;
  command?: string;
  output?: string;
}

export interface TasksPanelState {
  /** Row chosen in the list: the running tasks, then the "Earlier" row, then the earlier tasks when shown. */
  selected: number;
  earlierOpen: boolean;
  /** The task whose details are shown. */
  detail?: string;
}

/** The rows of the task list, in the order ↑/↓ moves through them. */
export function taskRows(tasks: readonly TaskView[], earlierOpen: boolean): Array<{ task?: TaskView; earlier?: true }> {
  const running = tasks.filter((task) => task.status === "running");
  const earlier = tasks.filter((task) => task.status !== "running");
  return [
    ...running.map((task) => ({ task })),
    { earlier: true as const },
    ...(earlierOpen ? earlier.map((task) => ({ task })) : []),
  ];
}

function taskLabel(task: TaskView, width: number): string {
  return `${paint(task.kind, { bold: true })}${paint(` · ${truncateTo(task.title, Math.max(10, width - task.kind.length - 10))}`, secondary)}`;
}

function renderTaskDetail(task: TaskView, width: number, rows: number): string {
  const field = (label: string, value: string) => `  ${paint(padTo(label, 10), { bold: true })}${value}`;
  const outputLines = (task.output ?? "")
    .replace(/\s+$/u, "")
    .split("\n")
    .filter((line, index, all) => line || index < all.length - 1);
  const room = Math.max(3, rows - 14);
  const shown = outputLines.length > room ? outputLines.slice(-room) : outputLines;
  const lines = [
    paint(glyph.ruleSolid.repeat(width), { fg: accent }),
    `  ${paint(truncateTo(task.title, width - 4), { fg: accent, bold: true })}`,
    `  ${paint(task.kind, secondary)}`,
    "",
    field(text.taskStatus, task.status),
    ...(task.runtime ? [field(text.taskRuntime, task.runtime)] : []),
    ...(task.command ? [field(text.taskCommand, truncateTo(task.command, width - 14))] : []),
    "",
    `  ${paint(text.taskOutput, { bold: true })}`,
    ...(shown.length > 0 && shown.some(Boolean)
      ? shown.map((line) => `  ${truncateTo(displayText(line), width - 4)}`)
      : [`  ${paint(text.taskNoOutput, secondary)}`]),
    "",
    `  ${paint(text.taskHint, hintStyle)}`,
  ];
  return lines.join("\n");
}

/** /tasks: the background work of the session; a task alone opens on its details. */
export function renderTasksPanel(
  tasks: readonly TaskView[],
  state: TasksPanelState,
  width: number,
  rows: number,
): string {
  const detail = state.detail ? tasks.find((task) => task.id === state.detail) : undefined;
  if (detail) return renderTaskDetail(detail, width, rows);
  const list = taskRows(tasks, state.earlierOpen);
  const earlierCount = tasks.filter((task) => task.status !== "running").length;
  const lines = [
    paint(glyph.ruleSolid.repeat(width), { fg: accent }),
    `  ${paint(text.tasksTitle, { fg: accent, bold: true })}`,
    "",
  ];
  if (!list.some((row) => row.task?.status === "running")) lines.push(`  ${paint(text.tasksNone, secondary)}`, "");
  list.forEach((row, index) => {
    const chosen = index === state.selected;
    if (row.earlier) {
      if (index > 0 && list[index - 1]?.task?.status === "running") lines.push("");
      const label = fill(text.tasksEarlier, { n: earlierCount });
      lines.push(chosen ? `  ${paint(`${glyph.prompt} ${label}`, { fg: accent })}` : `    ${label}`);
      return;
    }
    const task = row.task as TaskView;
    const mark = chosen ? `${paint(glyph.prompt, { fg: accent })} ` : "  ";
    const indent = task.status === "running" ? "  " : "    ";
    const status = task.status === "running" ? "" : paint(` · ${task.status}`, secondary);
    lines.push(`${indent}${mark}${taskLabel(task, width - indent.length - 2)}${status}`);
  });
  lines.push("", `  ${paint(text.tasksHint, hintStyle)}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------- /diff

export interface DiffFile {
  path: string;
  added: number;
  removed: number;
}

export interface DiffPanelState {
  files: readonly DiffFile[];
  selected: number;
  /** The file being read, with its diff rendered for the panel's width, and the first row shown. */
  view?: { path: string; rows: readonly string[]; scroll: number };
  /** Shown in place of the list, for example outside a git repository. */
  message?: string;
}

/** Rows of a file's diff as the panel shows them, for scrolling. */
export function diffViewRows(path: string, oldText: string | null, newText: string, width: number): string[] {
  return renderDiff(path, oldText, newText, undefined, { width: Math.max(20, width - 4), indent: 0 });
}

function counts(file: { added: number; removed: number }): string {
  const parts: string[] = [];
  if (file.added > 0) parts.push(paint(`+${file.added}`, { fg: color["diff.countAdded"] }));
  if (file.removed > 0) parts.push(paint(`-${file.removed}`, { fg: color["diff.countRemoved"] }));
  return parts.join(paint(" ", secondary));
}

/** Lines inside a rounded box drawn across the terminal, with a close mark in the top border. */
function boxed(content: readonly string[], width: number): string {
  const inner = Math.max(10, width - 4);
  const top = `╭${glyph.ruleSolid.repeat(inner)}${paint(glyph.panelClose, secondary)}${glyph.ruleSolid}╮`;
  const body = content.map((line) => `│ ${padTo(truncateTo(line, inner), inner)} │`);
  return [top, ...body, `╰${glyph.ruleSolid.repeat(width - 2)}╯`].join("\n");
}

/** Visible diff rows of the file view for a terminal of `rows` rows. */
export function diffViewRoom(rows: number): number {
  return Math.max(3, rows - 14);
}

/** /diff: the uncommitted changes, file by file; Enter opens a file's diff. */
export function renderDiffPanel(state: DiffPanelState, width: number, rows: number): string {
  const inner = Math.max(10, width - 4);
  const added = state.files.reduce((sum, file) => sum + file.added, 0);
  const removed = state.files.reduce((sum, file) => sum + file.removed, 0);
  const content = [`${text.diffTitle}${paint(text.diffSource, secondary)}`, ""];
  if (state.message !== undefined || state.files.length === 0) {
    content.push(
      paint(state.message ?? text.diffNone, secondary),
      "",
      paint(text.diffListHint.split(" · ").at(-1) ?? "", secondary),
    );
    return boxed(content, width);
  }
  const summary = fill(state.files.length === 1 ? text.diffFiles : text.diffFilesPlural, { n: state.files.length });
  content.push(`${paint(`${summary} `, secondary)}${counts({ added, removed })}`, "");
  if (state.view) {
    const room = diffViewRoom(rows);
    content.push(
      paint(truncateTo(state.view.path, inner), { bold: true }),
      paint(glyph.ruleSolid.repeat(inner), secondary),
      ...state.view.rows.slice(state.view.scroll, state.view.scroll + room),
      "",
      paint(text.diffViewHint, secondary),
    );
    return boxed(content, width);
  }
  const room = Math.max(3, rows - 12);
  const first = Math.min(Math.max(0, state.selected - room + 1), Math.max(0, state.files.length - room));
  state.files.slice(first, first + room).forEach((file, offset) => {
    const right = counts(file);
    const chosen = first + offset === state.selected;
    const name = truncateTo(file.path, inner - visibleWidth(right) - 4);
    const left = chosen ? paint(`${glyph.prompt} ${name}`, { inverse: true }) : `  ${name}`;
    const gap = Math.max(1, inner - visibleWidth(left) - visibleWidth(right));
    content.push(`${left}${" ".repeat(gap)}${right}`);
  });
  content.push("", paint(text.diffListHint, secondary));
  return boxed(content, width);
}

// ---------------------------------------------------------------- /add-dir

/** /add-dir without a path: a box to type one into. The cursor position is relative to the first line. */
export function renderAddDirInput(
  agentName: string,
  value: string,
  cursorColumn: number,
  width: number,
): { text: string; cursor: { row: number; col: number } } {
  const inner = Math.max(10, width - 6);
  const shown = value === "" ? paint(text.addDirPlaceholder, { dim: true }) : truncateTo(displayText(value), inner - 2);
  const border: Style = { fg: accent };
  const lines = [
    paint(glyph.ruleSolid.repeat(width), { fg: accent }),
    `  ${paint(text.addDirTitle, { fg: accent, bold: true })}`,
    "",
    ...wrapped(fill(text.addDirBody, { agent: agentName }), width - 4, secondary),
    "",
    `  ${text.addDirLabel}`,
    `  ${paint(`╭${glyph.ruleSolid.repeat(inner)}╮`, border)}`,
    `  ${paint("│", border)} ${padTo(shown, inner - 1)}${paint("│", border)}`,
    `  ${paint(`╰${glyph.ruleSolid.repeat(inner)}╯`, border)}`,
    "",
    `  ${paint(text.addDirInputHint, hintStyle)}`,
  ];
  const boxRow = lines.findIndex((line) => line.includes("│"));
  return { text: lines.join("\n"), cursor: { row: boxRow, col: 4 + Math.min(cursorColumn, inner - 2) } };
}

/** /add-dir with a path: whether to add it. */
export function renderAddDirConfirm(agentName: string, path: string, selected: number, width: number): string {
  return [
    paint(glyph.ruleSolid.repeat(width), { fg: accent }),
    `  ${paint(text.addDirTitle, { fg: accent, bold: true })}`,
    "",
    `  ${paint(truncateTo(path, width - 4), { fg: accent })}`,
    "",
    ...wrapped(fill(text.addDirBody, { agent: agentName }), width - 4, secondary),
    "",
    ...optionRows([text.addDirYes, text.addDirNo], selected),
    "",
    `  ${paint(text.confirmHint, hintStyle)}`,
  ].join("\n");
}

// ---------------------------------------------------------------- opening the agent's interface

/**
 * Asks before handing the terminal to the agent's own interface, in the confirmation dialog style.
 * `typed` says whether ccish types the command in there or the user does.
 */
export function renderHandoffConfirm(
  agentName: string,
  command: string,
  selected: number,
  width: number,
  typed = true,
): string {
  const warning = color["status.warning"];
  return [
    paint(glyph.ruleSolid.repeat(width), { fg: warning }),
    `  ${paint(fill(text.handoffTitle, { agent: agentName }), { fg: warning, bold: true })}`,
    "",
    ...wrapped(fill(typed ? text.handoffBody : text.handoffBodyUntyped, { agent: agentName, command }), width - 4),
    "",
    ...optionRows([fill(text.handoffYes, { agent: agentName }), text.handoffNo], selected),
    "",
    `  ${paint(text.confirmHint, secondary)}`,
  ].join("\n");
}
