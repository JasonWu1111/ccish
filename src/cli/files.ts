import { execFile } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { PromptMention } from "../core/prompt.ts";

/** More entries than this are not offered as `@` suggestions. */
const FILE_LIMIT = 50_000;
/** A listing this fresh is reused rather than read again. */
const FRESH_MS = 5000;
/** Directories skipped when the project is not a git repository. */
const SKIPPED = new Set(["node_modules", ".git", "dist", "build", "target", "coverage", "__pycache__"]);

function gitFiles(cwd: string): Promise<string[] | undefined> {
  return new Promise((resolveFiles) => {
    execFile(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd, maxBuffer: 64 * 1024 * 1024, timeout: 10_000 },
      (error, stdout) => resolveFiles(error ? undefined : stdout.split("\0").filter(Boolean)),
    );
  });
}

function walk(cwd: string): string[] {
  const files: string[] = [];
  const queue = [""];
  while (queue.length > 0 && files.length < FILE_LIMIT) {
    const dir = queue.shift() as string;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(join(cwd, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".github") continue;
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) queue.push(path);
      } else if (entry.isFile()) files.push(path);
    }
  }
  return files;
}

/** Files with their directories, which end in `/`. */
export function withDirectories(files: readonly string[]): string[] {
  const directories = new Set<string>();
  for (const file of files) {
    const parts = file.split("/");
    for (let i = 1; i < parts.length; i++) directories.add(`${parts.slice(0, i).join("/")}/`);
  }
  return [...[...directories].sort(), ...[...files].sort()].slice(0, FILE_LIMIT);
}

/** The project's files for `@` suggestions: git's view when the directory is a repository. */
export function projectFiles(cwd: string): () => Promise<readonly string[]> {
  let cached: { at: number; files: readonly string[] } | undefined;
  let pending: Promise<readonly string[]> | undefined;
  return () => {
    if (cached && Date.now() - cached.at < FRESH_MS) return Promise.resolve(cached.files);
    pending ??= gitFiles(cwd)
      .then((files) => withDirectories(files ?? walk(cwd)))
      .then((files) => {
        cached = { at: Date.now(), files };
        return files;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}

/** Punctuation that may follow a path in prose without being part of it. */
const TRAILING = /[.,;:!?)\]}'"，。；：！？、）》」』]+$/u;

/** Files larger than this are mentioned without a line count. */
const COUNT_LIMIT_BYTES = 8 * 1024 * 1024;

function countLines(path: string, size: number): number | undefined {
  if (size > COUNT_LIMIT_BYTES) return undefined;
  try {
    const text = readFileSync(path, "utf8");
    if (text.includes("\0")) return undefined;
    const lines = text.split("\n").length;
    return text.endsWith("\n") ? lines - 1 : lines;
  } catch {
    return undefined;
  }
}

/** The files and directories that `@` words name, as far as they exist; trailing punctuation is tolerated. */
export function resolveMentions(words: readonly string[], cwd: string): PromptMention[] {
  const mentions: PromptMention[] = [];
  for (const word of words) {
    for (const label of new Set([word, word.replace(TRAILING, "")])) {
      if (!label) continue;
      const expanded = label.startsWith("~/") ? join(homedir(), label.slice(2)) : label;
      const path = isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
      let stats: import("node:fs").Stats;
      try {
        stats = statSync(path);
      } catch {
        continue;
      }
      if (!mentions.some((mention) => mention.path === path)) {
        const directory = stats.isDirectory();
        const lines = directory ? undefined : countLines(path, stats.size);
        mentions.push({ path, label, directory, ...(lines !== undefined ? { lines } : {}) });
      }
      break;
    }
  }
  return mentions;
}
