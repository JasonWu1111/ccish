import { client, methods } from "@agentclientprotocol/sdk";
import type { AgentProfile } from "../../agents/types.ts";
import type { Capabilities } from "../../core/capabilities.ts";
import type { JsonRecord } from "../../core/json.ts";
import { asRecord, capabilitiesFromInitialize } from "./capabilities.ts";
import { type ProcessExit, startAgentProcess } from "./process.ts";
import { createRecorder, tapStream } from "./recording.ts";

export const ACP_PROTOCOL_VERSION = 1;

export interface ProbeOptions {
  executable: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  logFile: string;
  timeoutMs: number;
  clientVersion: string;
  /** Writes the exchanged JSON-RPC messages here as NDJSON. */
  recordFile?: string;
}

export interface ProbeResult {
  handshake: JsonRecord;
  capabilities: Capabilities;
  elapsedMs: number;
}

export class ProbeError extends Error {
  constructor(
    message: string,
    readonly stderrTail: string,
  ) {
    super(message);
    this.name = "ProbeError";
  }
}

function describeExit(exit: ProcessExit): string {
  if (exit.error) return exit.error.message;
  if (exit.signal) return `signal ${exit.signal}`;
  return `exit code ${exit.code}`;
}

/** Starts the agent, completes the ACP handshake, and stops the agent again. */
export async function probe(profile: AgentProfile, options: ProbeOptions): Promise<ProbeResult> {
  const agent = startAgentProcess({
    command: options.executable,
    args: profile.launchArgs,
    cwd: options.cwd,
    env: options.env,
    logFile: options.logFile,
  });
  const recorder = options.recordFile ? createRecorder(options.recordFile) : undefined;
  const stream = recorder ? tapStream(agent.stream, recorder.record) : agent.stream;
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;

  try {
    const response = await Promise.race([
      client({ name: "ccish" }).connectWith(stream, (context) =>
        context.request(methods.agent.initialize, {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: "ccish", version: options.clientVersion },
        }),
      ),
      agent.exited.then((exit): never => {
        throw new ProbeError(`${profile.id} exited before the handshake (${describeExit(exit)})`, agent.stderrTail());
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ProbeError(`no handshake response within ${options.timeoutMs}ms`, agent.stderrTail())),
          options.timeoutMs,
        );
      }),
    ]);
    const handshake = asRecord(response);
    const generic = capabilitiesFromInitialize(handshake);
    const capabilities = profile.adjustCapabilities?.(generic, handshake) ?? generic;
    return { handshake, capabilities, elapsedMs: Math.round(performance.now() - started) };
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    throw new ProbeError(error instanceof Error ? error.message : String(error), agent.stderrTail());
  } finally {
    clearTimeout(timer);
    await agent.stop();
    recorder?.save();
  }
}
