import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { DiffFile } from "../ui/panels.ts";

/** Commands that put text on the system clipboard, tried in order. */
function clipboardWriters(platform: NodeJS.Platform): [string, string[]][] {
  if (platform === "darwin") return [["pbcopy", []]];
  if (platform === "linux") {
    return [
      ["wl-copy", []],
      ["xclip", ["-selection", "clipboard"]],
    ];
  }
  return [];
}

function pipeTo(command: string, args: string[], input: string): Promise<boolean> {
  return new Promise((resolveRun) => {
    const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => resolveRun(false));
    child.on("close", (code) => resolveRun(code === 0));
    child.stdin.end(input);
  });
}

/** Copies the text to the clipboard and writes it to a file under the temporary directory. */
export async function copyText(
  text: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ copied: boolean; file?: string }> {
  let file: string | undefined;
  try {
    // A short, predictable place, as Claude Code's /tmp/claude-<uid>; Windows has no /tmp.
    const dir = join(platform === "win32" ? tmpdir() : "/tmp", `ccish-${userInfo().uid}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    file = join(dir, "response.md");
    writeFileSync(file, text, { mode: 0o600 });
  } catch {
    file = undefined;
  }
  for (const [command, args] of clipboardWriters(platform)) {
    if (await pipeTo(command, args, text)) return { copied: true, ...(file ? { file } : {}) };
  }
  return { copied: false, ...(file ? { file } : {}) };
}

function git(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolveRun) => {
    execFile("git", args, { cwd, maxBuffer: 64 * 1024 * 1024, timeout: 15_000 }, (error, stdout) =>
      resolveRun({ ok: !error, stdout }),
    );
  });
}

/** Uncommitted changes against HEAD, by file and sorted by path, as /diff lists them. */
export async function gitChanges(cwd: string): Promise<{ files: DiffFile[] } | { message: string }> {
  const inside = await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok) return { message: "Not a git repository" };
  const head = await git(cwd, ["rev-parse", "--verify", "HEAD"]);
  if (!head.ok) return { message: "No commits yet" };
  const numstat = await git(cwd, ["diff", "HEAD", "--numstat", "--relative", "-z"]);
  if (!numstat.ok) return { message: "Could not read the changes" };
  const files: DiffFile[] = [];
  // -z gives `added\tremoved\tpath\0`; a rename gives `added\tremoved\t\0old\0new\0`.
  const fields = numstat.stdout.split("\0");
  for (let index = 0; index < fields.length; index++) {
    const entry = fields[index];
    if (!entry) continue;
    const [added = "0", removed = "0", path = ""] = entry.split("\t");
    let name = path;
    if (!name) {
      index += 2;
      name = fields[index] ?? "";
    }
    if (!name) continue;
    files.push({ path: name, added: Number(added) || 0, removed: Number(removed) || 0 });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files };
}

/** A changed file's text at HEAD (null for a new file) and in the working directory (empty when deleted). */
export async function gitFileTexts(cwd: string, path: string): Promise<{ oldText: string | null; newText: string }> {
  const prefix = await git(cwd, ["rev-parse", "--show-prefix"]);
  const shown = await git(cwd, ["show", `HEAD:${prefix.ok ? prefix.stdout.trim() : ""}${path}`]);
  let newText = "";
  try {
    newText = readFileSync(resolve(cwd, path), "utf8");
  } catch {
    newText = "";
  }
  return { oldText: shown.ok ? shown.stdout : null, newText };
}

/** A typed directory for /add-dir: `~` expanded, relative paths taken from the working directory. */
export function checkDirectory(cwd: string, typed: string): { path: string; exists: boolean } {
  const expanded = typed === "~" ? homedir() : typed.startsWith("~/") ? join(homedir(), typed.slice(2)) : typed;
  const path = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
  try {
    return { path, exists: statSync(path).isDirectory() };
  } catch {
    return { path, exists: false };
  }
}

/** Whether `path` is the working directory or inside it. */
export function insideDirectory(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
