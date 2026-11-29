import { homedir } from "node:os";
import { join } from "node:path";

/** Logs, input history and other state; `CCISH_HOME` moves it, as the end-to-end tests do. */
export const STATE_DIR = process.env.CCISH_HOME || join(homedir(), ".ccish");
export const LOGS_DIR = join(STATE_DIR, "logs");

function stamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function logFileFor(agentId: string, date = new Date()): string {
  return join(LOGS_DIR, `${agentId}-${stamp(date)}.log`);
}

/** Replaces the home directory with `~` for display. */
export function tildify(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}
