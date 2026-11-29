import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../../core/events.ts";
import { initialTranscript, reduce, type Transcript } from "../../core/transcript.ts";
import { createIdleNotifier, notificationChannel, notificationSequence } from "./notify.ts";

function fakeTimers() {
  const pending = new Map<number, { run: () => void; ms: number }>();
  let next = 1;
  return {
    pending,
    set: (run: () => void, ms: number) => {
      pending.set(next, { run, ms });
      return next++;
    },
    clear: (handle: unknown) => pending.delete(handle as number),
    fire() {
      for (const [id, timer] of [...pending]) {
        pending.delete(id);
        timer.run();
      }
    },
  };
}

function setup(env: NodeJS.ProcessEnv) {
  const written: string[] = [];
  const timers = fakeTimers();
  const notifier = createIdleNotifier({ agentName: "Antigravity", env, write: (text) => written.push(text), timers });
  let state: Transcript = initialTranscript();
  const send = (event: AgentEvent) => {
    const before = state;
    state = reduce(state, event);
    notifier?.observe(event, before, state);
  };
  return { notifier, written, timers, send };
}

describe("terminal notifications", () => {
  it("picks the sequence each terminal shows and sends none elsewhere", () => {
    expect(notificationChannel({ TERM_PROGRAM: "iTerm.app" })).toBe("osc9");
    expect(notificationChannel({ TERM_PROGRAM: "ghostty" })).toBe("osc777");
    expect(notificationChannel({ TERM_PROGRAM: "Apple_Terminal" })).toBe("none");
    expect(notificationChannel({})).toBe("none");
    expect(createIdleNotifier({ agentName: "a", env: {}, write: () => {} })).toBeUndefined();
    expect(notificationSequence("osc9", "ccish", "x is waiting", {})).toBe("\x1b]9;x is waiting\x07");
    expect(notificationSequence("osc777", "ccish", "a;b", {})).toBe("\x1b]777;notify;ccish;a b\x07");
    expect(notificationSequence("osc9", "t", "m", { TMUX: "1" })).toBe("\x1bPtmux;\x1b\x1b]9;m\x07\x1b\\");
  });

  it("says the agent is waiting a minute after a turn ends", () => {
    const { written, timers, send } = setup({ TERM_PROGRAM: "iTerm.app" });
    send({ type: "turn_started", prompt: "hi", at: 0 });
    expect(timers.pending.size).toBe(0);
    send({ type: "turn_ended", stopReason: "end_turn", at: 1 });
    expect([...timers.pending.values()].map((timer) => timer.ms)).toEqual([60_000]);
    timers.fire();
    expect(written).toEqual(["\x1b]9;Antigravity is waiting for your input\x07"]);
  });

  it("stays quiet once the user types", () => {
    const { notifier, written, timers, send } = setup({ TERM_PROGRAM: "ghostty" });
    send({ type: "turn_started", prompt: "hi", at: 0 });
    send({ type: "turn_ended", stopReason: "end_turn", at: 1 });
    notifier?.activity();
    timers.fire();
    expect(written).toEqual([]);
  });

  it("asks for attention shortly after a permission request, unless it is answered first", () => {
    const { written, timers, send } = setup({ TERM_PROGRAM: "iTerm.app" });
    send({ type: "turn_started", prompt: "hi", at: 0 });
    send({ type: "permission_request", requestId: "1", options: [] });
    expect([...timers.pending.values()].map((timer) => timer.ms)).toEqual([6000]);
    send({ type: "permission_resolved", requestId: "1", kind: "allow_once" });
    expect(timers.pending.size).toBe(0);
    send({ type: "permission_request", requestId: "2", options: [] });
    timers.fire();
    expect(written).toEqual(["\x1b]9;Antigravity needs your permission\x07"]);
  });
});
