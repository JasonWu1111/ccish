import { appendFileSync, closeSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { STATE_DIR } from "./paths.ts";

export const HISTORY_FILE = join(STATE_DIR, "history.jsonl");

/** Entries loaded per project, newest kept. */
const LOAD_LIMIT = 1000;
/** Only the end of a large history file is read. */
const READ_LIMIT_BYTES = 8 * 1024 * 1024;
/** Longer entries are not saved. */
const ENTRY_LIMIT_CHARS = 200_000;

export interface HistoryPaste {
  id: number;
  label: string;
  text: string;
}

/** One submitted input, as it was in the input box. */
export interface HistoryEntry {
  /** The input text; shell commands start with `!` and collapsed pastes appear as their placeholders. */
  display: string;
  /** The text behind each placeholder in `display`. */
  pastes?: HistoryPaste[];
}

export interface HistoryStore {
  /** This project's entries, oldest first. */
  load(): HistoryEntry[];
  /** Every project's entries, oldest first. */
  loadAll?(): HistoryEntry[];
  append(entry: HistoryEntry): void;
}

interface Line extends HistoryEntry {
  project: string;
  timestamp: number;
}

function readTail(file: string): string {
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    return "";
  }
  const start = Math.max(0, size - READ_LIMIT_BYTES);
  const buffer = Buffer.alloc(size - start);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buffer, 0, buffer.length, start);
  } finally {
    closeSync(fd);
  }
  const text = buffer.toString("utf8");
  // A read that starts mid-file begins inside a line; drop that partial line.
  return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
}

function parseLine(line: string): Line | undefined {
  try {
    const value = JSON.parse(line) as Partial<Line>;
    if (typeof value.display !== "string" || typeof value.project !== "string") return undefined;
    const pastes = Array.isArray(value.pastes)
      ? value.pastes.filter(
          (paste): paste is HistoryPaste =>
            typeof paste?.id === "number" && typeof paste.label === "string" && typeof paste.text === "string",
        )
      : [];
    return {
      display: value.display,
      project: value.project,
      timestamp: typeof value.timestamp === "number" ? value.timestamp : 0,
      ...(pastes.length > 0 ? { pastes } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Input history shared by every ccish session in one project directory. */
export function fileHistory(project: string, file = HISTORY_FILE): HistoryStore {
  const key = resolve(project);
  const read = (only?: string) => {
    const entries: HistoryEntry[] = [];
    for (const line of readTail(file).split("\n")) {
      if (!line.trim()) continue;
      const parsed = parseLine(line);
      if (!parsed || (only !== undefined && parsed.project !== only)) continue;
      const { display, pastes } = parsed;
      if (entries.at(-1)?.display === display) continue;
      entries.push(pastes ? { display, pastes } : { display });
    }
    return entries.slice(-LOAD_LIMIT);
  };
  return {
    load: () => read(key),
    loadAll: () => read(),
    append(entry) {
      const size = entry.display.length + (entry.pastes ?? []).reduce((sum, paste) => sum + paste.text.length, 0);
      if (!entry.display.trim() || size > ENTRY_LIMIT_CHARS) return;
      const line: Line = { ...entry, project: key, timestamp: Date.now() };
      try {
        mkdirSync(dirname(file), { recursive: true });
        appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
      } catch {
        // History is a convenience; a read-only home directory must not break the session.
      }
    },
  };
}
