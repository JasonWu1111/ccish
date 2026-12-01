import { readFileSync } from "node:fs";

/** A version's section of the changelog: the lines under `## <version>`, up to the next `## ` heading. */
export function changelogSection(changelog: string, version: string): string | undefined {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${version}`);
  if (start < 0) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  const body = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  return body || undefined;
}

export interface ReleaseNotesOptions {
  /** The repository's web address, such as `https://github.com/owner/repo`. */
  repository: string;
  /** The tag of the release before this one, for the link to the changes since. */
  previousTag?: string;
}

/**
 * The GitHub release notes for a version, from its changelog section: the section's headings one level
 * up, the install command after its first paragraph (`ccish@next` for a prerelease), and a link to the
 * changes since the previous release. `undefined` when the changelog has no section for the version.
 */
export function releaseNotes(changelog: string, version: string, options: ReleaseNotesOptions): string | undefined {
  const section = changelogSection(changelog, version);
  if (!section) return undefined;
  let fenced = false;
  const body = section.split("\n").map((line) => {
    if (line.startsWith("```")) fenced = !fenced;
    return !fenced && /^#{3,} /u.test(line) ? line.slice(1) : line;
  });
  const paragraphEnd = body.indexOf("");
  const lead = paragraphEnd < 0 ? body : body.slice(0, paragraphEnd);
  const rest = paragraphEnd < 0 ? [] : body.slice(paragraphEnd + 1);
  const tag = version.includes("-") ? "next" : "latest";
  const parts = [lead.join("\n"), ["```sh", `npm install -g ccish@${tag}`, "```"].join("\n")];
  if (rest.length > 0) parts.push(rest.join("\n"));
  if (options.previousTag) {
    parts.push(`**Full Changelog**: ${options.repository}/compare/${options.previousTag}...v${version}`);
  }
  return `${parts.join("\n\n")}\n`;
}

/** `git+https://github.com/owner/repo.git` → `https://github.com/owner/repo`. */
export function repositoryUrl(url: string): string {
  return url.replace(/^git\+/u, "").replace(/\.git$/u, "");
}

// Usage: tsx scripts/release-notes.ts <version> [previous tag]
// Prints the notes, or exits with status 1 when CHANGELOG.md has no section for the version.
if (import.meta.url === `file://${process.argv[1]}`) {
  const [version, previousTag] = process.argv.slice(2);
  if (!version) {
    console.error("usage: tsx scripts/release-notes.ts <version> [previous tag]");
    process.exit(2);
  }
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { repository: { url: string } };
  const notes = releaseNotes(readFileSync("CHANGELOG.md", "utf8"), version, {
    repository: repositoryUrl(pkg.repository.url),
    ...(previousTag ? { previousTag } : {}),
  });
  if (!notes) {
    console.error(`CHANGELOG.md has no section "## ${version}": add the release notes to the release commit.`);
    process.exit(1);
  }
  process.stdout.write(notes);
}
