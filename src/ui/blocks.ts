import type { Attachment } from "../core/prompt.ts";
import { type Answer, parseAnswers } from "../core/question.ts";
import { parseShellRecord } from "../core/shell.ts";
import type { Item, ShellItem, ToolItem, Transcript } from "../core/transcript.ts";

export type Block =
  | { kind: "user"; key: string; text: string; attachments?: Attachment[] }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "tool"; key: string; item: ToolItem }
  | { kind: "reads"; key: string; items: ToolItem[] }
  /** Consecutive calls that each start a subagent. */
  | { kind: "agents"; key: string; items: ToolItem[] }
  | { kind: "background_done"; key: string; item: ToolItem; exitCode?: number; failed: boolean }
  | { kind: "subagent_done"; key: string; name: string; failed: boolean }
  /** The user's answers to the agent's questions. */
  | { kind: "answers"; key: string; answers: Answer[] }
  | { kind: "turn_end"; key: string; item: Extract<Item, { kind: "turn_end" }> }
  | { kind: "notice"; key: string; tone: "info" | "warning" | "error"; text: string }
  | { kind: "expanded"; key: string; item: ToolItem }
  | { kind: "local_command"; key: string; command: string; output: string; tone: "info" | "error" }
  | { kind: "shell"; key: string; command: string; status: ShellItem["status"]; output: string; exitCode?: number };

const READ_ONLY = new Set(["read", "search"]);

function isReadOnly(item: ToolItem): boolean {
  return READ_ONLY.has(item.toolKind) && !item.rejected;
}

function isFinal(item: ToolItem): boolean {
  return item.status === "completed" || item.status === "failed";
}

/** Display blocks: reasoning is hidden and consecutive read-only calls collapse into one summary. */
export function toBlocks(items: readonly Item[]): Block[] {
  const blocks: Block[] = [];
  const tools = new Map(items.flatMap((item) => (item.kind === "tool" ? [[item.id, item] as const] : [])));
  for (const item of items) {
    switch (item.kind) {
      case "thought":
        break;
      case "user": {
        // A shell-mode command reaches the agent as a message; it shows as the command and its output.
        const answers = parseAnswers(item.text);
        if (answers) {
          blocks.push({ kind: "answers", key: item.id, answers });
          break;
        }
        const record = parseShellRecord(item.text);
        if (record) {
          const last = blocks.at(-1);
          if (last?.kind === "shell" && last.command === record.command) break;
          const output = [record.stdout, record.stderr].filter(Boolean).join("\n");
          blocks.push({
            kind: "shell",
            key: item.id,
            command: record.command,
            status: "done",
            output,
            exitCode: record.exitCode,
          });
          break;
        }
        if (item.text.trim() || item.attachments?.length) {
          blocks.push({
            kind: "user",
            key: item.id,
            text: item.text,
            ...(item.attachments?.length ? { attachments: item.attachments } : {}),
          });
        }
        break;
      }
      case "assistant":
        if (item.text.trim()) blocks.push({ kind: "assistant", key: item.id, text: item.text });
        break;
      case "shell":
        blocks.push({
          kind: "shell",
          key: item.id,
          command: item.command,
          status: item.status,
          output: item.output,
          ...(item.exitCode !== undefined ? { exitCode: item.exitCode } : {}),
        });
        break;
      case "tool": {
        // A question is asked through its own card; the call itself is not a transcript row, unless it
        // also carries a document to read. Answers given within the turn show as the answer record.
        if (item.summary?.questions && !item.summary.document) {
          const answers = item.summary.answers;
          if (answers?.length) blocks.push({ kind: "answers", key: item.id, answers });
          break;
        }
        const last = blocks.at(-1);
        if (item.summary?.agent && last?.kind === "agents") last.items.push(item);
        else if (item.summary?.agent) blocks.push({ kind: "agents", key: item.id, items: [item] });
        else if (isReadOnly(item) && last?.kind === "reads") last.items.push(item);
        else if (isReadOnly(item)) blocks.push({ kind: "reads", key: item.id, items: [item] });
        else blocks.push({ kind: "tool", key: item.id, item });
        break;
      }
      case "subagent_done":
        blocks.push({ kind: "subagent_done", key: item.id, name: item.name, failed: item.failed });
        break;
      case "background_done": {
        const tool = tools.get(item.toolCallId);
        if (tool) {
          blocks.push({
            kind: "background_done",
            key: item.id,
            item: tool,
            failed: item.failed,
            ...(item.exitCode !== undefined ? { exitCode: item.exitCode } : {}),
          });
        }
        break;
      }
      case "turn_end": {
        // A turn that ends because the user declined a call has no closing line, as in Claude Code.
        const last = blocks.at(-1);
        if (last?.kind === "tool" && last.item.rejected) break;
        blocks.push({ kind: "turn_end", key: item.id, item });
        break;
      }
      case "notice":
        blocks.push({ kind: "notice", key: item.id, tone: item.tone, text: item.text });
        break;
      case "local_command":
        blocks.push({
          kind: "local_command",
          key: item.id,
          command: item.command,
          output: item.output,
          tone: item.tone,
        });
        break;
      case "expanded": {
        const tool = tools.get(item.toolCallId);
        if (tool) blocks.push({ kind: "expanded", key: item.id, item: tool });
        break;
      }
    }
  }
  return blocks;
}

/** Number of leading blocks that can no longer change and can move into the scrollback. */
export function settledCount(blocks: readonly Block[], transcript: Transcript): number {
  if (!transcript.turn.active) {
    // A shell-mode command runs outside any turn and stays live until it finishes.
    const running = blocks.findIndex((block) => block.kind === "shell" && block.status === "running");
    return running === -1 ? blocks.length : running;
  }
  const pendingTool = transcript.permission?.toolCallId;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i] as Block;
    const isLast = i === blocks.length - 1;
    const settled =
      block.kind === "user" ||
      block.kind === "turn_end" ||
      block.kind === "notice" ||
      block.kind === "expanded" ||
      block.kind === "local_command" ||
      (block.kind === "shell" && block.status !== "running") ||
      (block.kind === "assistant" && !isLast) ||
      block.kind === "background_done" ||
      block.kind === "answers" ||
      block.kind === "subagent_done" ||
      // A command left running in the background is printed once; its end gets a line of its own.
      (block.kind === "tool" &&
        (isFinal(block.item) || block.item.background === true) &&
        block.item.id !== pendingTool) ||
      ((block.kind === "reads" || block.kind === "agents") && !isLast && block.items.every(isFinal));
    if (!settled) return i;
  }
  return blocks.length;
}
