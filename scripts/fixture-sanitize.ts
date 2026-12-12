import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { WORKSPACE_DIR } from "./capture-claude/workspace.ts";

/** Commands agy ships with; everything else in its command list comes from the user's own skills. */
const BUILTIN_COMMANDS = new Set([
  "goal",
  "compact",
  "schedule",
  "browser",
  "plan",
  "grill-me",
  "teamwork",
  "learn",
  "boost",
  "swarm",
]);

const WORKSPACE_PLACEHOLDER = "/workspace";

/** The system's temporary directory, under both of its names (macOS links `/var` to `/private/var`). */
function tempDirs(): string[] {
  const dir = tmpdir().replace(/\/$/u, "");
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {}
  return [...new Set([real, dir])].filter((entry) => entry.length > 1).sort((a, b) => b.length - a.length);
}

function scrubText(text: string): string {
  const user = userInfo().username;
  const home = homedir();
  const workspaceTail = WORKSPACE_DIR.slice(home.length);
  const scrubbed = tempDirs().reduce((value, dir) => value.split(dir).join("/tmp"), text);
  return scrubbed
    .split(WORKSPACE_DIR)
    .join(WORKSPACE_PLACEHOLDER)
    .split(`${home.slice(1)}${workspaceTail}`)
    .join(WORKSPACE_PLACEHOLDER.slice(1))
    .split(`/${user}${workspaceTail}`)
    .join(WORKSPACE_PLACEHOLDER)
    .split(home)
    .join("/home/user")
    .split(user)
    .join("user");
}

/** The Codex app-server's user agent names the terminal and the OS build; only its version is kept. */
function scrubUserAgent(record: Record<string, unknown>): Record<string, unknown> {
  const result = record.result as { userAgent?: unknown } | undefined;
  if (typeof result?.userAgent !== "string") return record;
  const version = /\/(\d+\.\d+\.\d+\S*)/u.exec(result.userAgent)?.[1] ?? "0.0.0";
  return { ...record, result: { ...result, userAgent: `ccish/${version} (fixture)` } };
}

function sanitizeMessage(message: unknown): unknown {
  if (typeof message !== "object" || message === null) return message;
  const record = scrubUserAgent(message as Record<string, unknown>);
  const update = (record.params as { update?: Record<string, unknown> } | undefined)?.update;
  if (record.method === "session/update" && update?.sessionUpdate === "available_commands_update") {
    const commands = Array.isArray(update.availableCommands) ? update.availableCommands : [];
    return {
      ...record,
      params: {
        ...(record.params as object),
        update: {
          ...update,
          availableCommands: commands.filter((c) => BUILTIN_COMMANDS.has(String((c as { name?: unknown }).name))),
        },
      },
    };
  }
  const result = record.result as { sessions?: unknown[] } | undefined;
  if (result && Array.isArray(result.sessions)) {
    return {
      ...record,
      result: {
        ...result,
        sessions: result.sessions.filter((s) => {
          const cwd = (s as { cwd?: unknown }).cwd;
          return cwd === WORKSPACE_DIR || cwd === WORKSPACE_PLACEHOLDER;
        }),
      },
    };
  }
  return record;
}

/** Removes machine paths, the user name, other sessions and personal skills from one recorded entry. */
export function sanitizeEntry(entry: { msg: unknown }): string {
  return scrubText(JSON.stringify({ ...entry, msg: sanitizeMessage(entry.msg) }));
}

interface Entry {
  t?: number;
  dir?: string;
  msg: unknown;
}

const TEXT_UPDATES = new Set(["agent_message_chunk", "agent_thought_chunk", "user_message_chunk"]);

/** Codex app-server notifications that stream text in `params.delta`. */
const CODEX_DELTAS = new Set([
  "item/agentMessage/delta",
  "item/reasoning/textDelta",
  "item/reasoning/summaryTextDelta",
  "item/commandExecution/outputDelta",
  "item/plan/delta",
]);

/**
 * Codex app-server warnings quote the user's own configuration (unknown settings, hook files); they
 * are left out of recordings.
 */
const CODEX_DROPPED = new Set(["warning", "configWarning"]);

export interface SanitizeOptions {
  /**
   * Tells apart text streams an agent interleaves beyond what ACP's `messageId` does, such as those
   * of subagents it marks in the notification's `_meta`.
   */
  streamOf?(params: Record<string, unknown>): string | undefined;
}

interface TextChunk {
  stream: string;
  text: string;
  /** Puts the joined text in place of the chunk's own. */
  set(entry: Entry, text: string): void;
}

/** A Codex app-server delta, streamed per item (and per reasoning summary part). */
function codexChunk(entry: Entry): TextChunk | undefined {
  const msg = entry.msg as { method?: unknown; params?: Record<string, unknown> };
  if (entry.dir !== "in" || typeof msg.method !== "string" || !CODEX_DELTAS.has(msg.method)) return undefined;
  const params = msg.params;
  if (!params || typeof params.delta !== "string") return undefined;
  return {
    stream: `${msg.method}:${String(params.itemId)}:${String(params.summaryIndex ?? params.contentIndex ?? "")}`,
    text: params.delta,
    set(target, text) {
      (target.msg as { params: { delta: string } }).params.delta = text;
    },
  };
}

/** The streamed text of an entry, with what identifies the stream it belongs to. */
function textChunk(entry: Entry, options: SanitizeOptions): TextChunk | undefined {
  const codex = codexChunk(entry);
  if (codex) return codex;
  const params = (entry.msg as { method?: unknown; params?: Record<string, unknown> }).params;
  const child = params ? options.streamOf?.(params) : undefined;
  if ((entry.msg as { method?: unknown }).method !== "session/update" || entry.dir !== "in" || !params)
    return undefined;
  const update = params.update as { sessionUpdate?: unknown; content?: { type?: unknown; text?: unknown } } | undefined;
  const kind = update?.sessionUpdate;
  if (typeof kind !== "string" || !TEXT_UPDATES.has(kind)) return undefined;
  if (update?.content?.type !== "text" || typeof update.content.text !== "string") return undefined;
  const messageId = (update as { messageId?: unknown }).messageId;
  return {
    stream: `${String(params.sessionId)}:${kind}:${String(child ?? "")}:${String(messageId ?? "")}`,
    text: update.content.text,
    set(target, text) {
      (target.msg as { params: { update: { content: { text: string } } } }).params.update.content.text = text;
    },
  };
}

/**
 * Joins consecutive chunks of one text stream before scrubbing: an agent may split a path or the user
 * name across chunks, where scrubbing chunk by chunk would miss it.
 */
function joinTextChunks(entries: readonly Entry[], options: SanitizeOptions): Entry[] {
  const out: Entry[] = [];
  let last: { entry: Entry; chunk: TextChunk; text: string } | undefined;
  for (const entry of entries) {
    const method = (entry.msg as { method?: unknown }).method;
    if (entry.dir === "in" && typeof method === "string" && CODEX_DROPPED.has(method)) continue;
    const chunk = textChunk(entry, options);
    if (chunk && last && last.chunk.stream === chunk.stream) {
      last.text += chunk.text;
      last.chunk.set(last.entry, last.text);
      continue;
    }
    const copy = structuredClone(entry);
    out.push(copy);
    last = chunk ? { entry: copy, chunk, text: chunk.text } : undefined;
  }
  return out;
}

/** Sanitizes a whole recording; use this rather than `sanitizeEntry` on single entries. */
export function sanitizeEntries(entries: readonly Entry[], options: SanitizeOptions = {}): string[] {
  return joinTextChunks(entries, options).map((entry) => sanitizeEntry(entry));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const file of process.argv.slice(2)) {
    const entries = readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Entry);
    writeFileSync(file, `${sanitizeEntries(entries).join("\n")}\n`);
    console.log(`sanitized ${file}`);
  }
}
