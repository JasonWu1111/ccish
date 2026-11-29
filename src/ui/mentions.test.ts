import { describe, expect, it } from "vitest";
import { acceptMention, mentionAt, mentionWords, suggestPaths } from "./mentions.ts";

const PATHS = [
  ".github/",
  "README.md",
  "docs/",
  "docs/guide.md",
  "package.json",
  "src/",
  "src/app.ts",
  "src/utils/",
  "src/utils/numbers.ts",
  "src/utils/strings.ts",
  "test/app.test.ts",
];

describe("mentionAt", () => {
  it("finds the @ word the cursor is in or at the end of", () => {
    expect(mentionAt("@sr", 3)).toEqual({ start: 0, end: 3, query: "sr" });
    expect(mentionAt("look at @src/ut now", 15)).toEqual({ start: 8, end: 15, query: "src/ut" });
    expect(mentionAt("look at @src/ut now", 12)).toEqual({ start: 8, end: 15, query: "src/ut" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, end: 1, query: "" });
  });

  it("starts after full-width punctuation, as in Chinese text, but not after a letter or Han character", () => {
    expect(mentionAt("函数？@READ", 9)).toEqual({ start: 3, end: 9, query: "READ" });
    expect(mentionAt("看看@READ", 7)).toBeUndefined();
    expect(mentionAt("(@READ", 6)).toBeUndefined();
    expect(mentionAt("@src/app.ts，后面", 4)).toEqual({ start: 0, end: 11, query: "src/app.ts" });
  });

  it("ignores @ inside a word and words without one", () => {
    expect(mentionAt("me@example.com", 14)).toBeUndefined();
    expect(mentionAt("plain words", 5)).toBeUndefined();
    expect(mentionAt("@src now", 8)).toBeUndefined();
  });
});

describe("suggestPaths", () => {
  it("lists the top-level entries for a bare @", () => {
    expect(suggestPaths(PATHS, "")).toEqual([".github/", "docs/", "package.json", "README.md", "src/"]);
  });

  it("puts a file name match first, then paths that contain the query", () => {
    expect(suggestPaths(PATHS, "app")[0]).toBe("src/app.ts");
    expect(suggestPaths(PATHS, "app")).toContain("test/app.test.ts");
    expect(suggestPaths(PATHS, "READ")[0]).toBe("README.md");
  });

  it("follows a typed directory into its contents", () => {
    expect(suggestPaths(PATHS, "src/ut")).toEqual(["src/utils/", "src/utils/numbers.ts", "src/utils/strings.ts"]);
  });

  it("matches letters in order when nothing contains the query", () => {
    expect(suggestPaths(PATHS, "sutnum")).toEqual(["src/utils/numbers.ts"]);
    expect(suggestPaths(PATHS, "zzzz")).toEqual([]);
  });

  it("offers at most the measured number of rows", () => {
    const many = Array.from({ length: 40 }, (_, i) => `file-${i}.ts`);
    expect(suggestPaths(many, "file")).toHaveLength(15);
  });
});

describe("acceptMention", () => {
  it("replaces the word with the path and a space", () => {
    expect(acceptMention("@app", { start: 0, end: 4, query: "app" }, "src/app.ts")).toEqual({
      value: "@src/app.ts ",
      cursor: 12,
    });
  });

  it("keeps the text after the word and reuses a space already there", () => {
    expect(acceptMention("see @ap now", { start: 4, end: 7, query: "ap" }, "src/app.ts")).toEqual({
      value: "see @src/app.ts now",
      cursor: 16,
    });
  });
});

describe("mentionWords", () => {
  it("collects each @ word once, in order", () => {
    expect(mentionWords("@a.ts and @b/ then @a.ts, mail me@example.com")).toEqual(["a.ts", "b/", "a.ts,"]);
    expect(mentionWords("函数？@src/app.ts，以及看看@README.md")).toEqual(["src/app.ts"]);
  });
});
