import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { SessionController } from "../cli/controller.ts";
import type { AgentEvent } from "../core/events.ts";
import { App } from "./App.tsx";
import tokens from "./style-tokens.json" with { type: "json" };

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A turn that waits on a question, as Codex's `request_user_input` does. */
const ASKED: AgentEvent[] = [
  { type: "turn_started", prompt: "Add a script", at: Date.now() },
  {
    type: "tool_call",
    id: "question-7",
    fields: {
      kind: "other",
      status: "pending",
      summary: {
        label: "Question",
        questions: [
          {
            question: "Which language?",
            header: "Language",
            options: [{ label: "TypeScript" }, { label: "JavaScript" }],
            multiSelect: false,
          },
        ],
      },
    },
  },
  { type: "question_request", requestId: "7", toolCallId: "question-7" },
];

function mount() {
  const session = {
    prompt: vi.fn(() => new Promise<void>(() => {})),
    cancel: vi.fn(async () => {}),
    respondPermission: vi.fn(),
    answerQuestions: vi.fn(),
    setMode: vi.fn(async () => {}),
    setConfigOption: vi.fn(async () => {}),
    newSession: vi.fn(async () => {}),
  };
  const controller = new SessionController();
  controller.attach(session);
  const app = render(
    <App
      controller={controller}
      services={{}}
      info={{ agentName: "TestAgent", agentDetail: "1.0.0", cwd: "/w", displayCwd: "/w", nativeCommands: [] }}
    />,
  );
  for (const event of ASKED) controller.dispatch(event);
  return { app, session };
}

describe("App questions a running turn waits on", () => {
  it("shows the card during the turn and sends the answer back to it, not as a message", async () => {
    const { app, session } = mount();
    try {
      await wait(tokens.timing.questionCardGraceMs + 50);
      expect(app.lastFrame()).toContain("Which language?");
      app.stdin.write("1");
      await wait(30);
      expect(session.answerQuestions).toHaveBeenCalledWith("7", [
        { question: "Which language?", answer: "TypeScript" },
      ]);
      expect(session.prompt).not.toHaveBeenCalled();
    } finally {
      app.unmount();
    }
  });

  it("stops the turn when the card is put away with Esc", async () => {
    const { app, session } = mount();
    try {
      await wait(tokens.timing.questionCardGraceMs + 50);
      app.stdin.write("\x1b");
      await wait(80);
      expect(session.cancel).toHaveBeenCalledTimes(1);
      expect(session.answerQuestions).not.toHaveBeenCalled();
    } finally {
      app.unmount();
    }
  });
});
