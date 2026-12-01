import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changelogSection, releaseNotes, repositoryUrl } from "./release-notes.ts";

const CHANGELOG = [
  "# Changelog",
  "",
  "Intro text.",
  "",
  "## 0.2.0",
  "",
  "A summary line",
  "on two lines.",
  "",
  "### Added",
  "",
  "- **A feature.** It works.",
  "",
  "```md",
  "### not a heading",
  "```",
  "",
  "## 0.1.0",
  "",
  "The first release.",
  "",
].join("\n");

const REPO = "https://github.com/owner/repo";

describe("changelogSection", () => {
  it("takes the lines under the version's heading, up to the next version", () => {
    expect(changelogSection(CHANGELOG, "0.1.0")).toBe("The first release.");
    expect(changelogSection(CHANGELOG, "0.2.0")?.split("\n")[0]).toBe("A summary line");
    expect(changelogSection(CHANGELOG, "0.2.0")).not.toContain("first release");
    expect(changelogSection(CHANGELOG, "0.3.0")).toBeUndefined();
    expect(changelogSection("## 0.3.0\n\n## 0.2.0\nx", "0.3.0")).toBeUndefined();
  });
});

describe("releaseNotes", () => {
  it("puts the install command after the first paragraph, raises headings and links the changes", () => {
    expect(releaseNotes(CHANGELOG, "0.2.0", { repository: REPO, previousTag: "v0.1.0" })).toBe(
      [
        "A summary line",
        "on two lines.",
        "",
        "```sh",
        "npm install -g ccish@latest",
        "```",
        "",
        "## Added",
        "",
        "- **A feature.** It works.",
        "",
        "```md",
        "### not a heading",
        "```",
        "",
        "**Full Changelog**: https://github.com/owner/repo/compare/v0.1.0...v0.2.0",
        "",
      ].join("\n"),
    );
  });

  it("installs a prerelease from next and leaves out the link without a previous tag", () => {
    const notes = releaseNotes("## 1.0.0-beta.1\n\nTry it.\n", "1.0.0-beta.1", { repository: REPO });
    expect(notes).toBe("Try it.\n\n```sh\nnpm install -g ccish@next\n```\n");
  });

  it("has nothing for a version without a section", () => {
    expect(releaseNotes(CHANGELOG, "9.9.9", { repository: REPO })).toBeUndefined();
  });

  it("has notes for the version in package.json", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    expect(releaseNotes(readFileSync("CHANGELOG.md", "utf8"), pkg.version, { repository: REPO })).toBeDefined();
  });
});

describe("repositoryUrl", () => {
  it("turns package.json's repository URL into the web address", () => {
    expect(repositoryUrl("git+https://github.com/owner/repo.git")).toBe(REPO);
    expect(repositoryUrl(REPO)).toBe(REPO);
  });
});
