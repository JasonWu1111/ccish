import { readFileSync } from "node:fs";
import type { AgentEvent, ToolContent } from "../../core/events.ts";

type Diff = Extract<ToolContent, { type: "diff" }>;

function onlyOccurrence(haystack: string, needle: string): number {
  if (needle === "") return -1;
  const first = haystack.indexOf(needle);
  return first !== -1 && haystack.indexOf(needle, first + 1) === -1 ? first : -1;
}

/**
 * Turns a diff of a snippet into a diff of the whole file, using the file as it is on disk now,
 * so line numbers and surrounding context are real. Diffs that cannot be placed stay unchanged.
 */
export function placeDiff(diff: Diff, readFile: (path: string) => string | undefined): Diff {
  if (diff.oldText === null || diff.startLine !== undefined) return diff;
  const file = readFile(diff.path);
  if (file === undefined) return diff;
  if (file === diff.oldText || file === diff.newText) return { ...diff, startLine: 1 };
  const before = onlyOccurrence(file, diff.oldText);
  if (before !== -1) {
    return { ...diff, oldText: file, newText: file.replace(diff.oldText, () => diff.newText), startLine: 1 };
  }
  const after = onlyOccurrence(file, diff.newText);
  if (after !== -1) {
    return { ...diff, oldText: file.replace(diff.newText, () => diff.oldText ?? ""), newText: file, startLine: 1 };
  }
  return diff;
}

export function readFileOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Applies {@link placeDiff} to every diff an event carries. */
export function placeEventDiffs(event: AgentEvent, readFile: (path: string) => string | undefined): AgentEvent {
  const place = (content: ToolContent[] | undefined) =>
    content?.map((entry) => (entry.type === "diff" ? placeDiff(entry, readFile) : entry));
  if ((event.type === "tool_call" || event.type === "tool_call_update") && event.fields.content) {
    return { ...event, fields: { ...event.fields, content: place(event.fields.content) ?? [] } };
  }
  if (event.type === "permission_request" && event.tool?.content) {
    return { ...event, tool: { ...event.tool, content: place(event.tool.content) ?? [] } };
  }
  return event;
}
