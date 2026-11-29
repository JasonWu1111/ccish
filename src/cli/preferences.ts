import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "./paths.ts";

export const PREFERENCES_FILE = join(STATE_DIR, "preferences.json");

/** Choices ccish keeps for one agent between runs. */
export interface Preferences {
  /** The session mode last chosen with Shift+Tab. */
  mode(): string | undefined;
  /** Remembers the mode; undefined forgets it, so the next session starts in the agent's default. */
  setMode(mode: string | undefined): void;
  /** The name given to a session with /rename, by session id. */
  sessionName(sessionId: string): string | undefined;
  setSessionName(sessionId: string, name: string): void;
}

type Stored = Record<string, { mode?: string; names?: Record<string, string> }>;

function read(file: string): Stored {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Stored) : {};
  } catch {
    return {};
  }
}

/** Preferences kept per agent in a JSON file, read when asked for so concurrent sessions see each other's choices. */
export function filePreferences(agentId: string, file = PREFERENCES_FILE): Preferences {
  return {
    mode() {
      const mode = read(file)[agentId]?.mode;
      return typeof mode === "string" && mode ? mode : undefined;
    },
    setMode(mode) {
      const stored = read(file);
      const { mode: _forgotten, ...rest } = stored[agentId] ?? {};
      stored[agentId] = mode ? { ...rest, mode } : rest;
      write(file, stored);
    },
    sessionName(sessionId) {
      const name = read(file)[agentId]?.names?.[sessionId];
      return typeof name === "string" && name ? name : undefined;
    },
    setSessionName(sessionId, name) {
      const stored = read(file);
      const entry = stored[agentId] ?? {};
      stored[agentId] = { ...entry, names: { ...entry.names, [sessionId]: name } };
      write(file, stored);
    },
  };
}

function write(file: string, stored: Stored): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
  } catch {
    // What cannot be saved is only missing next time: the agent's default mode, a session without its name.
  }
}

/**
 * The remembered mode as sessions apply it. A mode that skips permission requests is not remembered:
 * as with --dangerously-skip-permissions, each run chooses it itself, and choosing it forgets the
 * remembered mode. A run started with that option keeps the mode it gives, so nothing is applied.
 */
export function sessionModePreference(
  preferences: Preferences,
  options: { bypasses(mode: string): boolean; skipPermissions: boolean },
): Preferences {
  return {
    mode() {
      if (options.skipPermissions) return undefined;
      const mode = preferences.mode();
      return mode && !options.bypasses(mode) ? mode : undefined;
    },
    setMode(mode) {
      preferences.setMode(mode && !options.bypasses(mode) ? mode : undefined);
    },
    sessionName: (sessionId) => preferences.sessionName(sessionId),
    setSessionName: (sessionId, name) => preferences.setSessionName(sessionId, name),
  };
}
