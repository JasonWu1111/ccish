import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { agy } from "../../agents/agy/profile.ts";
import type { AgentProfile } from "../../agents/types.ts";
import type { RecordedMessage } from "../recording.ts";
import { asRecord, capabilitiesFromInitialize } from "./capabilities.ts";

function handshakeFrom(agentId: string) {
  const messages = readFileSync(new URL(`../../../fixtures/${agentId}/handshake.ndjson`, import.meta.url), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RecordedMessage);
  const request = messages.find((m) => m.dir === "out" && "method" in m.msg && m.msg.method === "initialize");
  const requestId = request && "id" in request.msg ? request.msg.id : undefined;
  const response = messages.find((m) => m.dir === "in" && "id" in m.msg && m.msg.id === requestId && "result" in m.msg);
  if (!response || !("result" in response.msg)) throw new Error(`no initialize response in ${agentId} fixture`);
  return asRecord(response.msg.result);
}

function capabilitiesFor(profile: AgentProfile) {
  const handshake = handshakeFrom(profile.id);
  const generic = capabilitiesFromInitialize(handshake);
  return { generic, adjusted: profile.adjustCapabilities?.(generic, handshake) ?? generic };
}

describe("capabilitiesFromInitialize with the agy handshake", () => {
  const { generic, adjusted } = capabilitiesFor(agy);

  it("maps the session capabilities agy declares in the ACP schema", () => {
    expect(generic.sessions).toEqual({
      load: true,
      list: true,
      resume: true,
      fork: false,
      close: true,
      delete: false,
      additionalDirectories: true,
    });
    expect(generic.prompt).toEqual({ image: true, audio: false, embeddedContext: true });
    expect(generic.logout).toBe(true);
  });

  it("leaves extension-only features off in the generic mapping", () => {
    expect(generic.systemPrompt).toBe(false);
    expect(generic.steering).toBe(false);
  });

  it("enables system-prompt appending from the Antigravity extension field", () => {
    expect(adjusted.systemPrompt).toBe(true);
  });

  it("lists every declared sign-in method", () => {
    expect(generic.authMethods.map((method) => method.id)).toEqual([
      "oauth-personal",
      "oauth-business",
      "gemini-api-key",
      "agent-platform",
    ]);
  });
});

describe("capabilitiesFromInitialize with schema fields", () => {
  it("maps fork, system prompt and MCP over HTTP", () => {
    const capabilities = capabilitiesFromInitialize({
      protocolVersion: 1,
      agentCapabilities: {
        sessionCapabilities: { fork: {}, systemPrompt: {} },
        mcpCapabilities: { http: true, sse: false },
      },
    });
    expect(capabilities.sessions.fork).toBe(true);
    expect(capabilities.systemPrompt).toBe(true);
    expect(capabilities.mcp).toEqual({ http: true, sse: false });
    expect(capabilities.steering).toBe(false);
  });
});

describe("capabilitiesFromInitialize with sparse input", () => {
  it("treats missing fields as unsupported", () => {
    const capabilities = capabilitiesFromInitialize({ protocolVersion: 1 });
    expect(capabilities.sessions.load).toBe(false);
    expect(capabilities.prompt.image).toBe(false);
    expect(capabilities.authMethods).toEqual([]);
  });
});
