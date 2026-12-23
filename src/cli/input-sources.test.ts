import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { suggestPaths } from "../ui/mentions.ts";
import { imagePathFromPaste, readImageFile, resolveMacClipboardImage } from "./clipboard.ts";
import { directoryEntries, projectFiles, resolveMentions, withDirectories } from "./files.ts";

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "ccish-files-"));
  mkdirSync(join(dir, "src/utils"), { recursive: true });
  mkdirSync(join(dir, "node_modules/x"), { recursive: true });
  writeFileSync(join(dir, "src/app.ts"), "a\nb\nc\n");
  writeFileSync(join(dir, "src/utils/strings.ts"), "x");
  writeFileSync(join(dir, "node_modules/x/index.js"), "");
  writeFileSync(join(dir, "My Shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return dir;
}

describe("imagePathFromPaste", () => {
  const dir = project();

  it("recognises a dragged image file in the ways terminals paste it", () => {
    const absolute = join(dir, "My Shot.png");
    expect(imagePathFromPaste(absolute.replace(" ", "\\ "), dir)).toBe(absolute);
    expect(imagePathFromPaste(`'${absolute}'`, dir)).toBe(absolute);
    expect(imagePathFromPaste(`"${absolute}"\n`, dir)).toBe(absolute);
    expect(imagePathFromPaste(`file://${encodeURI(absolute)}`, dir)).toBe(absolute);
    expect(imagePathFromPaste("My\\ Shot.png", dir)).toBe(absolute);
  });

  it("leaves other pastes as text", () => {
    expect(imagePathFromPaste(join(dir, "src/app.ts"), dir)).toBeUndefined();
    expect(imagePathFromPaste(join(dir, "missing.png"), dir)).toBeUndefined();
    expect(imagePathFromPaste(`${join(dir, "My Shot.png")}\nmore`, dir)).toBeUndefined();
  });

  it("reads the image with its type", () => {
    expect(readImageFile(join(dir, "My Shot.png"))).toEqual({ mimeType: "image/png", data: "iVBORw==" });
  });
});

describe("resolveMacClipboardImage", () => {
  const dir = project();
  const tempFile = join(dir, "clip.img");
  writeFileSync(tempFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  it("reads written clipboard image bytes with their declared MIME type", () => {
    expect(resolveMacClipboardImage(JSON.stringify({ kind: "written", mimeType: "image/png" }), tempFile)).toEqual({
      mimeType: "image/png",
      data: "iVBORw==",
    });
  });

  it("reads a copied Finder image file directly", () => {
    const shot = join(dir, "My Shot.png");
    expect(resolveMacClipboardImage(JSON.stringify({ kind: "file", path: shot }), join(dir, "missing.img"))).toEqual({
      mimeType: "image/png",
      data: "iVBORw==",
    });
  });

  it("ignores a copied non-image Finder file when there is no raw image fallback", () => {
    const code = join(dir, "src/app.ts");
    expect(resolveMacClipboardImage(JSON.stringify({ kind: "file", path: code }), tempFile)).toBeUndefined();
  });

  it("falls back to raw clipboard bytes when a non-image file URL also carries direct image data", () => {
    const code = join(dir, "src/app.ts");
    expect(
      resolveMacClipboardImage(JSON.stringify({ kind: "file", path: code, fallbackMime: "image/png" }), tempFile),
    ).toEqual({
      mimeType: "image/png",
      data: "iVBORw==",
    });
  });

  it("returns undefined on empty or malformed output", () => {
    expect(resolveMacClipboardImage("", tempFile)).toBeUndefined();
    expect(resolveMacClipboardImage("not-json", tempFile)).toBeUndefined();
  });
});

describe("project files", () => {
  it("adds every directory of the listed files", () => {
    expect(withDirectories(["src/utils/a.ts", "README.md"])).toEqual([
      "src/",
      "src/utils/",
      "README.md",
      "src/utils/a.ts",
    ]);
  });

  it("uses git's view of a repository and skips dependency folders elsewhere", async () => {
    const plain = project();
    expect(await projectFiles(plain)()).toEqual([
      "src/",
      "src/utils/",
      "My Shot.png",
      "src/app.ts",
      "src/utils/strings.ts",
    ]);
    const repo = project();
    writeFileSync(join(repo, ".gitignore"), "src/utils/\n");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const listed = await projectFiles(repo)();
    expect(listed).toContain("src/app.ts");
    expect(listed).toContain(".gitignore");
    expect(listed).not.toContain("src/utils/strings.ts");
  });

  it("lists hidden files and directories outside a repository, except version control, caches and dependencies", async () => {
    const plain = project();
    for (const path of [".agents/skills/demo/SKILL.md", ".env", "sub/.git/HEAD", ".venv/lib/a.py", ".cache/c.txt"]) {
      mkdirSync(join(plain, path, ".."), { recursive: true });
      writeFileSync(join(plain, path), "x\n");
    }
    // A worktree or submodule has a `.git` file instead of a directory.
    writeFileSync(join(plain, "sub/main.ts"), "x\n");
    writeFileSync(join(plain, "src/.git"), "gitdir: elsewhere\n");
    const listed = await projectFiles(plain)();
    expect(listed.filter((path) => path.split("/").some((name) => name.startsWith(".")))).toEqual([
      ".agents/",
      ".agents/skills/",
      ".agents/skills/demo/",
      ".agents/skills/demo/SKILL.md",
      ".env",
    ]);
    expect(listed).toContain("sub/main.ts");
    expect(suggestPaths(listed, ".agent")[0]).toBe(".agents/");
  });

  it("keeps the files closest to the top when there are too many to list", () => {
    const deep = Array.from({ length: 60_000 }, (_, i) => `a/b/c/${i}.ts`);
    const listed = withDirectories([...deep, "z/late.ts"]);
    expect(listed).toHaveLength(50_000);
    expect(listed).toContain("z/late.ts");
    expect(listed.slice(0, 4)).toEqual(["a/", "a/b/", "a/b/c/", "z/"]);
  });

  it("lists a directory named by a path outside the project, relative to it or from ~/", async () => {
    const dir = project();
    const inside = join(dir, "src");
    symlinkSync(join(dir, "src/utils"), join(dir, "linked"));
    const list = directoryEntries(inside);
    expect([...(await list("../"))].sort()).toEqual(["My Shot.png", "linked/", "node_modules/", "src/"]);
    expect(await list(`${dir}/src/utils/`)).toEqual(["strings.ts"]);
    expect(await list("../missing/")).toEqual([]);
    const home = await directoryEntries(dir)("~/");
    expect(home.length).toBeGreaterThan(0);
  });

  it("resolves @ words outside the project", () => {
    const dir = project();
    expect(resolveMentions(["../app.ts"], join(dir, "src/utils"))).toEqual([
      { path: join(dir, "src/app.ts"), label: "../app.ts", directory: false, lines: 3 },
    ]);
  });

  it("resolves @ words to files and directories, ignoring trailing punctuation and missing paths", () => {
    const dir = project();
    expect(resolveMentions(["src/app.ts，", "src/utils/", "nope.ts", "src/app.ts"], dir)).toEqual([
      { path: join(dir, "src/app.ts"), label: "src/app.ts", directory: false, lines: 3 },
      { path: join(dir, "src/utils"), label: "src/utils/", directory: true },
    ]);
  });
});
