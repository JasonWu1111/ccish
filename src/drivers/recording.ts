import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Stream } from "@agentclientprotocol/sdk";

type Message = Stream extends { readable: ReadableStream<infer M> } ? M : never;

/** `out` is client → agent, `in` is agent → client. */
export type Direction = "out" | "in";

export interface RecordedMessage {
  /** Milliseconds since the recording started. */
  t: number;
  dir: Direction;
  msg: Message;
}

/** Passes every message through unchanged and reports it with its direction. */
export function tapStream(stream: Stream, onMessage: (dir: Direction, message: Message) => void): Stream {
  const readable = stream.readable.pipeThrough(
    new TransformStream<Message, Message>({
      transform(message, controller) {
        onMessage("in", message);
        controller.enqueue(message);
      },
    }),
  );
  const outgoing = new TransformStream<Message, Message>({
    transform(message, controller) {
      onMessage("out", message);
      controller.enqueue(message);
    },
  });
  void outgoing.readable.pipeTo(stream.writable).catch(() => {});
  return { readable, writable: outgoing.writable };
}

/** Collects messages and writes them as NDJSON, one `RecordedMessage` per line. */
export function createRecorder(file: string) {
  const started = performance.now();
  const lines: string[] = [];
  return {
    record(dir: Direction, msg: Message) {
      const entry: RecordedMessage = { t: Math.round(performance.now() - started), dir, msg };
      lines.push(JSON.stringify(entry));
    },
    save() {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, lines.length > 0 ? `${lines.join("\n")}\n` : "");
    },
  };
}
