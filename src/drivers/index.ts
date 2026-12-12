import type { AgentProfile } from "../agents/types.ts";
import type { AgentEvent } from "../core/events.ts";
import { probe as probeAcp } from "./acp/probe.ts";
import { AcpSession } from "./acp/session.ts";
import { probeCodex } from "./codex/probe.ts";
import { CodexSession } from "./codex/session.ts";
import type { DriverSession, ProbeOptions, ProbeResult, SessionStartOptions } from "./types.ts";

/** Starts the agent with the driver for its profile's protocol and returns its session. */
export function startSession(options: SessionStartOptions, emit: (event: AgentEvent) => void): Promise<DriverSession> {
  switch (options.profile.protocol) {
    case "acp":
      return AcpSession.start(options, emit);
    case "codex-app-server":
      return CodexSession.start(options, emit);
  }
}

/** Starts the agent, completes its protocol's handshake only, and stops it. */
export function probeAgent(profile: AgentProfile, options: ProbeOptions): Promise<ProbeResult> {
  switch (profile.protocol) {
    case "acp":
      return probeAcp(profile, options);
    case "codex-app-server":
      return probeCodex(profile, options);
  }
}

export { type DriverSession, ProbeError, type ProbeResult, SessionError } from "./types.ts";
