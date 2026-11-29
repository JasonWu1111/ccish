import { execFileSync } from "node:child_process";

/** The macOS clipboard, which Ctrl+V reads. Callers keep only its text across a scenario. */
export const clipboard = {
  text: () => execFileSync("pbpaste", { encoding: "utf8" }),
  setText: (text: string) => execFileSync("pbcopy", { input: text }),
  setPng: (path: string) =>
    execFileSync("osascript", ["-e", `set the clipboard to (read (POSIX file "${path}") as «class PNGf»)`]),
};
