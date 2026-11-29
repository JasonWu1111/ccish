import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../../core/events.ts";
import { initialTranscript, reduce } from "../../core/transcript.ts";
import { createWarpNotifier } from "./notify.ts";

function drive(env: NodeJS.ProcessEnv, events: AgentEvent[]): string[] {
  const written: string[] = [];
  const notify = createWarpNotifier({ agent: "agy", cwd: "/w", env }, (text) => written.push(text));
  let transcript = initialTranscript();
  for (const event of events) {
    const next = reduce(transcript, event);
    notify?.(event, transcript, next);
    transcript = next;
  }
  return written;
}

const events: AgentEvent[] = [
  { type: "session_ready", sessionId: "s1" },
  { type: "turn_started", prompt: "hi", at: 0 },
  { type: "message_chunk", role: "assistant", text: "hello" },
  { type: "turn_ended", stopReason: "end_turn", at: 1 },
];

describe("createWarpNotifier", () => {
  it("stays silent outside Warp", () => {
    expect(drive({ TERM_PROGRAM: "iTerm.app" }, events)).toEqual([]);
  });

  it("sends OSC 777 cli-agent events for session start, prompt and stop", () => {
    const written = drive({ TERM_PROGRAM: "WarpTerminal" }, events);
    const payloads = written.map((text) => {
      expect(text.startsWith("\x1b]777;notify;warp://cli-agent;")).toBe(true);
      expect(text.endsWith("\x07")).toBe(true);
      return JSON.parse(text.slice("\x1b]777;notify;warp://cli-agent;".length, -1));
    });
    expect(payloads.map((p) => p.event)).toEqual(["session_start", "prompt_submit", "stop"]);
    expect(payloads[2]).toMatchObject({ v: 1, agent: "agy", session_id: "s1", response: "hello" });
  });

  it("wraps the sequence for tmux passthrough", () => {
    const [first] = drive({ TERM_PROGRAM: "WarpTerminal", TMUX: "1" }, events);
    expect(first?.startsWith("\x1bPtmux;\x1b\x1b]777")).toBe(true);
  });
});
