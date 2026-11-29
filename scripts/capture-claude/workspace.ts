import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const WORKSPACE_DIR = join(homedir(), ".ccish", "capture-workspace");

export const WORKSPACE_FILES: Record<string, string> = {
  "README.md":
    "# demo-app\n\nA sample project for interface measurements, with two utility functions: addition and multiplication.\n",
  "src/app.ts": [
    "export function add(a: number, b: number): number {",
    "  return a + b;",
    "}",
    "",
    "export function mul(a: number, b: number): number {",
    "  return a * b;",
    "}",
    "",
  ].join("\n"),
};

/** Recreates the fixed capture workspace so every scenario starts from the same files. */
export function resetWorkspace(files: Record<string, string> = WORKSPACE_FILES): string {
  rmSync(WORKSPACE_DIR, { recursive: true, force: true });
  for (const [relative, content] of Object.entries(files)) {
    const path = join(WORKSPACE_DIR, relative);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: WORKSPACE_DIR });
  return WORKSPACE_DIR;
}
