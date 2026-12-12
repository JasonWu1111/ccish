import { parseArgs } from "node:util";
import pkg from "../../package.json" with { type: "json" };
import { detect } from "../agents/detect.ts";
import { BUILTIN_AGENTS } from "../agents/index.ts";
import type { AgentProfile } from "../agents/types.ts";
import { ProbeError, probeAgent } from "../drivers/index.ts";
import { colorEnabled, createPainter } from "../ui/theme.ts";
import { ArgumentError, parseSessionArgs } from "./args.ts";
import { formatAgents, formatMissing, formatProbe, formatProbeFailure } from "./format.ts";
import { runInteractive, runPrint, UsageError } from "./interactive.tsx";
import { logFileFor } from "./paths.ts";

function usage(agents: readonly AgentProfile[]): string {
  return `Usage:
  ccish <agent> [prompt] [options]   Start an interactive session
  ccish agents [--json]              List supported agents and what is installed
  ccish probe <agent> [options]      Handshake only: print capabilities and sign-in methods

Session options:
  -c, --continue                     Continue the most recent session in this directory
  --resume [id]                      Resume a session by id, or list saved sessions
  --model <id>                       Select a model the agent offers
  --add-dir <path>                   Give the agent another directory (repeatable)
  --cwd <path>                       Working directory (default: current directory)
  --dangerously-skip-permissions     Pass the agent's own approve-everything flag
  -p, --print                        Run the agent's own non-interactive mode
  -- <args>                          Pass the remaining arguments to the agent

Probe options:
  --json                Print the handshake and capabilities as JSON
  --record <file>       Save the exchanged JSON-RPC messages as NDJSON
  --timeout <ms>        Handshake timeout (default 20000)

Agents: ${agents.map((agent) => agent.id).join(", ")}
`;
}

const out = (text: string) => process.stdout.write(`${text}\n`);
const err = (text: string) => process.stderr.write(`${text}\n`);

/** What a run of ccish works with: the agents it knows and the version it reports. */
interface Context {
  agents: readonly AgentProfile[];
  version: string;
}

function findAgent(context: Context, id: string): AgentProfile | undefined {
  return context.agents.find((profile) => profile.id === id);
}

async function agentsCommand(context: Context, json: boolean): Promise<number> {
  const detections = await Promise.all(context.agents.map((profile) => detect(profile)));
  if (json) {
    out(
      JSON.stringify(
        detections.map(({ profile, status, path, version }) => ({
          id: profile.id,
          name: profile.displayName,
          status,
          path,
          version,
          minVersion: profile.minVersion,
        })),
        null,
        2,
      ),
    );
  } else {
    out(formatAgents(createPainter(colorEnabled(process.stdout)), detections));
  }
  return 0;
}

async function probeCommand(
  context: Context,
  id: string | undefined,
  values: Record<string, unknown>,
): Promise<number> {
  const p = createPainter(colorEnabled(process.stdout));
  const profile = id ? findAgent(context, id) : undefined;
  if (!profile) {
    err(id ? `Unknown agent "${id}".` : "Missing agent name.");
    err(usage(context.agents));
    return 2;
  }
  const detection = await detect(profile);
  if (detection.status === "missing" || !detection.path) {
    err(formatMissing(p, detection));
    return 1;
  }
  const timeoutMs = Number(values.timeout ?? 20_000);
  const logFile = logFileFor(profile.id);
  try {
    const result = await probeAgent(profile, {
      executable: detection.path,
      cwd: process.cwd(),
      env: process.env,
      logFile,
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 20_000,
      clientVersion: context.version,
      ...(typeof values.record === "string" ? { recordFile: values.record } : {}),
    });
    if (values.json) {
      out(
        JSON.stringify(
          {
            agent: profile.id,
            path: detection.path,
            version: detection.version,
            status: detection.status,
            elapsedMs: result.elapsedMs,
            capabilities: result.capabilities,
            handshake: result.handshake,
          },
          null,
          2,
        ),
      );
    } else {
      if (detection.status === "outdated") err(formatMissing(p, detection));
      out(formatProbe(p, detection, result, logFile));
    }
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const tail = error instanceof ProbeError ? error.stderrTail : "";
    err(formatProbeFailure(p, profile, message, tail, logFile));
    return 1;
  }
}

async function sessionCommand(context: Context, profile: AgentProfile, argv: string[]): Promise<number> {
  const p = createPainter(colorEnabled(process.stderr));
  const parsed = parseSessionArgs(argv);
  const detection = await detect(profile);
  if (detection.status === "missing" || !detection.path) {
    err(formatMissing(p, detection));
    return 1;
  }
  if (detection.status === "outdated") err(formatMissing(p, detection));
  const options = {
    ...(parsed.prompt !== undefined ? { prompt: parsed.prompt } : {}),
    ...(parsed.resume !== undefined ? { resume: parsed.resume } : {}),
    ...(parsed.model !== undefined ? { model: parsed.model } : {}),
    continue: parsed.continue,
    addDirs: parsed.addDirs,
    skipPermissions: parsed.skipPermissions,
    cwd: parsed.cwd ?? process.cwd(),
    passthrough: parsed.passthrough,
    print: parsed.print,
    version: context.version,
  };
  return parsed.print ? runPrint(profile, detection, options) : runInteractive(profile, detection, options);
}

export interface RunOptions {
  /** Agents beyond the built-in ones, such as those of a private distribution. */
  agents?: readonly AgentProfile[];
  /** The version `--version` prints and the client reports to agents; ccish's own by default. */
  version?: string;
}

/** Runs the `ccish` command with `argv` (without the node and script paths) and resolves its exit code. */
export async function run(argv: string[], options: RunOptions = {}): Promise<number> {
  const context: Context = {
    agents: [...BUILTIN_AGENTS, ...(options.agents ?? [])],
    version: options.version ?? pkg.version,
  };
  const first = argv[0];
  const chosen = first ? findAgent(context, first) : undefined;
  if (chosen) {
    try {
      return await sessionCommand(context, chosen, argv.slice(1));
    } catch (error) {
      if (error instanceof ArgumentError || error instanceof UsageError) {
        err(`${error.message}`);
        if (error instanceof ArgumentError) err(usage(context.agents));
        return 2;
      }
      throw error;
    }
  }
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      json: { type: "boolean" },
      record: { type: "string" },
      timeout: { type: "string" },
    },
  });
  if (values.version) {
    out(context.version);
    return 0;
  }
  const [command, ...rest] = positionals;
  if (values.help || !command) {
    out(usage(context.agents));
    return values.help ? 0 : 2;
  }
  if (command === "agents") return agentsCommand(context, values.json === true);
  if (command === "probe") return probeCommand(context, rest[0], values);
  err(`Unknown command or agent "${command}".`);
  err(usage(context.agents));
  return 2;
}
