import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";

/** Mentioned files up to this size go inside the prompt; larger ones are sent as links. */
const EMBED_LIMIT_BYTES = 256 * 1024;

/** A mentioned file's text when it is small and not binary. */
export function embeddableText(path: string): string | undefined {
  try {
    const size = statSync(path).size;
    if (size > EMBED_LIMIT_BYTES) return undefined;
    const head = Buffer.alloc(Math.min(size, 8192));
    const fd = openSync(path, "r");
    try {
      readSync(fd, head, 0, head.length, 0);
    } finally {
      closeSync(fd);
    }
    if (head.includes(0)) return undefined;
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Entries listed for a mentioned directory. */
const LISTING_LIMIT = 500;

/** A mentioned directory's entries, one a line, directories ending in `/`. */
export function directoryListing(path: string): string | undefined {
  try {
    const entries = readdirSync(path, { withFileTypes: true })
      .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`)
      .sort();
    const shown = entries.slice(0, LISTING_LIMIT);
    if (entries.length > shown.length) shown.push(`… ${entries.length - shown.length} more`);
    return `${shown.join("\n")}\n`;
  } catch {
    return undefined;
  }
}
