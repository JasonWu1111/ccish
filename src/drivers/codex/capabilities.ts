import { type Capabilities, emptyCapabilities } from "../../core/capabilities.ts";
import { pick } from "../../core/json.ts";

/** The app-server's thread and turn API is its v2. */
export const CODEX_PROTOCOL_VERSION = 2;

/** The version in the app-server's user agent, `originator/0.169.0 (…)`. */
export function versionOf(userAgent: unknown): string | undefined {
  return typeof userAgent === "string" ? /\/(\d+\.\d+\.\d+[^\s(]*)/u.exec(userAgent)?.[1] : undefined;
}

/**
 * What the app-server supports, which its `initialize` response does not list: the v2 thread API it
 * speaks has them all. Images depend on the model.
 */
export function codexCapabilities(initialize: unknown, images: boolean): Capabilities {
  const version = versionOf(pick(initialize, "userAgent"));
  return {
    ...emptyCapabilities(CODEX_PROTOCOL_VERSION),
    agent: { name: "codex", title: "Codex", ...(version ? { version } : {}) },
    sessions: {
      load: true,
      list: true,
      resume: true,
      fork: true,
      close: false,
      delete: false,
      additionalDirectories: true,
    },
    // Mentioned files go with the message as text inputs.
    prompt: { image: images, audio: false, embeddedContext: true },
    steering: true,
  };
}
