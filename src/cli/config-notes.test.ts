import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentProfile } from "../agents/types.ts";
import { readConfigNotes } from "./config-notes.ts";

/** A profile whose notes command is a Node.js one-liner, run with this Node.js as the agent's executable. */
function profileRunning(script: string, parse?: NonNullable<AgentProfile["configNotes"]>["parse"]) {
  return {
    configNotes: {
      category: "model",
      args: ["-e", script],
      parse:
        parse ??
        ((output: string) =>
          Object.fromEntries(
            (JSON.parse(output) as { id: string; load: number }[]).map((model) => [
              model.id,
              { text: `load ${model.load}%` },
            ]),
          )),
    },
  } satisfies Pick<AgentProfile, "configNotes">;
}

function reader() {
  const dir = mkdtempSync(join(tmpdir(), "ccish-notes-"));
  return { executable: process.execPath, cwd: dir, logFile: join(dir, "agent.log") };
}

describe("readConfigNotes", () => {
  it("parses what the command prints to standard output", async () => {
    const profile = profileRunning(
      'console.error("warming up"); console.log(JSON.stringify([{ id: "fast", load: 42 }]))',
    );
    expect(await readConfigNotes(profile, "model", reader())).toEqual({ fast: { text: "load 42%" } });
  });

  it("reads nothing for another category or a profile without notes", async () => {
    const profile = profileRunning("process.exit(3)");
    expect(await readConfigNotes(profile, "thought_level", reader())).toBeUndefined();
    expect(await readConfigNotes({}, "model", reader())).toBeUndefined();
  });

  it("logs a failed command or output it cannot parse, and reads nothing", async () => {
    const failing = reader();
    expect(await readConfigNotes(profileRunning("process.exit(3)"), "model", failing)).toBeUndefined();
    expect(readFileSync(failing.logFile, "utf8")).toMatch(/^\[ccish\] config notes for model: /u);

    const garbled = reader();
    expect(await readConfigNotes(profileRunning('console.log("not json")'), "model", garbled)).toBeUndefined();
    expect(readFileSync(garbled.logFile, "utf8")).toContain("unexpected output");
  });
});
