import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDirectory, copyText, gitChanges, gitFileTexts, insideDirectory } from "./workspace-tools.ts";

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ccish-git-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
  git("init", "-q");
  writeFileSync(join(dir, "a.ts"), "one\ntwo\n");
  writeFileSync(join(dir, "b.md"), "# b\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  return dir;
}

describe("/diff data", () => {
  it("lists changed files against HEAD with their counts, sorted by path", async () => {
    const dir = repo();
    writeFileSync(join(dir, "b.md"), "# b\nmore\n");
    writeFileSync(join(dir, "a.ts"), "one\n");
    expect(await gitChanges(dir)).toEqual({
      files: [
        { path: "a.ts", added: 0, removed: 1 },
        { path: "b.md", added: 1, removed: 0 },
      ],
    });
    expect(await gitFileTexts(dir, "a.ts")).toEqual({ oldText: "one\ntwo\n", newText: "one\n" });
  });

  it("says why there is nothing to show", async () => {
    expect(await gitChanges(mkdtempSync(join(tmpdir(), "ccish-nogit-")))).toEqual({
      message: "Not a git repository",
    });
    expect(await gitChanges(repo())).toEqual({ files: [] });
  });
});

describe("/add-dir paths", () => {
  it("resolves typed paths and tells a missing one", () => {
    const dir = mkdtempSync(join(tmpdir(), "ccish-dirs-"));
    mkdirSync(join(dir, "sub"));
    expect(checkDirectory(dir, "sub")).toEqual({ path: join(dir, "sub"), exists: true });
    expect(checkDirectory(dir, "missing").exists).toBe(false);
    expect(insideDirectory(dir, join(dir, "sub"))).toBe(true);
    expect(insideDirectory(join(dir, "sub"), dir)).toBe(false);
  });
});

describe("/copy", () => {
  it("writes the text to a private file even without a clipboard", async () => {
    const result = await copyText("hello\nworld", "aix");
    expect(result.copied).toBe(false);
    expect(result.file && readFileSync(result.file, "utf8")).toBe("hello\nworld");
  });
});
