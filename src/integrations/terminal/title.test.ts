import { describe, expect, it } from "vitest";
import { initialTranscript, type Transcript } from "../../core/transcript.ts";
import { createTerminalTitle, titleSequence } from "./title.ts";

function harness() {
  const written: string[] = [];
  let tick: (() => void) | undefined;
  const title = createTerminalTitle({
    agentName: "Antigravity",
    agentId: "agy",
    write: (text) => written.push(text),
    timers: {
      repeat: (run) => {
        tick = run;
        return 1;
      },
      stop: () => {
        tick = undefined;
      },
    },
  });
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching the title escape sequence is the point
  const shown = () => written.map((text) => /^\x1b\]0;(.*)\x07$/u.exec(text)?.[1]);
  return { title, shown, tick: () => tick?.(), spinning: () => tick !== undefined };
}

const state = (fields: { title?: string; active?: boolean }): Transcript => {
  const base = initialTranscript();
  return {
    ...base,
    ...(fields.title !== undefined ? { title: fields.title } : {}),
    turn: { ...base.turn, active: fields.active === true },
  };
};

describe("createTerminalTitle", () => {
  it("names the agent at start, turns the mark while a turn runs, and rests when it ends", () => {
    const { title, shown, tick, spinning } = harness();
    title.update(state({ active: true }));
    title.update(state({ title: "Add Sub Function", active: true }));
    tick();
    tick();
    title.update(state({ title: "Add Sub Function", active: false }));
    expect(shown()).toEqual([
      "✳ Antigravity",
      "◐ Antigravity",
      "◐ Add Sub Function",
      "◑ Add Sub Function",
      "◐ Add Sub Function",
      "✳ Add Sub Function",
    ]);
    expect(spinning()).toBe(false);
  });

  it("keeps the topic through a new session until it has a title of its own", () => {
    const { title, shown } = harness();
    title.update(state({ title: "First topic" }));
    title.update(state({}));
    title.update(state({ title: "Second topic" }));
    expect(shown()).toEqual(["✳ Antigravity", "✳ First topic", "✳ Second topic"]);
  });

  it("shows the session list, writes again after the agent's interface, and clears on exit", () => {
    const { title, shown } = harness();
    title.picker();
    title.update(state({ title: "Picked" }));
    title.refresh();
    title.clear();
    expect(shown()).toEqual(["✳ Antigravity", "agy · resume", "✳ Picked", "✳ Picked", ""]);
  });

  it("puts the name the user gave before the agent's title", () => {
    const { title, shown } = harness();
    title.update({ ...state({ title: "Agent title" }), name: "My name" });
    title.update(state({ title: "Agent title" }));
    expect(shown()).toEqual(["✳ Antigravity", "✳ My name", "✳ Agent title"]);
  });

  it("keeps control characters out of the sequence", () => {
    expect(titleSequence("a\x07b\x1b]0;c\nd")).toBe("\x1b]0;a b ]0;c d\x07");
  });
});
