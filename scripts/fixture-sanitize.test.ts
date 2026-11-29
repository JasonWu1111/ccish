import { homedir, userInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { sanitizeEntries } from "./fixture-sanitize.ts";

const chunk = (text: string, meta?: unknown, messageId?: string) => ({
  t: 0,
  dir: "in",
  msg: {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "s",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
        ...(messageId ? { messageId } : {}),
      },
      ...(meta ? { _meta: meta } : {}),
    },
  },
});

const texts = (lines: string[]) =>
  lines.map((line) => (JSON.parse(line) as ReturnType<typeof chunk>).msg.params.update.content.text);

describe("sanitizeEntries", () => {
  it("scrubs a home path split across streamed chunks", () => {
    const home = homedir();
    const cut = Math.floor(home.length / 2);
    const lines = sanitizeEntries([chunk(`see ${home.slice(0, cut)}`), chunk(`${home.slice(cut)}/project/a.ts`)]);
    expect(lines.join("\n")).not.toContain(userInfo().username);
    expect(texts(lines)).toEqual(["see /home/user/project/a.ts"]);
  });

  it("keeps interleaved streams of different subagents and messages apart", () => {
    const child = (id: string) => ({ example: { child: id } });
    const streamOf = (params: Record<string, unknown>) =>
      (params._meta as { example?: { child?: string } } | undefined)?.example?.child;
    const lines = sanitizeEntries(
      [
        chunk("a1", child("A"), "m1"),
        chunk("b1", child("B"), "m1"),
        chunk("a2", child("A"), "m1"),
        chunk("x", undefined, "m3"),
        chunk("y", undefined, "m4"),
      ],
      { streamOf },
    );
    expect(texts(lines)).toEqual(["a1", "b1", "a2", "x", "y"]);
  });
});
