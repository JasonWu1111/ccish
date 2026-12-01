import tokens from "./style-tokens.json" with { type: "json" };

/** The `@path` word the cursor is in; offsets count code points, `end` exclusive. */
export interface MentionToken {
  start: number;
  end: number;
  /** What follows the `@`. */
  query: string;
}

const MENU_ROWS = tokens.input.mentionRows;
const PATH_ROWS = tokens.input.mentionPathRows;

/** Characters that end a word before or after `@`: whitespace and full-width punctuation such as `？`. */
const BOUNDARY = /[\s\u3000-\u303f\uff00-\uffef]/u;

/**
 * The `@` word around the cursor: the `@` starts the input or follows whitespace or full-width
 * punctuation, and the cursor is inside the word or at its end.
 */
export function mentionAt(value: string, cursor: number): MentionToken | undefined {
  const list = [...value];
  let start = cursor;
  while (start > 0 && !BOUNDARY.test(list[start - 1] ?? "")) start--;
  if (list[start] !== "@") return undefined;
  let end = cursor;
  while (end < list.length && !BOUNDARY.test(list[end] ?? "")) end++;
  return { start, end, query: list.slice(start + 1, end).join("") };
}

function basename(path: string): string {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

function isSubsequence(query: string, text: string): boolean {
  let at = 0;
  for (const char of text) {
    if (char === query[at]) at++;
    if (at === query.length) return true;
  }
  return query.length === 0;
}

/** Lower-cased paths, kept per listing so typing does not redo it for every key. */
const lowered = new WeakMap<readonly string[], string[]>();

/** How well `lower` (a lower-cased path) matches; lower is better, `undefined` is no match. */
function score(lower: string, query: string): number | undefined {
  if (lower.startsWith(query)) return 0;
  if (basename(lower).startsWith(query)) return 1;
  if (lower.split("/").some((segment) => segment.startsWith(query))) return 2;
  if (lower.includes(query)) return 3;
  if (isSubsequence(query, lower)) return 4;
  return undefined;
}

/**
 * Paths offered for an `@` query, best first. An empty query lists the top-level entries; otherwise
 * prefix matches come before paths that merely contain the query, shorter paths first.
 */
export function suggestPaths(paths: readonly string[], query: string, limit = MENU_ROWS): string[] {
  if (query === "") {
    return paths
      .filter((path) => !path.slice(0, -1).includes("/"))
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
      .slice(0, limit);
  }
  const wanted = query.toLowerCase();
  let lower = lowered.get(paths);
  if (!lower) {
    lower = paths.map((path) => path.toLowerCase());
    lowered.set(paths, lower);
  }
  const scored: { path: string; rank: number }[] = [];
  paths.forEach((path, index) => {
    const rank = score(lower[index] ?? "", wanted);
    if (rank !== undefined) scored.push({ path, rank });
  });
  scored.sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return scored.slice(0, limit).map((entry) => entry.path);
}

/** An `@` query that names a directory by path: what comes before its last `/`, and the start of a name after it. */
export interface PathQuery {
  /** As typed, ending in `/`: such as `../`, `~/notes/` or `/`. */
  directory: string;
  prefix: string;
}

/**
 * The directory an `@` query browses: a query starting with `/`, `~/`, `./` or `../` lists that directory's
 * entries, wherever it is, instead of matching the project's files.
 */
export function pathQuery(query: string): PathQuery | undefined {
  if (!/^(?:\/|~\/|\.\.?\/)/u.test(query)) return undefined;
  const cut = query.lastIndexOf("/") + 1;
  return { directory: query.slice(0, cut), prefix: query.slice(cut) };
}

/**
 * Entries of the browsed directory offered for a path query: names starting with the typed prefix (case
 * ignored), hidden ones left out, directories (ending in `/`) before files, each in name order. Each is
 * the path to insert: the typed directory and the name, without a leading `./`.
 */
export function suggestEntries(entries: readonly string[], query: PathQuery, limit = PATH_ROWS): string[] {
  const wanted = query.prefix.toLowerCase();
  const base = query.directory.startsWith("./") ? query.directory.slice(2) : query.directory;
  return entries
    .filter((name) => !name.startsWith(".") && name.toLowerCase().startsWith(wanted))
    .sort(
      (a, b) =>
        Number(!a.endsWith("/")) - Number(!b.endsWith("/")) || a.localeCompare(b, undefined, { sensitivity: "base" }),
    )
    .slice(0, limit)
    .map((name) => base + name);
}

/**
 * Replaces the `@` word with the chosen path, leaving the cursor after it. A space follows the path unless
 * `space` is false, as for a directory that is being browsed into.
 */
export function acceptMention(
  value: string,
  token: MentionToken,
  path: string,
  space = true,
): { value: string; cursor: number } {
  const list = [...value];
  const inserted = [..."@", ...path, ...(space ? " " : "")];
  const rest = list.slice(token.end);
  // A space already after the word is reused.
  if (space && rest[0] === " ") rest.shift();
  const next = [...list.slice(0, token.start), ...inserted, ...rest];
  return { value: next.join(""), cursor: token.start + inserted.length };
}

/** `@path` words in a message, in order; the caller decides which of them name real files. */
export function mentionWords(text: string): string[] {
  const words: string[] = [];
  for (const match of text.matchAll(/(?:^|[\s\u3000-\u303f\uff00-\uffef])@([^\s\u3000-\u303f\uff00-\uffef]+)/gu)) {
    const word = match[1];
    if (word && !words.includes(word)) words.push(word);
  }
  return words;
}
