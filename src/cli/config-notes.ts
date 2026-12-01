import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import type { AgentProfile } from "../agents/types.ts";
import type { ConfigValueNote } from "../core/events.ts";

/** The picker is already open with the notes it had; a slower answer is not waited for. */
const READ_TIMEOUT_MS = 5000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export interface ConfigNotesReader {
  executable: string;
  cwd: string;
  /** Where a failed read is noted; the interface keeps the notes it had and shows nothing. */
  logFile?: string;
}

/**
 * Runs the profile's `configNotes` command for a config category and parses what it printed.
 * Resolves undefined when the profile has no notes for that category or the read fails.
 */
export function readConfigNotes(
  profile: Pick<AgentProfile, "configNotes">,
  category: string,
  reader: ConfigNotesReader,
): Promise<Readonly<Record<string, ConfigValueNote>> | undefined> {
  const notes = profile.configNotes;
  if (!notes || notes.category !== category) return Promise.resolve(undefined);
  const fail = (reason: string) => {
    if (reader.logFile) {
      try {
        appendFileSync(reader.logFile, `[ccish] config notes for ${category}: ${reason}\n`);
      } catch {
        // The log is a convenience; a read failure stays silent without it.
      }
    }
    return undefined;
  };
  return new Promise((resolveRead) => {
    execFile(
      reader.executable,
      [...notes.args],
      { cwd: reader.cwd, env: process.env, timeout: READ_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, encoding: "utf8" },
      (error, stdout) => {
        if (error) {
          resolveRead(fail(error.message.split("\n")[0] ?? "failed"));
          return;
        }
        try {
          resolveRead(notes.parse(stdout) ?? fail("unexpected output"));
        } catch (cause) {
          resolveRead(fail(`unexpected output: ${cause instanceof Error ? cause.message : String(cause)}`));
        }
      },
    );
  });
}
