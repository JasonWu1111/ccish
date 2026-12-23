import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReadiness, runNativeUnseen } from "./native-handoff.ts";

/**
 * An interface that is silent for a while as it starts, then takes the terminal over and appends
 * each line entered to a file. Enter is a carriage return, as in raw mode; `/exit` leaves.
 */
const FAKE_INTERFACE = `
const { appendFileSync } = require("node:fs");
const [, file, silence] = process.argv;
setTimeout(() => {
  process.stdin.setRawMode(true);
  process.stdin.setEncoding("utf8");
  process.stdout.write("\\x1b[?25l> ");
  let line = "";
  process.stdin.on("data", (data) => {
    for (const char of data) {
      if (char !== "\\r") line += char;
      else {
        appendFileSync(file, line + "\\n");
        if (line === "/exit") process.exit(0);
        line = "";
      }
    }
  });
}, Number(silence));
`;

const entered = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1) : []);

describe("runNativeUnseen", () => {
  it.concurrent.each([0, 1500])(
    "types the lines into an interface that is silent for %i ms as it starts",
    async (silence) => {
      const cwd = mkdtempSync(join(tmpdir(), "ccish-native-"));
      const file = join(cwd, "entered");
      const exited = await runNativeUnseen({
        command: process.execPath,
        args: ["-e", FAKE_INTERFACE, file, String(silence)],
        cwd,
        lines: ["/rename 会话 name", "/exit"],
      });
      expect(entered(file)).toEqual(["/rename 会话 name", "/exit"]);
      expect(exited).toBe(true);
    },
    30_000,
  );
});

describe("createReadiness", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Starts waiting; `result` is undefined until the wait resolves. */
  const waiting = (stopped = () => false) => {
    const readiness = createReadiness();
    const state: { result?: boolean } = {};
    void readiness.wait(stopped).then((result) => {
      state.result = result;
    });
    return { readiness, state };
  };

  it("does not take silence, echoed keys or a printed message for an interface that is ready", async () => {
    const { readiness, state } = waiting();
    await vi.advanceTimersByTimeAsync(5000);
    readiness.output("^[/mcp\r\nChecking for updates\r\n");
    await vi.advanceTimersByTimeAsync(5000);
    expect(state.result).toBeUndefined();
    readiness.output("\x1b[?25l");
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.result).toBe(true);
  });

  it("waits until the interface stops drawing", async () => {
    const { readiness, state } = waiting();
    for (let i = 0; i < 6; i++) {
      readiness.output("\x1b[H");
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(state.result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.result).toBe(true);
  });

  it("gives up on an interface that never starts drawing", async () => {
    const { state } = waiting();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(state.result).toBe(false);
  });

  it("stops waiting when the interface exits or the user cancels", async () => {
    let stopped = false;
    const { state } = waiting(() => stopped);
    await vi.advanceTimersByTimeAsync(1000);
    stopped = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(state.result).toBe(false);
  });
});
