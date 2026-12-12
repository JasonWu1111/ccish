import type { AnyMessage, Stream } from "@agentclientprotocol/sdk";
import { isRecord } from "../../core/json.ts";

export type RequestId = string | number;

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

export interface RpcHandlers {
  notification(method: string, params: unknown): void;
  /** A request from the server; answer it with `respond` or `respondError`. */
  request(id: RequestId, method: string, params: unknown): void;
  /** The connection ended; requests still waiting fail. */
  closed?(): void;
}

interface Pending {
  resolve(result: unknown): void;
  reject(error: Error): void;
}

/**
 * JSON-RPC over the app-server's newline-delimited stream. The app-server leaves out the `jsonrpc`
 * field, in its messages and in the ones it expects.
 */
export class RpcPeer {
  private nextId = 1;
  private readonly pending = new Map<RequestId, Pending>();
  private readonly writer: WritableStreamDefaultWriter<AnyMessage>;
  private ended = false;

  constructor(
    stream: Stream,
    private readonly handlers: RpcHandlers,
  ) {
    this.writer = stream.writable.getWriter();
    void this.read(stream.readable);
  }

  private async read(readable: ReadableStream<AnyMessage>): Promise<void> {
    const reader = readable.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        this.receive(value as unknown);
      }
    } catch {
      // The stream broke; the pending requests fail below.
    } finally {
      this.end();
    }
  }

  private receive(message: unknown): void {
    if (!isRecord(message)) return;
    const { id, method } = message;
    const hasId = typeof id === "string" || typeof id === "number";
    if (typeof method === "string") {
      if (hasId) this.handlers.request(id, method, message.params);
      else this.handlers.notification(method, message.params);
      return;
    }
    if (!hasId) return;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (isRecord(message.error)) {
      const text = typeof message.error.message === "string" ? message.error.message : "request failed";
      const code = typeof message.error.code === "number" ? message.error.code : undefined;
      entry.reject(new RpcError(text, code));
    } else entry.resolve(message.result);
  }

  private write(message: Record<string, unknown>): void {
    if (this.ended) return;
    this.writer.write(message as AnyMessage).catch(() => this.end());
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.ended) return Promise.reject(new RpcError(`connection closed before ${method}`));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (result) => resolve(result as T), reject });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ method, params });
  }

  respond(id: RequestId, result: unknown): void {
    this.write({ id, result });
  }

  respondError(id: RequestId, code: number, message: string): void {
    this.write({ id, error: { code, message } });
  }

  private end(): void {
    if (this.ended) return;
    this.ended = true;
    for (const entry of this.pending.values()) entry.reject(new RpcError("connection closed"));
    this.pending.clear();
    this.handlers.closed?.();
  }

  close(): void {
    this.end();
    void this.writer.close().catch(() => {});
  }
}
