/** What an agent supports, as the UI and session controller see it. */
export interface Capabilities {
  protocolVersion: number;
  agent: { name?: string; title?: string; version?: string };
  sessions: {
    load: boolean;
    list: boolean;
    resume: boolean;
    fork: boolean;
    close: boolean;
    delete: boolean;
    additionalDirectories: boolean;
  };
  prompt: { image: boolean; audio: boolean; embeddedContext: boolean };
  /** The agent accepts extra system-prompt text for a session. */
  systemPrompt: boolean;
  mcp: { http: boolean; sse: boolean };
  /** Messages sent during a running turn join that turn. */
  steering: boolean;
  logout: boolean;
  authMethods: AuthMethod[];
}

export interface AuthMethod {
  id: string;
  name: string;
  description?: string;
}

export function emptyCapabilities(protocolVersion: number): Capabilities {
  return {
    protocolVersion,
    agent: {},
    sessions: {
      load: false,
      list: false,
      resume: false,
      fork: false,
      close: false,
      delete: false,
      additionalDirectories: false,
    },
    prompt: { image: false, audio: false, embeddedContext: false },
    systemPrompt: false,
    mcp: { http: false, sse: false },
    steering: false,
    logout: false,
    authMethods: [],
  };
}
