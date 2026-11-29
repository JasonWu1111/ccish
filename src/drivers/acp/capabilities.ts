import { type AuthMethod, type Capabilities, emptyCapabilities } from "../../core/capabilities.ts";
import { flag, isRecord, type JsonRecord, pick } from "../../core/json.ts";

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function authMethods(value: unknown): AuthMethod[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): AuthMethod[] => {
    const id = text(pick(entry, "id"));
    if (!id) return [];
    const description = text(pick(entry, "description"));
    return [{ id, name: text(pick(entry, "name")) ?? id, ...(description ? { description } : {}) }];
  });
}

/** Maps an ACP `initialize` response to capabilities using only fields the stable or unstable ACP v1 schema defines. */
export function capabilitiesFromInitialize(response: JsonRecord): Capabilities {
  const protocolVersion = typeof response.protocolVersion === "number" ? response.protocolVersion : 0;
  const base = emptyCapabilities(protocolVersion);
  const agent = pick(response, "agentCapabilities");
  const sessions = pick(agent, "sessionCapabilities");
  const info = pick(response, "agentInfo");
  const name = text(pick(info, "name"));
  const title = text(pick(info, "title"));
  const version = text(pick(info, "version"));
  return {
    ...base,
    agent: { ...(name ? { name } : {}), ...(title ? { title } : {}), ...(version ? { version } : {}) },
    sessions: {
      load: pick(agent, "loadSession") === true,
      list: flag(pick(sessions, "list")),
      resume: flag(pick(sessions, "resume")),
      fork: flag(pick(sessions, "fork")),
      close: flag(pick(sessions, "close")),
      delete: flag(pick(sessions, "delete")),
      additionalDirectories: flag(pick(sessions, "additionalDirectories")),
    },
    prompt: {
      image: pick(agent, "promptCapabilities", "image") === true,
      audio: pick(agent, "promptCapabilities", "audio") === true,
      embeddedContext: pick(agent, "promptCapabilities", "embeddedContext") === true,
    },
    systemPrompt: flag(pick(sessions, "systemPrompt")),
    mcp: {
      http: pick(agent, "mcpCapabilities", "http") === true,
      sse: pick(agent, "mcpCapabilities", "sse") === true,
    },
    logout: flag(pick(agent, "auth", "logout")),
    authMethods: authMethods(response.authMethods),
  };
}

export function asRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}
