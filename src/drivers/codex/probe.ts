import type { AgentProfile } from "../../agents/types.ts";
import type { Capabilities } from "../../core/capabilities.ts";
import { pick } from "../../core/json.ts";
import { describeExit, startAgentProcess } from "../process.ts";
import { createRecorder, tapStream } from "../recording.ts";
import { ProbeError, type ProbeOptions, type ProbeResult } from "../types.ts";
import { CODEX_PROTOCOL_VERSION, codexCapabilities } from "./capabilities.ts";
import { parseModels } from "./mapping.ts";
import { RpcPeer } from "./rpc.ts";
import { IGNORED_NOTIFICATIONS } from "./session.ts";

/** Starts `codex app-server`, completes the handshake, reads the account and models, and stops it. */
export async function probeCodex(profile: AgentProfile, options: ProbeOptions): Promise<ProbeResult> {
  const agent = startAgentProcess({
    command: options.executable,
    args: profile.launchArgs,
    cwd: options.cwd,
    env: options.env,
    logFile: options.logFile,
  });
  const recorder = options.recordFile ? createRecorder(options.recordFile) : undefined;
  const stream = recorder ? tapStream(agent.stream, recorder.record) : agent.stream;
  const rpc = new RpcPeer(stream, {
    notification: () => {},
    request: (id, method) => rpc.respondError(id, -32601, `ccish does not handle ${method} while probing`),
  });
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const handshake = async () => {
      const initialize = await rpc.request("initialize", {
        clientInfo: { name: "ccish", title: "ccish", version: options.clientVersion },
        capabilities: {
          experimentalApi: true,
          requestAttestation: false,
          optOutNotificationMethods: IGNORED_NOTIFICATIONS,
        },
      });
      rpc.notify("initialized", {});
      const account = await rpc.request("account/read", {});
      const models = parseModels(pick(await rpc.request("model/list", {}), "data"));
      return { initialize, account, models };
    };
    const { initialize, account, models } = await Promise.race([
      handshake(),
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
    const signInRequired = pick(account, "requiresOpenaiAuth") === true;
    const accountType = pick(account, "account", "type");
    const capabilities: Capabilities = {
      ...codexCapabilities(initialize, models.find((model) => model.isDefault)?.images ?? false),
      authMethods: signInRequired
        ? [
            { id: "chatgpt", name: "ChatGPT sign-in (`codex login`)" },
            { id: "apiKey", name: "API key (`codex login --with-api-key`)" },
          ]
        : [],
    };
    return {
      handshake: {
        userAgent: pick(initialize, "userAgent"),
        platformOs: pick(initialize, "platformOs"),
        signedIn: typeof accountType === "string" || !signInRequired,
        ...(typeof accountType === "string" ? { accountType } : {}),
        models: models.map((model) => model.id),
      },
      capabilities,
      elapsedMs: Math.round(performance.now() - started),
      protocol: `app-server v${CODEX_PROTOCOL_VERSION}`,
    };
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    throw new ProbeError(error instanceof Error ? error.message : String(error), agent.stderrTail());
  } finally {
    clearTimeout(timer);
    rpc.close();
    await agent.stop();
    recorder?.save();
  }
}
