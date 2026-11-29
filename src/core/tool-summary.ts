import { isAbsolute, relative } from "node:path";
import type { ToolSummary } from "./events.ts";
import type { ToolItem } from "./transcript.ts";

/** A path relative to `cwd` when it lies inside it, otherwise unchanged. */
export function displayPath(path: string, cwd: string): string {
  if (!isAbsolute(path)) return path;
  const rel = relative(cwd, path);
  return rel === "" ? "." : rel.startsWith("..") ? path : rel;
}

function primaryPath(item: ToolItem): string | undefined {
  const diff = item.content.find((content) => content.type === "diff");
  return item.locations[0]?.path ?? (diff?.type === "diff" ? diff.path : undefined);
}

const LABELS: Record<ToolItem["toolKind"], string | undefined> = {
  read: "Read",
  edit: "Update",
  delete: "Delete",
  move: "Move",
  search: "Search",
  execute: "Bash",
  think: "Think",
  fetch: "Fetch",
  switch_mode: "Mode",
  other: undefined,
};

/** The Claude Code style label and argument for a tool call. */
export function summarizeTool(item: ToolItem, cwd: string): ToolSummary {
  if (item.summary) return item.summary;
  const label = LABELS[item.toolKind];
  const path = primaryPath(item);
  if (!label) return { label: item.title || "Tool" };
  if (item.toolKind === "read" || item.toolKind === "edit" || item.toolKind === "delete" || item.toolKind === "move") {
    const argument = path ? displayPath(path, cwd) : item.title;
    return argument ? { label, argument } : { label };
  }
  return item.title ? { label, argument: item.title } : { label };
}
