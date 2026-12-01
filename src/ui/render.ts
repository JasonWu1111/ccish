import { basename } from "node:path";
import wrapAnsi from "wrap-ansi";
import type { ModeStyle } from "../agents/types.ts";
import type { AvailableCommand, ConfigValue, PermissionOption, PlanEntry } from "../core/events.ts";
import type { Attachment } from "../core/prompt.ts";
import type { Answer, Question } from "../core/question.ts";
import { displayPath, summarizeTool } from "../core/tool-summary.ts";
import type { ToolItem } from "../core/transcript.ts";
import {
  cleanOutput,
  expandTabs,
  padTo,
  paint,
  type Style,
  truncateTo,
  visibleWidth,
  withBackground,
  wrapStyled,
} from "./ansi.ts";
import type { Block } from "./blocks.ts";
import { diffStats, renderDiff } from "./diff.ts";
import { cursorCell, displayText, type EditorRow, type EditorState, EMPTY_EDITOR, layoutRows } from "./input.ts";
import { renderInlineMarkdown, renderMarkdown, renderMarkdownBlocks, wrapText } from "./markdown.ts";
import tokens from "./style-tokens.json" with { type: "json" };

const color = tokens.color;
const glyph = tokens.glyph;
const RESULT_INDENT = " ".repeat(tokens.layout.resultBodyCol);
const BODY_INDENT = " ".repeat(tokens.layout.bodyCol);
const secondary: Style = { fg: color["text.secondary"] };
const BASH_HEAD_LINES = tokens.layout.bashOutputHeadLines;

export interface RenderContext {
  cwd: string;
  width: number;
  /** Terminal height; tall previews are shortened to fit it. */
  rows?: number;
  agentName: string;
  /** Animation step; pending tool dots and the spinner read it. */
  tick: number;
}

/** Present/past verb pairs for the working line and the turn summary. */
const VERBS: readonly (readonly [string, string])[] = [
  ["Working", "Worked"],
  ["Thinking", "Thought"],
  ["Pondering", "Pondered"],
  ["Brewing", "Brewed"],
  ["Crafting", "Crafted"],
  ["Weaving", "Wove"],
  ["Tinkering", "Tinkered"],
  ["Mulling", "Mulled"],
  ["Composing", "Composed"],
  ["Assembling", "Assembled"],
  ["Sketching", "Sketched"],
  ["Simmering", "Simmered"],
  ["Percolating", "Percolated"],
  ["Untangling", "Untangled"],
  ["Polishing", "Polished"],
];

function hash(text: string): number {
  let value = 0;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) >>> 0;
  return value;
}

export function verbFor(seed: string): readonly [string, string] {
  return VERBS[hash(seed) % VERBS.length] ?? ["Working", "Worked"];
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function truncate(text: string, width: number): string {
  return truncateTo(text, width, glyph.ellipsis);
}

/** A body under the `⎿` connector: the first line hangs off the connector, the rest carry their own indent. */
function underConnector(first: string, rest: string[] = []): string[] {
  return [`${paint(glyph.resultConnector, secondary)}${first}`, ...rest];
}

function countPhrase(count: number, singular: string, plural: string): string {
  return `${paint(String(count), { ...secondary, bold: true })}${paint(` ${count === 1 ? singular : plural}`, secondary)}`;
}

/** Rows under a user message for what was sent with it: images by placeholder, files with their size. */
function attachmentRows(attachments: readonly Attachment[], width: number): string[] {
  const room = Math.max(10, width - RESULT_INDENT.length);
  return attachments.map((attachment) => {
    if (attachment.kind === "image")
      return `${paint(glyph.resultConnector, secondary)}${truncate(attachment.label, room)}`;
    const template = attachment.kind === "directory" ? tokens.text.attachmentList : tokens.text.attachmentRead;
    const [before = "", after = ""] = template.split("{path}");
    const count = attachment.lines !== undefined ? after.replace("{n}", String(attachment.lines)) : "";
    const path = truncate(attachment.label, room - visibleWidth(before) - visibleWidth(count));
    return `${paint(`${glyph.resultConnector}${before}`, secondary)}${paint(path, { ...secondary, bold: true })}${paint(count, secondary)}`;
  });
}

export function renderUser(text: string, width: number, attachments: readonly Attachment[] = []): string {
  const prompt = paint(`${glyph.prompt} `, { fg: color["userMessage.prompt"] });
  const body: Style = { fg: color["userMessage.text"] };
  const out: string[] = [];
  text
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .forEach((line, lineIndex) => {
      const chunks = line === "" ? [""] : wrapText(renderInlineMarkdown(line, body), width - 2);
      chunks.forEach((chunk, chunkIndex) => {
        const lead = lineIndex === 0 && chunkIndex === 0 ? prompt : "  ";
        out.push(withBackground(`${lead}${chunk}`, color["userMessage.bg"], width));
      });
    });
  out.push(...attachmentRows(attachments, width));
  return out.join("\n");
}

/** A piece of the transcript printed on its own; `gap` asks for one blank line above it. */
export interface TranscriptPart {
  key: string;
  text: string;
  gap: boolean;
}

/**
 * An assistant message split at its top-level Markdown blocks, so the finished blocks of a
 * streaming message can be printed while the last one is still growing. The first part carries
 * the bullet; joined according to `gap` the parts equal `renderAssistant`.
 */
export function assistantParts(key: string, text: string, width: number): TranscriptPart[] {
  const parts = renderMarkdownBlocks(expandTabs(text.trim()), width - BODY_INDENT.length);
  return parts.map((part, index) => ({
    key: index === 0 ? key : `${key}#${index}`,
    gap: index === 0 ? true : part.gap,
    text: part.lines
      .map((line, lineIndex) => {
        if (index === 0 && lineIndex === 0)
          return `${paint(glyph.messageBullet, { fg: color["text.primary"] })} ${line}`;
        return line === "" ? "" : `${BODY_INDENT}${line}`;
      })
      .join("\n"),
  }));
}

export function joinParts(parts: readonly TranscriptPart[]): string {
  return parts.map((part, index) => (index > 0 && part.gap ? `\n${part.text}` : part.text)).join("\n");
}

export function renderAssistant(text: string, width: number): string {
  return joinParts(assistantParts("assistant", text, width));
}

function dotColor(item: ToolItem): string {
  if (item.background && item.status === "in_progress") return color["status.success"];
  if (item.rejected || item.status === "failed") return color["status.rejected"];
  if (item.status === "completed") return color["status.success"];
  return color["text.secondary"];
}

function toolTitle(item: ToolItem, context: RenderContext, blinking: boolean): string {
  const summary = summarizeTool(item, context.cwd);
  const dot = blinking && Math.floor(context.tick / 5) % 2 === 1 ? " " : glyph.messageBullet;
  const label = paint(summary.label, { bold: true });
  const room = context.width - visibleWidth(summary.label) - 5;
  const argument = summary.argument
    ? `(${truncate(summary.argument.replace(/\s*\n\s*/gu, " "), Math.max(room, 10))})`
    : "";
  return `${paint(dot, { fg: dotColor(item) })} ${label}${argument}`;
}

function textOutput(item: ToolItem): string | undefined {
  const texts = item.content.flatMap((content) => (content.type === "text" ? [content.text] : []));
  return texts.length > 0 ? cleanOutput(texts.join("\n")) : undefined;
}

/** Output lines wrapped to the result column so none runs past the terminal edge. */
function resultRows(lines: string[], width: number): string[] {
  return lines.flatMap((line) => wrapStyled(line, Math.max(10, width - RESULT_INDENT.length)));
}

function folded(text: string, headLines: number): string[] {
  const lines = text.replace(/\n+$/u, "").split("\n");
  if (lines.length <= headLines + 1) return lines;
  const hidden = lines.length - headLines;
  return [...lines.slice(0, headLines), paint(`${glyph.ellipsis} +${hidden} lines (ctrl+o to expand)`, { dim: true })];
}

function editBody(item: ToolItem, context: RenderContext): string[] {
  const diffs = item.content.flatMap((content) => (content.type === "diff" ? [content] : []));
  const path = displayPath(diffs[0]?.path ?? item.locations[0]?.path ?? item.title, context.cwd);
  if (item.rejected) {
    const rows = diffs.flatMap((d) =>
      renderDiff(d.path, d.oldText, d.newText, d.startLine, { width: context.width, declined: true }),
    );
    return underConnector(
      `${paint("Rejected update to ", secondary)}${paint(path, { ...secondary, bold: true })}`,
      rows,
    );
  }
  if (diffs.length === 0) return underConnector(paint(item.status === "completed" ? "Updated" : "Failed", secondary));
  const stats = diffs.reduce(
    (sum, d) => {
      const s = diffStats(d.oldText, d.newText);
      return { added: sum.added + s.added, removed: sum.removed + s.removed };
    },
    { added: 0, removed: 0 },
  );
  const parts: string[] = [];
  if (stats.added > 0)
    parts.push(`Added ${paint(String(stats.added), { bold: true })} ${stats.added === 1 ? "line" : "lines"}`);
  if (stats.removed > 0) {
    const word = stats.removed === 1 ? "line" : "lines";
    parts.push(`${parts.length ? "removed" : "Removed"} ${paint(String(stats.removed), { bold: true })} ${word}`);
  }
  const rows = diffs.flatMap((d) => renderDiff(d.path, d.oldText, d.newText, d.startLine, { width: context.width }));
  return underConnector(parts.join(", ") || "No changes", rows);
}

/** Rows of a document the agent wrote for the user before folding. */
const DOCUMENT_HEAD_LINES = 12;

function documentBody(markdown: string, context: RenderContext, expanded: boolean): string[] {
  const rows = renderMarkdown(markdown, context.width - RESULT_INDENT.length);
  const shown =
    expanded || rows.length <= DOCUMENT_HEAD_LINES + 1
      ? rows
      : [
          ...rows.slice(0, DOCUMENT_HEAD_LINES),
          paint(`${glyph.ellipsis} +${rows.length - DOCUMENT_HEAD_LINES} lines (ctrl+o to expand)`, { dim: true }),
        ];
  const [first = "", ...rest] = shown;
  return underConnector(
    first,
    rest.map((row) => (row === "" ? "" : `${RESULT_INDENT}${row}`)),
  );
}

function commandBody(item: ToolItem, expanded: boolean, width: number): string[] {
  const output = textOutput(item);
  const exitCode = item.summary?.exitCode;
  const lines: string[] = [];
  if (exitCode !== undefined && exitCode !== 0)
    lines.push(paint(`Error: Exit code ${exitCode}`, { fg: color["status.rejected"] }));
  if (output) lines.push(...(expanded ? output.split("\n") : folded(output, BASH_HEAD_LINES)));
  if (lines.length === 0) lines.push(paint("(No output)", secondary));
  const [first = "", ...rest] = resultRows(lines, width);
  return underConnector(
    first,
    rest.map((line) => `${RESULT_INDENT}${line}`),
  );
}

function genericBody(item: ToolItem, expanded: boolean, width: number): string[] {
  const output = textOutput(item);
  if (!output) return [];
  const [first = "", ...rest] = resultRows(expanded ? output.split("\n") : folded(output, BASH_HEAD_LINES), width);
  return underConnector(
    first,
    rest.map((line) => `${RESULT_INDENT}${line}`),
  );
}

export function renderTool(
  item: ToolItem,
  context: RenderContext,
  options: { awaiting: boolean; expanded?: boolean },
): string {
  const open = item.status === "pending" || item.status === "in_progress";
  const lines = [toolTitle(item, context, open && !options.awaiting && !item.background)];
  if (options.awaiting) lines.push(...underConnector(paint("Waiting…", secondary)));
  else if (item.background && open) lines.push(...underConnector(paint(tokens.text.backgroundRunning, secondary)));
  else if (item.interrupted) lines.push(...underConnector(paint("Interrupted", secondary)));
  else if (item.rejected && item.toolKind !== "edit") lines.push(...underConnector(paint("Rejected", secondary)));
  else if (item.summary?.document)
    lines.push(...documentBody(item.summary.document.markdown, context, options.expanded === true));
  else if (item.toolKind === "edit" || item.toolKind === "delete" || item.toolKind === "move") {
    if (!open) lines.push(...editBody(item, context));
  } else if (item.toolKind === "execute") {
    if (!open) lines.push(...commandBody(item, options.expanded === true, context.width));
    else lines.push(...underConnector(paint("Running…", secondary)));
  } else if (!open) lines.push(...genericBody(item, options.expanded === true, context.width));
  return lines.join("\n");
}

export function renderReads(items: readonly ToolItem[]): string {
  const reads = items.filter((item) => item.toolKind === "read").length;
  const searches = items.filter((item) => item.toolKind === "search").length;
  const done = items.every((item) => item.status === "completed" || item.status === "failed");
  const parts: string[] = [];
  if (reads > 0) parts.push(`${paint(done ? "Read " : "Reading ", secondary)}${countPhrase(reads, "file", "files")}`);
  if (searches > 0) {
    const verb = done
      ? parts.length
        ? "searched for "
        : "Searched for "
      : parts.length
        ? "searching for "
        : "Searching for ";
    parts.push(`${paint(verb, secondary)}${countPhrase(searches, "pattern", "patterns")}`);
  }
  const tail = done ? " (ctrl+o to expand)" : glyph.ellipsis;
  return `${BODY_INDENT}${parts.join(paint(", ", secondary))}${paint(tail, secondary)}`;
}

export function renderTurnEnd(block: Extract<Block, { kind: "turn_end" }>, context: RenderContext): string {
  const { item } = block;
  if (item.stopReason === "cancelled") {
    return underConnector(paint(`Interrupted · What should ${context.agentName} do instead?`, secondary)).join("\n");
  }
  const [, past] = verbFor(item.id);
  const background = item.background ? ` · ${plural(item.background, "shell")} still running` : "";
  const line = paint(
    `${glyph.turnComplete} ${past} for ${formatDuration(item.elapsedMs)} · done ${formatClock(item.at)}${background}`,
    secondary,
  );
  const reasons: Record<string, string> = {
    max_tokens: "Stopped at the response token limit.",
    max_turn_requests: "Stopped at the request limit for one turn.",
    refusal: `${context.agentName} declined to continue.`,
  };
  const reason = reasons[item.stopReason];
  return reason ? `${line}\n${paint(reason, { fg: color["status.warning"] })}` : line;
}

export function renderNotice(block: Extract<Block, { kind: "notice" }>, width: number): string {
  const lines = block.text.split("\n").flatMap((line) => wrapText(line, width - 2));
  if (block.tone === "warning") {
    // Warnings read like Claude Code's: `⚠` and the text in the warning colour.
    const fg = color["status.warning"];
    return lines
      .map((line, i) => paint(i === 0 ? `${glyph.warning} ${line}` : `${BODY_INDENT}${line}`, { fg }))
      .join("\n");
  }
  const tone = block.tone === "error" ? color["status.rejected"] : color["text.secondary"];
  return lines
    .map((line, i) => (i === 0 ? `${paint(glyph.messageBullet, { fg: tone })} ${line}` : `${BODY_INDENT}${line}`))
    .join("\n");
}

function renderBlockText(block: Block, context: RenderContext, awaitingToolId?: string): string {
  switch (block.kind) {
    case "user":
      return renderUser(
        block.text,
        context.width,
        block.attachments?.map((attachment) =>
          attachment.kind === "image"
            ? attachment
            : { ...attachment, label: displayPath(attachment.label, context.cwd) },
        ),
      );
    case "assistant":
      return renderAssistant(block.text, context.width);
    case "tool":
      return renderTool(block.item, context, { awaiting: block.item.id === awaitingToolId });
    case "reads":
      return renderReads(block.items);
    case "turn_end":
      return renderTurnEnd(block, context);
    case "notice":
      return renderNotice(block, context.width);
    case "expanded":
      return renderTool(block.item, context, { awaiting: false, expanded: true });
    case "local_command":
      return renderLocalCommand(block.command, block.output, block.tone, context.width);
    case "shell":
      return renderShell(block, context.width);
    case "agents":
      return renderAgents(block.items, context);
    case "background_done":
      return renderBackgroundDone(block, context);
    case "answers":
      return renderAnswers(block.answers, context);
    case "subagent_done": {
      const dot = paint(glyph.messageBullet, { fg: block.failed ? color["status.rejected"] : color["status.success"] });
      return `${dot} Agent "${truncate(block.name, context.width - 20)}" ${block.failed ? "failed" : "finished"}`;
    }
  }
}

/** The answers the user gave, in place of the message that carried them to the agent. */
export function renderAnswers(answers: readonly Answer[], context: RenderContext): string {
  const head = `${paint(glyph.messageBullet, secondary)} ${tokens.text.questionAnswered.replace("{agent}", context.agentName)}`;
  const rows = answers.flatMap((entry) =>
    wrapText(`· ${entry.question} → ${entry.answer}`, context.width - RESULT_INDENT.length).map((row) =>
      paint(row, secondary),
    ),
  );
  const [first = "", ...rest] = rows;
  return [
    head,
    ...underConnector(
      first,
      rest.map((row) => `${RESULT_INDENT}${row}`),
    ),
  ].join("\n");
}

/** Where the question card's selection is: an option, or one of the rows after the options. */
export type CardRow = { kind: "option"; index: number } | { kind: "type" } | { kind: "submit" } | { kind: "chat" };

export function cardRows(question: Question): CardRow[] {
  return [
    ...question.options.map((_, index) => ({ kind: "option" as const, index })),
    { kind: "type" as const },
    ...(question.multiSelect ? [{ kind: "submit" as const }] : []),
    { kind: "chat" as const },
  ];
}

export interface QuestionCardState {
  questions: readonly Question[];
  /** The question shown. */
  index: number;
  /** Selected row of the shown question, an index into `cardRows`. */
  cursor: number;
  /**
   * Ticked rows of each multi-select question: option indexes, and the number of options for the typed
   * answer.
   */
  ticked: readonly (readonly number[])[];
  /** Questions already answered. */
  answered: readonly boolean[];
  /** The answer typed into each question's `Type something` row. */
  typed?: readonly EditorState[];
}

/** The card for a question the agent asked: the choices, a free answer, or talking it over instead. */
export function renderQuestionCard(state: QuestionCardState, width: number): string {
  return questionCardView(state, width).text;
}

/**
 * The question card and, while its `Type something` row is selected, where the terminal cursor goes in
 * that row: the row is a one-line field the answer is typed into.
 */
export function questionCardView(
  state: QuestionCardState,
  width: number,
): { text: string; cursor?: { row: number; col: number } } {
  let cursor: { row: number; col: number } | undefined;
  const accent = color["accent.interactive"];
  const question = state.questions[state.index] as Question;
  const chip = (q: Question, index: number, current: boolean) => {
    const box =
      state.answered[index] || (state.ticked[index]?.length ?? 0) > 0 ? glyph.checkboxChecked : glyph.checkboxEmpty;
    const title = q.header ?? (state.questions.length > 1 ? `Question ${index + 1}` : "Question");
    const text = ` ${box} ${title} `;
    return current ? paint(text, { fg: color["question.chip"], bg: accent }) : text;
  };
  const tabbed = state.questions.length > 1 || question.multiSelect;
  const tabs = tabbed
    ? `${paint("← ", secondary)}${state.questions.map((q, i) => chip(q, i, i === state.index)).join(" ")} ${paint(glyph.taskDone, {})} ${tokens.text.questionSubmit}  →`
    : chip(question, state.index, true);
  const lines = [
    paint(glyph.ruleSolid.repeat(width), secondary),
    tabs,
    "",
    ...wrapText(paint(question.question, { fg: color["text.primary"], bold: true }), width),
    "",
  ];
  const rows = cardRows(question);
  const ticked = new Set(state.ticked[state.index] ?? []);
  const descIndent = " ".repeat(question.multiSelect ? 9 : 5);
  // The Submit row of a multi-select question has no number; the rows after it count on without it.
  let numbered = 0;
  rows.forEach((row, index) => {
    const selected = index === state.cursor;
    const lead = selected ? `${paint(glyph.prompt, { fg: accent })} ` : "  ";
    if (row.kind !== "submit") numbered += 1;
    const number = paint(`${numbered}.`, secondary);
    if (row.kind === "option") {
      const option = question.options[row.index] as Question["options"][number];
      const box = question.multiSelect
        ? `${ticked.has(row.index) ? paint("[✔]", { fg: color["status.success"] }) : "[ ]"} `
        : "";
      // A long label wraps under its own first character.
      const hang = 2 + visibleWidth(`${numbered}. `) + visibleWidth(box);
      const [first = "", ...rest] = wrapText(option.label, Math.max(10, width - hang));
      const label = (text: string) => (selected ? paint(text, { fg: accent }) : text);
      lines.push(`${lead}${number} ${box}${label(first)}`, ...rest.map((line) => `${" ".repeat(hang)}${label(line)}`));
      if (option.description)
        lines.push(
          ...wrapText(option.description, width - descIndent.length).map((d) => `${descIndent}${paint(d, secondary)}`),
        );
    } else if (row.kind === "type") {
      const field = state.typed?.[state.index] ?? EMPTY_EDITOR;
      const box = question.multiSelect
        ? `${ticked.has(question.options.length) ? paint("[✔]", { fg: color["status.success"] }) : "[ ]"} `
        : "";
      const hang = 2 + visibleWidth(`${numbered}. `) + visibleWidth(box);
      if (field.value === "") {
        const text = question.multiSelect
          ? tokens.text.questionTypeSomething.replace(/\.$/u, "")
          : tokens.text.questionTypeSomething;
        lines.push(`${lead}${number} ${box}${paint(text, selected ? { dim: true } : secondary)}`);
        if (selected) cursor = { row: lines.length - 1, col: hang };
      } else {
        // The typed answer wraps under its own first character, keeping a cell free for the cursor.
        const textRows = layoutRows(field.value, Math.max(10, width - hang - 1));
        const top = lines.length;
        lines.push(
          ...textRows.map((textRow, at) =>
            at === 0
              ? `${lead}${number} ${box}${displayText(textRow.text)}`
              : `${" ".repeat(hang)}${displayText(textRow.text)}`,
          ),
        );
        if (selected) {
          const cell = cursorCell(textRows, field.value, field.cursor);
          cursor = { row: top + cell.row, col: hang + cell.col };
        }
      }
    } else if (row.kind === "submit") {
      lines.push(
        `${selected ? paint(glyph.prompt, { fg: accent }) : " "}    ${paint(tokens.text.questionSubmit, { bold: true, ...(selected ? { fg: accent } : {}) })}`,
      );
    } else {
      lines.push(paint(glyph.ruleSolid.repeat(width), secondary));
      const label = selected ? paint(tokens.text.questionChat, { fg: accent }) : tokens.text.questionChat;
      lines.push(`${lead}${selected ? number : `${numbered}.`} ${label}`);
    }
  });
  lines.push("", ...wrapText(paint(tokens.text.questionFooter, secondary), width));
  return { text: lines.join("\n"), ...(cursor ? { cursor } : {}) };
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** Subagent launches: one line with the count, then each agent's role on a tree branch. */
export function renderAgents(items: readonly ToolItem[], context: RenderContext): string {
  const open = items.some((item) => item.status === "pending" || item.status === "in_progress");
  const failed = items.every((item) => item.status === "failed");
  const dot = open && Math.floor(context.tick / 5) % 2 === 1 ? " " : glyph.messageBullet;
  const dotColor = open ? color["text.secondary"] : failed ? color["status.rejected"] : color["status.success"];
  const count = paint(String(items.length), { bold: true });
  const noun = ` background agent${items.length === 1 ? "" : "s"}`;
  const head = open
    ? `${paint("Launching ", secondary)}${count}${paint(`${noun}${glyph.ellipsis}`, secondary)}`
    : failed
      ? `${paint("Could not launch ", secondary)}${count}${paint(noun, secondary)}`
      : `${count}${noun} launched`;
  const lines = [`${paint(dot, { fg: dotColor })} ${head}`];
  items.forEach((item, index) => {
    const branch = index === items.length - 1 ? glyph.treeLast : glyph.treeBranch;
    const agent = item.summary?.agent;
    const name = agent?.name ?? item.title;
    const type = agent?.type ? paint(` · ${agent.type}`, secondary) : "";
    lines.push(`   ${paint(branch, secondary)} ${paint(truncate(name, context.width - 8), { bold: true })}${type}`);
  });
  return lines.join("\n");
}

/** The line that reports a background command has finished. */
export function renderBackgroundDone(
  block: Extract<Block, { kind: "background_done" }>,
  context: RenderContext,
): string {
  const summary = summarizeTool(block.item, context.cwd);
  const description = (summary.description ?? summary.argument ?? summary.label).replace(/\s*\n\s*/gu, " ");
  const code = block.exitCode ?? (block.failed ? 1 : 0);
  const ok = !block.failed && code === 0;
  const text = `Background command "${truncate(description, Math.max(10, context.width - 40))}" completed (exit code ${code})`;
  return `${paint(glyph.messageBullet, { fg: ok ? color["status.success"] : color["status.rejected"] })} ${text}`;
}

/** A transcript block as terminal lines, none wider than the terminal. */
export function renderBlock(block: Block, context: RenderContext, awaitingToolId?: string): string {
  return renderBlockText(block, context, awaitingToolId)
    .split("\n")
    .flatMap((line) => wrapStyled(line, context.width))
    .join("\n");
}

/** Input waiting for the running turn: dimmed messages on the message background, the hint under the last. */
export function renderQueued(entries: readonly { kind: "prompt" | "shell"; text: string }[], width: number): string {
  const blocks = entries.map((entry) => {
    const lead = entry.kind === "shell" ? `${tokens.input.shellPrompt} ` : `${glyph.prompt} `;
    const rows = entry.text
      .split("\n")
      .flatMap((line) => (line === "" ? [""] : wrapText(line, width - 2)))
      .map((row, index) => `${index === 0 ? lead : "  "}${row}`);
    return rows.map((row) => withBackground(paint(row, secondary), color["userMessage.bg"], width)).join("\n");
  });
  return [blocks.join("\n\n"), ...underConnector(paint(tokens.input.queuedHint, secondary))].join("\n");
}

/** Display lines kept for one shell-mode command. */
const SHELL_MAX_LINES = 2000;

/** A shell-mode command: `! command` on its own background, the output under the connector. */
export function renderShell(block: Extract<Block, { kind: "shell" }>, width: number): string {
  const head: string[] = [];
  block.command.split("\n").forEach((line, lineIndex) => {
    const chunks = line === "" ? [""] : wrapText(paint(line, { fg: color["userMessage.text"] }), width - 2);
    chunks.forEach((chunk, chunkIndex) => {
      const lead =
        lineIndex === 0 && chunkIndex === 0 ? paint(`${tokens.input.shellPrompt} `, { fg: color["mode.shell"] }) : "  ";
      head.push(withBackground(`${lead}${chunk}`, color["shellMessage.bg"], width));
    });
  });
  let body: string[];
  if (block.status === "running") body = underConnector(paint("Running…", secondary));
  else if (block.status === "interrupted") body = underConnector(paint("Interrupted", secondary));
  else {
    const output = cleanOutput(block.output).replace(/\n+$/u, "");
    const failed = (block.exitCode ?? 0) !== 0;
    let lines = output === "" ? [tokens.input.shellNoOutput] : output.split("\n");
    if (lines.length > SHELL_MAX_LINES) {
      const hidden = lines.length - SHELL_MAX_LINES;
      lines = [...lines.slice(0, SHELL_MAX_LINES), `${glyph.ellipsis} +${hidden} lines`];
    }
    const styled = lines.map((line) =>
      failed && output !== "" ? paint(line, { fg: color["status.rejected"] }) : line,
    );
    const [first = "", ...rest] = resultRows(styled, width);
    body = underConnector(
      first,
      rest.map((line) => `${RESULT_INDENT}${line}`),
    );
  }
  return [...head, ...body].join("\n");
}

/** Tab-separated output as columns padded to their widest cell; other text is left as it is. */
export function alignColumns(text: string): string {
  const lines = text.split("\n");
  if (!lines.some((line) => line.includes("\t"))) return text;
  const rows = lines.map((line) => line.split("\t"));
  const widths: number[] = [];
  for (const cells of rows) {
    cells.slice(0, -1).forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, visibleWidth(cell));
    });
  }
  return rows
    .map((cells) =>
      cells
        .map((cell, index) => (index < cells.length - 1 ? padTo(cell, widths[index] ?? 0) : cell))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

/** A command ccish ran itself: the command echoed like a user message, the result under the connector. */
/**
 * A command ccish ran itself: the command echoed like a user message, the result under the
 * connector in the default colour (red for an error), `**text**` in bold.
 */
export function renderLocalCommand(command: string, output: string, tone: "info" | "error", width: number): string {
  const style: Style = tone === "error" ? { fg: color["status.rejected"] } : {};
  const styled = (line: string) =>
    line
      .split(/\*\*(.+?)\*\*/u)
      .map((part, index) => (part ? paint(part, index % 2 === 1 ? { ...style, bold: true } : style) : ""))
      .join("");
  const [first = "", ...rest] = output
    .split("\n")
    .flatMap((line) => (line === "" ? [""] : wrapText(styled(line), width - RESULT_INDENT.length)));
  return [
    renderUser(command, width),
    ...underConnector(
      first,
      rest.map((line) => `${RESULT_INDENT}${line}`),
    ),
  ].join("\n");
}

export interface PickerText {
  title: string;
  subtitle: string;
}

/** The text after a value's name: its description and the note the agent's profile gave it. */
/** Joins the words a wrap must not separate; turned back into spaces once wrapped. */
const UNBROKEN = "\u00a0";

/**
 * The text after a value's name: its description, then ` · ` and the note the agent's profile gave
 * it. The note and the ` · ` before it wrap as one piece.
 */
function optionDescription(value: ConfigValue): string {
  const description = value.description ? paint(value.description, secondary) : "";
  if (!value.note) return description;
  const style = value.note.tone === "warning" ? { fg: color["status.warning"] } : secondary;
  const note = paint(value.note.text.replaceAll(" ", UNBROKEN), style);
  return description ? `${description} ${paint(`·${UNBROKEN}`, secondary)}${note}` : note;
}

/**
 * A list of option values to choose from, as Claude Code's /model picker: a name column, and a
 * description column that wraps within itself. The current value is checked and green.
 */
export function renderOptionPicker(
  text: PickerText,
  values: readonly ConfigValue[],
  current: string | undefined,
  selected: number,
  width: number,
): string {
  const layout = tokens.layout;
  const accent = color["accent.interactive"];
  const textIndent = " ".repeat(layout.pickerTextCol);
  const lines = [
    paint(glyph.ruleSolid.repeat(width), { fg: accent }),
    `${textIndent}${paint(text.title, { fg: accent, bold: true })}`,
    ...wrapText(text.subtitle, Math.max(1, width - layout.pickerTextCol)).map(
      (line) => `${textIndent}${paint(line.trim(), secondary)}`,
    ),
    "",
  ];
  const mark = ` ${glyph.taskDone}`;
  const nameWidth = Math.max(
    0,
    ...values.map((value) => visibleWidth(value.name) + (value.value === current ? visibleWidth(mark) : 0)),
  );
  const descriptionCol = layout.pickerNameCol + nameWidth + layout.pickerDescriptionGap;
  const besideName = width - descriptionCol >= layout.pickerDescriptionMinWidth;
  const descriptionIndent = " ".repeat(besideName ? descriptionCol : layout.pickerNameCol);
  const descriptionWidth = Math.max(1, width - descriptionIndent.length);
  values.forEach((value, index) => {
    const isCurrent = value.value === current;
    const nameStyle: Style = isCurrent ? { fg: color["status.success"] } : index === selected ? { fg: accent } : {};
    const name = isCurrent
      ? `${paint(value.name, nameStyle)} ${paint(glyph.taskDone, nameStyle)}`
      : paint(value.name, nameStyle);
    const pointer =
      index === selected
        ? `${" ".repeat(layout.pickerPointerCol)}${paint(glyph.prompt, { fg: accent })}`
        : " ".repeat(layout.pickerPointerCol + 1);
    const number = paint(padTo(`${index + 1}.`, layout.pickerNumberWidth), secondary);
    const row = `${padTo(pointer, layout.pickerNumberCol)}${number}${name}`;
    const description = optionDescription(value);
    const wrapped = description
      ? wrapAnsi(description, descriptionWidth, { hard: true, trim: true })
          .split("\n")
          .map((line) => line.replaceAll(UNBROKEN, " "))
      : [];
    if (besideName && wrapped.length > 0) {
      const [first, ...rest] = wrapped;
      lines.push(`${padTo(row, descriptionCol)}${first}`, ...rest.map((line) => `${descriptionIndent}${line}`));
    } else {
      lines.push(row, ...wrapped.map((line) => `${descriptionIndent}${line}`));
    }
  });
  lines.push("", `${textIndent}${paint(tokens.text.confirmHint, { ...secondary, italic: true })}`);
  return lines.map((line) => truncateStyled(line, width)).join("\n");
}

export interface WorkingState {
  seed: string;
  elapsedMs: number;
  outputChars: number;
  thinking: boolean;
}

/** The animated line shown while a turn runs. */
export function renderWorking(state: WorkingState, tick: number): string {
  const frames = glyph.spinnerFrames;
  const cycle = [...frames, ...frames.slice(1, -1).reverse()];
  const frame = cycle[tick % cycle.length] ?? frames[0];
  const [verb] = verbFor(state.seed);
  const text = `${frame} ${verb}${glyph.ellipsis} `;
  const chars = [...text];
  const window = tokens.timing.spinnerShimmerWidthChars;
  const start = chars.length - 1 - (tick % (chars.length + window));
  const brand = color["accent.brand"];
  const shimmer = color["accent.brandShimmer"];
  const head = chars
    .map((char, index) => paint(char, { fg: index >= start && index < start + window && index > 1 ? shimmer : brand }))
    .join("");
  const seconds = Math.floor(state.elapsedMs / 1000);
  if (seconds < 1) return head;
  const meta: string[] = [`${seconds}s`];
  const tokensOut = Math.round(state.outputChars / 3);
  if (tokensOut > 0) meta.push(`${glyph.tokensDown} ${tokensOut} tokens`);
  const pulse = color["thinking.pulse"];
  const thinking = state.thinking ? paint("thinking", { fg: pulse[tick % pulse.length] ?? pulse[0] }) : "";
  return `${head}${paint(`(${meta.join(" · ")}${thinking ? " · " : ""}`, secondary)}${thinking}${paint(")", secondary)}`;
}

export function renderPlan(entries: readonly PlanEntry[]): string {
  const lines = entries.map((entry) => {
    if (entry.status === "completed") {
      return `${paint(glyph.taskDone, { fg: color["status.success"] })} ${paint(entry.content, { ...secondary, strike: true })}`;
    }
    if (entry.status === "in_progress") {
      return `${paint(glyph.taskInProgress, { fg: color["accent.brand"] })} ${paint(entry.content, { bold: true })}`;
    }
    return `${glyph.taskPending} ${entry.content}`;
  });
  const [first = "", ...rest] = lines;
  return underConnector(
    first,
    rest.map((line) => `${RESULT_INDENT}${line}`),
  ).join("\n");
}

const OPTION_LABELS: Record<PermissionOption["kind"], string> = {
  allow_once: "Yes",
  allow_always: "Yes, and don't ask again",
  reject_once: "No",
  reject_always: "No, and don't ask again",
};

export function permissionTitle(item: ToolItem | undefined): string {
  if (!item) return "Permission request";
  if (item.toolKind === "edit" || item.toolKind === "delete" || item.toolKind === "move") return "Edit file";
  if (item.toolKind === "execute") return "Bash command";
  if (item.toolKind === "fetch") return "Fetch";
  if (item.toolKind === "switch_mode") return "Plan";
  return item.title || "Tool use";
}

/** Preview rows a permission panel keeps however short the terminal is. */
const PREVIEW_MIN_LINES = 4;

export function renderPermission(
  item: ToolItem | undefined,
  options: readonly PermissionOption[],
  selected: number,
  context: RenderContext,
): string {
  const accent = color["accent.interactive"];
  const lines: string[] = [paint(glyph.ruleSolid.repeat(context.width), { fg: accent })];
  lines.push(` ${paint(permissionTitle(item), { fg: accent, bold: true })}`);
  const summary = item ? summarizeTool(item, context.cwd) : undefined;
  const isEdit = item && (item.toolKind === "edit" || item.toolKind === "delete" || item.toolKind === "move");
  const subtitle = isEdit
    ? summary?.argument
    : (summary?.description ?? (item?.toolKind === "execute" ? undefined : summary?.argument));
  if (subtitle) lines.push(` ${paint(truncate(subtitle.replace(/\s*\n\s*/gu, " "), context.width - 2), secondary)}`);
  const dashed = paint(glyph.ruleDashed.repeat(context.width), { fg: color["rule.dashed"] });
  const diffs = item?.content.flatMap((content) => (content.type === "diff" ? [content] : [])) ?? [];
  let preview: string[] = [];
  if (isEdit && diffs.length > 0) {
    preview = diffs
      .flatMap((d) => renderDiff(d.path, d.oldText, d.newText, d.startLine, { width: context.width, indent: 0 }))
      .flatMap((row) => row.split("\n"));
  } else if (item?.toolKind === "execute" && summary?.argument) {
    preview = summary.argument.split("\n").flatMap((line) => wrapStyled(` ${line}`, context.width, " "));
  } else if (item) {
    // Anything else, such as a plan to approve, shows the text it carries.
    const text = item.content.flatMap((content) => (content.type === "text" ? [content.text] : [])).join("\n\n");
    if (text.trim()) preview = renderMarkdown(text, context.width - 2).map((line) => ` ${line}`);
  }
  const tail: string[] = [];
  const file = isEdit && summary?.argument ? basename(summary.argument) : undefined;
  const ownQuestion =
    !isEdit && item?.toolKind !== "execute" && item?.title.trim().endsWith("?") ? item.title.trim() : undefined;
  const question = file
    ? ` Do you want to make this edit to ${paint(file, { bold: true })}?`
    : ` ${ownQuestion ?? "Do you want to proceed?"}`;
  tail.push(...wrapStyled(question, context.width, " "));
  const optionIndent = " ".repeat(tokens.layout.permissionOptionWrapCol);
  // Edits and commands use Claude Code's wording; other requests keep the agent's, which says what each choice does.
  const ownLabels = !isEdit && item?.toolKind !== "execute";
  options.forEach((option, index) => {
    const label = ownLabels && option.name ? option.name : (OPTION_LABELS[option.kind] ?? option.name);
    const number = paint(`${index + 1}.`, secondary);
    const chosen = index === selected;
    const labelRows = wrapText(label, Math.max(10, context.width - optionIndent.length));
    labelRows.forEach((row, rowIndex) => {
      const text = chosen ? paint(row, { fg: accent }) : row;
      if (rowIndex > 0) tail.push(`${optionIndent}${text}`);
      else tail.push(chosen ? ` ${paint(glyph.prompt, { fg: accent })} ${number} ${text}` : `   ${number} ${text}`);
    });
  });
  tail.push(` ${paint("Esc to cancel", secondary)}`);
  if (preview.length > 0) {
    // Title, question, options and footer stay on screen; the preview gets the rows that are left, less
    // the blank line above the panel and the free row below it.
    const room = Math.max(PREVIEW_MIN_LINES, (context.rows ?? 40) - lines.length - tail.length - 2 - 2);
    if (preview.length > room) {
      const hidden = preview.length - (room - 1);
      preview = [...preview.slice(0, room - 1), paint(`${glyph.ellipsis} +${hidden} lines`, { dim: true })];
    }
    lines.push(dashed, ...preview, dashed);
  }
  return [...lines, ...tail].join("\n");
}

export interface InputView {
  value: string;
  cursor: number;
  /** Shown dimmed in an empty input; none while a turn runs, unless there is something to say. */
  placeholder?: string;
  /** A turn is running: the prompt is dimmed and the placeholder hidden. */
  busy: boolean;
  /** Shown inside the top rule, such as the history position. */
  ruleLabel?: string;
  /** The session's name, at the end of the top rule. */
  name?: string;
  /** Shell mode: the text runs as a command in the user's terminal. */
  shell?: boolean;
  /** Most text rows shown; longer input scrolls inside the box to keep the cursor in view. */
  maxRows?: number;
  /** Code point offsets of the text a history search matched. */
  highlight?: { start: number; end: number };
}

export interface RenderedInput {
  text: string;
  /** Terminal cursor, relative to the first line of `text`. */
  cursor: { row: number; col: number };
}

/** Columns the input text may use: the prompt takes two and one stays free for the cursor. */
export function inputTextWidth(width: number): number {
  return Math.max(1, width - 3);
}

/**
 * A rule of the input box. `label` sits near its start, dimmed; `name` at its end, in the rule's
 * colour and followed by one more rule character, cut with an ellipsis when it does not fit.
 */
function inputRule(width: number, label?: string, fg: string = color["rule.input"], name?: string): string {
  const rule = (count: number) => paint(glyph.ruleSolid.repeat(Math.max(0, count)), { fg });
  const lead = 3;
  const left = label ? `${rule(lead)} ${paint(label, { dim: true })} ` : "";
  const leftWidth = label ? lead + visibleWidth(label) + 2 : 0;
  const room = width - leftWidth - 3;
  if (!name || room < 1) return `${left}${rule(width - leftWidth)}`;
  const text = displayText(name);
  const shown = visibleWidth(text) > room ? truncateTo(text, room, glyph.ellipsis) : text;
  return `${left}${rule(room - visibleWidth(shown))} ${paint(shown, { fg })} ${rule(1)}`;
}

/** A row of the input text, with the part inside `highlight` (code point offsets into the value) painted. */
function inputRowText(row: EditorRow, highlight: { start: number; end: number } | undefined): string {
  if (!highlight || highlight.end <= row.start || highlight.start >= row.end) return displayText(row.text);
  const chars = [...row.text];
  const from = Math.max(highlight.start, row.start) - row.start;
  const to = Math.min(highlight.end, row.end) - row.start;
  const part = (a: number, b?: number) => displayText(chars.slice(a, b).join(""));
  return `${part(0, from)}${paint(part(from, to), { fg: color["input.searchMatch"] })}${part(to)}`;
}

export function renderInput(input: InputView, width: number): RenderedInput {
  const shellColor = color["mode.shell"];
  const symbol = input.shell ? tokens.input.shellPrompt : glyph.prompt;
  const prompt = input.busy
    ? paint(`${symbol} `, secondary)
    : input.shell
      ? paint(`${symbol} `, { fg: shellColor })
      : `${symbol} `;
  const ruleColor = input.shell ? shellColor : color["rule.input"];
  const body: string[] = [];
  let cursor = { row: 1, col: 2 };
  if (input.value === "") {
    body.push(input.placeholder ? `${prompt}${paint(input.placeholder, { dim: true })}` : prompt);
  } else {
    const rows = layoutRows(input.value, inputTextWidth(width));
    const cell = cursorCell(rows, input.value, input.cursor);
    const limit = Math.max(1, input.maxRows ?? rows.length);
    // Show the window of rows that holds the cursor, as close to the end as the cursor allows.
    const first = Math.min(Math.max(0, cell.row - limit + 1), Math.max(0, rows.length - limit));
    const shown = rows.slice(first, first + limit);
    body.push(
      ...shown.map((row, index) => `${first + index === 0 ? prompt : "  "}${inputRowText(row, input.highlight)}`),
    );
    cursor = { row: 1 + cell.row - first, col: 2 + cell.col };
  }
  return {
    text: [
      inputRule(width, input.ruleLabel, ruleColor, input.name),
      ...body,
      inputRule(width, undefined, ruleColor),
    ].join("\n"),
    cursor,
  };
}

const MODE_TEXT: Record<ModeStyle, { icon: string; text: string; role: keyof typeof color }> = {
  manual: { icon: glyph.modePaused, text: "manual mode on", role: "mode.manual" },
  acceptEdits: { icon: glyph.modeOn, text: "accept edits on", role: "mode.acceptEdits" },
  auto: { icon: glyph.modeOn, text: "auto mode on", role: "mode.auto" },
  plan: { icon: glyph.modePaused, text: "plan mode on", role: "mode.plan" },
  bypass: { icon: glyph.modeOn, text: "bypass permissions on", role: "mode.bypass" },
};

export function modeStyleFor(modeId: string, styles: Readonly<Record<string, ModeStyle>> | undefined): ModeStyle {
  const configured = styles?.[modeId];
  if (configured) return configured;
  const id = modeId.toLowerCase();
  if (id.includes("plan")) return "plan";
  if (id.includes("accept")) return "acceptEdits";
  if (id.includes("bypass") || id.includes("yolo") || id.includes("full")) return "bypass";
  if (id.includes("auto")) return "auto";
  return "manual";
}

export interface FooterState {
  mode?: ModeStyle;
  canCycle: boolean;
  working: boolean;
  right?: string;
  /** Replaces the mode and its hints, for example the exit confirmation. */
  message?: string;
  /** Replaces the right-hand text, for example `esc again to clear`. */
  hint?: string;
  /** Shell mode replaces the mode label with its own. */
  shell?: boolean;
  /** Background commands still running. */
  background?: number;
  /** History search in progress, shown before the mode, such as `search prompts: foo`. */
  search?: string;
}

export function renderFooter(state: FooterState, width: number): string {
  let left: string;
  if (state.message) left = paint(state.message, secondary);
  else if (state.shell) left = paint(tokens.input.shellFooter, { fg: color["mode.shell"] });
  else {
    const hints: string[] = [];
    if (state.canCycle) hints.push("shift+tab to cycle");
    const mode = state.mode ? MODE_TEXT[state.mode] : undefined;
    const modeText = mode ? paint(`${mode.icon} ${mode.text}`, { fg: color[mode.role] as string }) : "";
    const hintText = hints.length > 0 && !state.background ? ` (${hints.join(" · ")})` : "";
    const background = state.background
      ? `${paint(" · ", secondary)}${paint(plural(state.background, "shell"), { fg: color["status.background"] })}`
      : "";
    left = `${modeText}${paint(hintText, secondary)}${background}${paint(state.working ? " · esc to interrupt" : "", secondary)}`;
  }
  if (state.search !== undefined) left = `${paint(`${state.search} `, secondary)} ${left}`;
  const rightText = state.hint ?? state.right;
  const right = rightText ? paint(rightText, secondary) : "";
  const gap = width - tokens.layout.inputFooterCol - visibleWidth(left) - visibleWidth(right) - 1;
  return `${" ".repeat(tokens.layout.inputFooterCol)}${left}${gap > 0 ? " ".repeat(gap) : " "}${right}`;
}

const MENU_ROWS = 10;

export function renderCommandMenu(commands: readonly AvailableCommand[], selected: number, width: number): string {
  const first = Math.min(Math.max(0, selected - MENU_ROWS + 1), Math.max(0, commands.length - MENU_ROWS));
  const visible = commands.slice(first, first + MENU_ROWS);
  const nameWidth = Math.min(28, Math.max(12, ...visible.map((c) => visibleWidth(c.name) + 3)));
  const lines: string[] = [];
  if (first > 0) lines.push(`    ${paint(`↑ ${first} more`, secondary)}`);
  visible.forEach((command, offset) => {
    const name = padTo(`/${command.name}`, nameWidth);
    const description = truncate(command.description ?? "", Math.max(10, width - nameWidth - 6));
    const text = `${name} ${description}`;
    lines.push(
      first + offset === selected
        ? `  ${paint(`${glyph.prompt} ${text}`, { fg: color["accent.interactive"] })}`
        : `  ${paint(`  ${text}`, secondary)}`,
    );
  });
  const below = commands.length - first - visible.length;
  if (below > 0) lines.push(`    ${paint(`↓ ${below} more`, secondary)}`);
  if (lines.length === 0) lines.push(`  ${paint("No matching commands", secondary)}`);
  return lines.join("\n");
}

/** One row of an agent's mark: runs of characters with their colours. */
export type HeaderLogoRow = readonly { text: string; fg?: string; bg?: string; bold?: boolean }[];

export interface HeaderInfo {
  agent: string;
  /** The agent's version, shown after its name. */
  version: string;
  /** Model, effort and plan, such as `Gemini 4 Neon with high effort · Google AI Ultra`. */
  subtitle?: string;
  cwd: string;
  /** The agent's mark, drawn to the left of the text as Claude Code draws its logo. */
  logo?: readonly HeaderLogoRow[];
  width: number;
}

/** Columns between the mark and the text. */
const HEADER_GAP = 2;

/**
 * The top of the transcript, laid out like Claude Code's: the agent's mark on the left; its name and
 * version, the model and plan, and the working directory on the right, level with the mark's middle.
 */
export function renderHeader(info: HeaderInfo): string {
  const version = /^\d/u.test(info.version) ? `v${info.version}` : info.version;
  const text = [
    `${paint(info.agent, { bold: true })}${version ? paint(` ${version}`, secondary) : ""}`,
    ...(info.subtitle ? [paint(info.subtitle, secondary)] : []),
    paint(info.cwd, secondary),
  ];
  const art = (info.logo ?? []).map((row) =>
    row
      .map((cell) =>
        paint(cell.text, {
          ...(cell.fg ? { fg: cell.fg } : {}),
          ...(cell.bg ? { bg: cell.bg } : {}),
          ...(cell.bold ? { bold: true } : {}),
        }),
      )
      .join(""),
  );
  const artWidth = Math.max(0, ...art.map((row) => visibleWidth(row)));
  const room = info.width - artWidth - HEADER_GAP;
  // Without a mark, or too narrow for one beside the text, the text stands alone.
  if (art.length === 0 || room < 24) return text.map((line) => truncateStyled(line, info.width)).join("\n");
  const top = Math.max(0, Math.floor((art.length - text.length) / 2));
  const rows = Math.max(art.length, top + text.length);
  const lines: string[] = [];
  for (let row = 0; row < rows; row++) {
    const right = text[row - top];
    const left = art[row] ?? "";
    lines.push(right ? `${padTo(left, artWidth)}${" ".repeat(HEADER_GAP)}${truncateStyled(right, room)}` : left);
  }
  return lines.join("\n");
}

/** A styled line cut to `width` columns. */
function truncateStyled(line: string, width: number): string {
  return visibleWidth(line) <= width ? line : (wrapStyled(line, width)[0] ?? "");
}

/** A path shortened in the middle so its file name stays visible. */
function shortenPath(path: string, width: number): string {
  if (visibleWidth(path) <= width) return path;
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  const cut = trimmed.lastIndexOf("/");
  const tail = cut >= 0 ? path.slice(cut) : "";
  if (!tail || visibleWidth(tail) + 2 > width) return truncate(path, width);
  let head = "";
  for (const char of path.slice(0, cut)) {
    if (visibleWidth(head + char) + 1 + visibleWidth(tail) > width) break;
    head += char;
  }
  return `${head}${glyph.ellipsis}${tail}`;
}

/**
 * File suggestions for an `@` mention, in place of the footer; `selected` is -1 for no selected row. Rows
 * of the project's files start with the file glyph (`marked`); the entries of a directory named by a path
 * do not.
 */
export function renderMentionMenu(paths: readonly string[], selected: number, width: number, marked = true): string {
  return paths
    .map((path, index) => {
      const text = marked
        ? `${glyph.mentionFile} ${shortenPath(path, Math.max(10, width - 7))}`
        : shortenPath(path, Math.max(10, width - 5));
      return index === selected
        ? `  ${paint(`${glyph.prompt} ${text}`, { fg: color["accent.interactive"] })}`
        : `  ${paint(`  ${text}`, secondary)}`;
    })
    .join("\n");
}

/** "17 seconds ago", "3 hours ago". */
export function formatAge(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  const steps: [number, string][] = [
    [60, "second"],
    [60, "minute"],
    [24, "hour"],
    [30, "day"],
    [12, "month"],
    [Number.POSITIVE_INFINITY, "year"],
  ];
  let value = seconds;
  for (const [size, unit] of steps) {
    if (value < size) return `${value} ${unit}${value === 1 ? "" : "s"} ago`;
    value = Math.floor(value / size);
  }
  return "";
}

export interface SessionPickerView {
  /** The sessions matching the query, newest first. */
  entries: readonly { title: string; detail: string }[];
  /** Every session, before the query. */
  total: number;
  query: string;
  selected: number;
  /** The project's directory name, shown above the list. */
  project: string;
}

/**
 * The list of saved sessions to resume. Typing searches; while a query is typed the search box is
 * focused and the terminal cursor sits in it.
 */
export function renderSessionPicker(
  view: SessionPickerView,
  width: number,
  rows: number,
): { text: string; cursor?: { row: number; col: number } } {
  const accent = color["accent.interactive"];
  const searching = view.query !== "";
  const boxStyle: Style = searching ? { fg: accent } : { dim: true };
  const inner = Math.max(10, width - 6);
  const count =
    !searching && view.entries.length > 0
      ? paint(tokens.text.resumeCount.replace("{i}", String(view.selected + 1)).replace("{n}", String(view.total)), {
          ...secondary,
          bold: true,
        })
      : "";
  const field = searching
    ? `${glyph.search} ${truncate(view.query, inner - 4)}`
    : `${searching ? glyph.search : paint(glyph.search, secondary)} ${paint(tokens.text.resumeSearchPlaceholder, secondary)}`;
  const lines = [
    paint(glyph.ruleSolid.repeat(width), { fg: accent }),
    `  ${paint(tokens.text.resumeTitle, { fg: accent, bold: true })}${count}`,
    `  ${paint(`╭${glyph.ruleSolid.repeat(inner)}╮`, boxStyle)}`,
    `  ${paint("│", boxStyle)} ${padTo(field, inner - 1)}${paint("│", boxStyle)}`,
    `  ${paint(`╰${glyph.ruleSolid.repeat(inner)}╯`, boxStyle)}`,
  ];
  const cursor = searching ? { row: 3, col: 6 + visibleWidth(truncate(view.query, inner - 4)) } : undefined;
  if (!searching) lines.push(`    ${paint(truncate(view.project, width - 6), secondary)}`);
  lines.push("");
  const hints = searching ? tokens.text.resumeSearchHints : tokens.text.resumeHints;
  // Three rows an entry; the rest of the screen goes to the frame above and the hints below.
  const room = Math.max(1, Math.floor((rows - lines.length - 4) / 3));
  const first = Math.min(Math.max(0, view.selected - room + 1), Math.max(0, view.entries.length - room));
  const shown = view.entries.slice(first, first + room);
  if (view.entries.length === 0) lines.push(`    ${paint(tokens.text.resumeNone, secondary)}`, "");
  if (first > 0) lines.push(`    ${paint(`↑ ${first} more`, secondary)}`);
  shown.forEach((entry, offset) => {
    const title = truncate(entry.title, width - 6);
    const chosen = first + offset === view.selected;
    if (!chosen) lines.push(`    ${title}`);
    else if (searching) lines.push(`  ${paint(glyph.prompt, secondary)} ${title}`);
    else lines.push(`  ${paint(`${glyph.prompt} ${title}`, { fg: accent })}`);
    lines.push(`    ${paint(truncate(entry.detail, width - 6), secondary)}`, "");
  });
  const below = view.entries.length - first - shown.length;
  if (below > 0) lines.push(`    ${paint(`↓ ${below} more`, secondary)}`, "");
  lines.push(`  ${paint(truncate(hints, width - 4), { ...secondary, italic: true })}`);
  return { text: lines.join("\n"), ...(cursor ? { cursor } : {}) };
}
