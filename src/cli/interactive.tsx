import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { render } from "ink";
import type { Detection } from "../agents/detect.ts";
import type { AgentProfile } from "../agents/types.ts";
import type { AgentEvent, SessionSummary } from "../core/events.ts";
import type { Transcript } from "../core/transcript.ts";
import { type DriverSession, SessionError, startSession } from "../drivers/index.ts";
import { createIdleNotifier } from "../integrations/terminal/notify.ts";
import { createTerminalTitle, type TerminalTitle } from "../integrations/terminal/title.ts";
import { createWarpNotifier } from "../integrations/warp/notify.ts";
import { App, type AppServices } from "../ui/App.tsx";
import { mentionWords } from "../ui/mentions.ts";
import { modeStyleFor } from "../ui/render.ts";
import tokens from "../ui/style-tokens.json" with { type: "json" };
import { colorEnabled, createPainter } from "../ui/theme.ts";
import { imagePathFromPaste, readClipboardImage, readClipboardText, readImageFile } from "./clipboard.ts";
import { readConfigNotes } from "./config-notes.ts";
import { type PrintedCommand, SessionController } from "./controller.ts";
import { directoryEntries, projectFiles, resolveMentions } from "./files.ts";
import { formatProbeFailure } from "./format.ts";
import { fileHistory } from "./history.ts";
import { LocalShell } from "./local-shell.ts";
import { enterAlternateScreen, leaveAlternateScreen, runNativeInterface, runNativeUnseen } from "./native-handoff.ts";
import { logFileFor, tildify } from "./paths.ts";
import { filePreferences, sessionModePreference } from "./preferences.ts";
import { checkDirectory, copyText, gitChanges, gitFileTexts, insideDirectory } from "./workspace-tools.ts";

export interface SessionOptions {
  prompt?: string;
  /** `true` lists sessions; a string loads that session. */
  resume?: string | true;
  continue?: boolean;
  model?: string;
  addDirs: string[];
  skipPermissions: boolean;
  cwd: string;
  passthrough: string[];
  print: boolean;
  version: string;
}

export class UsageError extends Error {}

function clearStatus(interactive: boolean): void {
  if (interactive) process.stdout.write("\r\x1b[2K");
}

/** Agent launch arguments for the generic options; unsupported options are usage errors. */
export function launchArguments(profile: AgentProfile, options: SessionOptions): string[] {
  const args: string[] = [];
  // Without a launch flag, directories go to the session over ACP; startOnce checks the agent takes them.
  for (const dir of options.addDirs) {
    if (profile.options.addDir) args.push(...profile.options.addDir(resolve(options.cwd, dir)));
  }
  if (options.skipPermissions) {
    if (!profile.options.skipPermissions)
      throw new UsageError(`${profile.id} does not support --dangerously-skip-permissions`);
    args.push(...profile.options.skipPermissions);
  }
  return [...args, ...options.passthrough];
}

export function runPrint(profile: AgentProfile, detection: Detection, options: SessionOptions): number {
  if (!profile.options.print) throw new UsageError(`${profile.id} has no non-interactive mode`);
  if (!options.prompt) throw new UsageError("--print needs a prompt");
  const result = spawnSync(
    detection.path as string,
    [...profile.options.print(options.prompt), ...options.passthrough],
    {
      cwd: options.cwd,
      stdio: "inherit",
    },
  );
  return result.status ?? 1;
}

function pickModel(
  profile: AgentProfile,
  wanted: string,
  configs: { id: string; category?: string; values: { value: string; name: string }[] }[],
) {
  const option = configs.find((config) => config.category === "model" || config.id === "model");
  if (!option) throw new UsageError(`${profile.id} does not expose a model option`);
  const match = option.values.find(
    (value) => value.value.toLowerCase() === wanted.toLowerCase() || value.name.toLowerCase() === wanted.toLowerCase(),
  );
  if (!match) {
    throw new UsageError(
      `unknown model "${wanted}". Available: ${option.values.map((value) => value.value).join(", ")}`,
    );
  }
  return { configId: option.id, value: match.value };
}

function formatSessions(sessions: SessionSummary[]): string {
  if (sessions.length === 0) return "No saved sessions for this directory.";
  const rows = sessions
    .slice(0, 20)
    .map((session) => `  ${session.sessionId}  ${session.updatedAt ?? ""}  ${session.title ?? ""}`.trimEnd());
  return ["Saved sessions (resume with --resume <id>):", ...rows].join("\n");
}

/** A printed command that runs longer than this is stopped; the agent alone can take half a minute to start. */
const PRINTED_TIMEOUT_MS = 120_000;

/** Runs a command of the agent's own interface in its non-interactive mode and collects what it prints. */
function runPrinted(
  profile: AgentProfile,
  executable: string,
  cwd: string,
  command: string,
  signal: AbortSignal,
): Promise<PrintedCommand> {
  const args = profile.options.print?.(command);
  if (!args) return Promise.resolve({ exitCode: 0, output: "", needsInterface: true });
  return new Promise((resolveRun) => {
    const child = spawn(executable, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"], signal });
    let output = "";
    const collect = (chunk: Buffer) => {
      output += chunk.toString("utf8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => child.kill("SIGTERM"), PRINTED_TIMEOUT_MS);
    const finish = (exitCode: number) => {
      clearTimeout(timer);
      resolveRun({ exitCode, output, needsInterface: profile.native?.printUnavailable?.(output) === true });
    };
    child.on("error", (error) => {
      output += error.message;
      finish(1);
    });
    child.on("close", (code) => finish(code ?? 1));
  });
}

type RunOutcome = { kind: "exit"; code: number } | { kind: "handoff"; text: string; sessionId?: string };

interface RunPlan {
  resume?: string | true;
  continue?: boolean;
  model?: string;
  prompt?: string;
  /** Set after returning from the agent's own interface; a failed load starts a new session instead. */
  returning?: boolean;
}

export async function runInteractive(
  profile: AgentProfile,
  detection: Detection,
  options: SessionOptions,
): Promise<number> {
  const extraArgs = launchArguments(profile, options);
  if (options.resume === true && options.prompt) {
    throw new UsageError("--resume without a session id opens the session list and takes no prompt");
  }
  if (options.resume !== true && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    throw new UsageError("an interactive session needs a terminal; use --print for non-interactive runs");
  }
  let plan: RunPlan = {
    ...(options.resume !== undefined ? { resume: options.resume } : {}),
    ...(options.continue ? { continue: true } : {}),
    ...(options.model ? { model: options.model } : {}),
    ...(options.prompt ? { prompt: options.prompt } : {}),
  };
  // The terminal's tab or window title, kept across returns from the agent's own interface.
  const title = process.stdout.isTTY
    ? createTerminalTitle({
        agentName: profile.displayName,
        agentId: profile.id,
        write: (text) => process.stdout.write(text),
      })
    : undefined;
  try {
    for (;;) {
      const outcome = await runOnce(profile, detection, options, extraArgs, plan, title);
      if (outcome.kind === "exit") return outcome.code;
      const native = profile.native;
      if (!native) return 0;
      enterAlternateScreen();
      await runNativeInterface({
        command: detection.path as string,
        args: outcome.sessionId ? native.resumeArgs(outcome.sessionId) : [],
        cwd: options.cwd,
        ...(native.typeCommand === false ? {} : { typeOnReady: outcome.text }),
      });
      leaveAlternateScreen();
      title?.refresh();
      plan = outcome.sessionId ? { resume: outcome.sessionId, returning: true } : { returning: true };
    }
  } finally {
    title?.clear();
  }
}

async function runOnce(
  profile: AgentProfile,
  detection: Detection,
  options: SessionOptions,
  extraArgs: string[],
  plan: RunPlan,
  title?: TerminalTitle,
): Promise<RunOutcome> {
  const painter = createPainter(colorEnabled(process.stdout));
  const write = (text: string) => process.stdout.write(text);
  const warp = createWarpNotifier({ agent: profile.id, cwd: options.cwd, env: process.env }, write);
  const idle = createIdleNotifier({ agentName: profile.displayName, env: process.env, write });
  const observe = (event: AgentEvent, before: Transcript, after: Transcript) => {
    warp?.(event, before, after);
    idle?.observe(event, before, after);
    title?.update(after);
  };
  const shell = new LocalShell(options.cwd);
  const preferences = sessionModePreference(filePreferences(profile.id), {
    bypasses: (mode) => modeStyleFor(mode, profile.modeStyles) === "bypass",
    skipPermissions: options.skipPermissions,
  });
  const controller = new SessionController(observe, shell, preferences);
  const logFile = logFileFor(profile.id);
  const interactive = process.stdout.isTTY === true;
  if (interactive) process.stdout.write(painter.color(`Starting ${profile.displayName}…`, "text.secondary"));
  let session: DriverSession;
  try {
    session = await startSession(
      {
        profile,
        executable: detection.path as string,
        cwd: options.cwd,
        env: process.env,
        logFile,
        clientVersion: options.version,
        extraArgs,
        additionalDirectories: options.addDirs.map((dir) => resolve(options.cwd, dir)),
        ...(process.env.CCISH_RECORD ? { recordFile: process.env.CCISH_RECORD } : {}),
      },
      controller.dispatch,
    );
  } catch (error) {
    clearStatus(interactive);
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `${formatProbeFailure(painter, profile, message, error instanceof SessionError ? error.stderrTail : "", logFile)}\n`,
    );
    return { kind: "exit", code: 1 };
  }
  if (options.addDirs.length > 0 && !profile.options.addDir && !session.capabilities.sessions.additionalDirectories) {
    clearStatus(interactive);
    await session.close();
    throw new UsageError(`${profile.id} does not support --add-dir`);
  }
  controller.attach(session);

  let startupSessions: SessionSummary[] | undefined;
  try {
    if (plan.resume === true) {
      const sessions = await session.listSessions();
      if (!interactive || !process.stdin.isTTY) {
        clearStatus(interactive);
        process.stdout.write(`${formatSessions(sessions)}\n`);
        await session.close();
        return { kind: "exit", code: 0 };
      }
      if (sessions.length > 0) startupSessions = sessions;
      else {
        await session.newSession();
        controller.dispatch({
          type: "notice",
          tone: "info",
          text: "No saved sessions for this directory; started a new one.",
        });
      }
    }
    if (typeof plan.resume === "string") {
      try {
        await session.loadSession(plan.resume);
      } catch (error) {
        if (!plan.returning) throw error;
        await session.newSession();
        controller.dispatch({
          type: "notice",
          tone: "warning",
          text: `Could not reload the session after returning from ${profile.displayName}; started a new one.`,
        });
      }
    } else if (plan.resume === true) {
      // Chosen in the session list once the interface is up.
    } else if (plan.continue) {
      const [latest] = await session.listSessions();
      if (latest) await session.loadSession(latest.sessionId);
      else await session.newSession();
    } else await session.newSession();
    if (!startupSessions) await controller.applyPreferredMode();
    // The session list knows a loaded session's title when the agent does not report it while loading.
    if (typeof plan.resume === "string" || plan.continue) {
      controller.restoreName();
      void controller.lookUpTitle();
    }
    if (plan.model && !startupSessions) {
      const { configId, value } = pickModel(profile, plan.model, controller.getState().transcript.config);
      await session.setConfigOption(configId, value);
    }
  } catch (error) {
    clearStatus(interactive);
    await session.close();
    if (error instanceof UsageError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${formatProbeFailure(painter, profile, message, session.stderrTail(), logFile)}\n`);
    return { kind: "exit", code: 1 };
  }
  clearStatus(interactive);

  const capabilities = session.capabilities;
  const files = projectFiles(options.cwd);
  const services: AppServices = {
    history: fileHistory(options.cwd),
    readClipboardImage: () => readClipboardImage(),
    readClipboardText: () => readClipboardText(),
    imageFromPaste: (text) => {
      const path = imagePathFromPaste(text, options.cwd);
      return path ? readImageFile(path) : undefined;
    },
    listFiles: files,
    listDirectory: directoryEntries(options.cwd),
    resolveMentions: (text) => resolveMentions(mentionWords(text), options.cwd),
    onActivity: () => idle?.activity(),
    runPrinted: (command, signal) => runPrinted(profile, detection.path as string, options.cwd, command, signal),
    ...(profile.configNotes
      ? {
          readOptionNotes: (category: string) =>
            readConfigNotes(profile, category, { executable: detection.path as string, cwd: options.cwd, logFile }),
        }
      : {}),
    ...(session.renameSession
      ? { renameSession: (name: string) => renameInSession(session, name) }
      : profile.native?.rename && capabilities.sessions.list
        ? {
            renameSession: (name: string, signal: AbortSignal) =>
              renameInAgent(profile, detection.path as string, options.cwd, session, name, signal),
          }
        : {}),
    copyText: (text) => copyText(text),
    gitChanges: () => gitChanges(options.cwd),
    gitFileTexts: (path) => gitFileTexts(options.cwd, path),
    checkDirectory: (typed) => {
      const checked = checkDirectory(options.cwd, typed);
      return { ...checked, covered: session.directories.some((root) => insideDirectory(root, checked.path)) };
    },
    ...(startupSessions && plan.model
      ? {
          afterStartupResume: async () => {
            try {
              const { configId, value } = pickModel(
                profile,
                plan.model as string,
                controller.getState().transcript.config,
              );
              await session.setConfigOption(configId, value);
            } catch (error) {
              controller.dispatch({
                type: "notice",
                tone: "error",
                text: error instanceof Error ? error.message : String(error),
              });
            }
          },
        }
      : {}),
  };
  // Rendering asks the terminal about the kitty keyboard protocol; with echo still on, the terminal's
  // reply would be printed as `^[[?0u`. Raw mode turns echo off first (Ink restores the mode on exit).
  // It is not set earlier, so Ctrl+C still stops a slow agent start.
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  if (startupSessions) title?.picker();
  const instance = render(
    <App
      controller={controller}
      services={services}
      info={{
        agentName: profile.displayName,
        agentDetail: [
          capabilities.agent.version,
          detection.version && !capabilities.agent.version ? detection.version : undefined,
        ]
          .filter(Boolean)
          .join(" "),
        cwd: options.cwd,
        displayCwd: tildify(options.cwd),
        nativeCommands: profile.native?.commands ?? [],
        ...(profile.native?.typeCommand === false ? { nativeUntyped: true } : {}),
        ...(profile.modeStyles ? { modeStyles: profile.modeStyles } : {}),
        ...(profile.logo ? { logo: profile.logo } : {}),
        acceptsImages: capabilities.prompt.image,
        canResume: capabilities.sessions.list && capabilities.sessions.load,
        canAddDirectory: session.canAddDirectory,
        ...(startupSessions ? { startupSessions } : {}),
      }}
    />,
    {
      exitOnCtrlC: false,
      // Like Claude Code, ask the terminal for the kitty keyboard protocol: terminals that support it then
      // report modified keys such as Option+Enter and Shift+Enter, which otherwise arrive as a plain Enter.
      kittyKeyboard: { mode: "auto", flags: ["disambiguateEscapeCodes"] },
    },
  );
  if (plan.prompt) controller.submit(plan.prompt);
  await instance.waitUntilExit();
  idle?.dispose();
  shell.interrupt();
  await session.close();
  const handoff = controller.handoff;
  if (handoff) return { kind: "handoff", ...handoff };
  const hint = resumeHint(profile, controller.getState().transcript);
  // A blank line between the last screen and the hint, as Claude Code leaves.
  if (hint && interactive)
    process.stdout.write(
      `\n\n${hint
        .split("\n")
        .map((line) => painter.dim(line))
        .join("\n")}\n`,
    );
  return { kind: "exit", code: 0 };
}

/** After quitting, how to come back to a session that had messages, as Claude Code says it. */
/**
 * Renames the session in the agent's own records by typing the profile's lines into its interface,
 * opened on the session out of sight, and checks the agent's session list for the new name.
 */
async function renameInAgent(
  profile: AgentProfile,
  executable: string,
  cwd: string,
  session: DriverSession,
  name: string,
  signal: AbortSignal,
): Promise<boolean> {
  const sessionId = session.sessionId;
  const native = profile.native;
  if (!sessionId || !native?.rename) return false;
  await runNativeUnseen({
    command: executable,
    args: native.resumeArgs(sessionId),
    cwd,
    lines: native.rename(name),
    signal,
  });
  if (signal.aborted) return false;
  const listed = await session.listSessions();
  return listed.find((entry) => entry.sessionId === sessionId)?.title === name;
}

/** Renames the session with the protocol's own request and checks the session list for the new name. */
async function renameInSession(session: DriverSession, name: string): Promise<boolean> {
  const sessionId = session.sessionId;
  if (!sessionId || !session.renameSession) return false;
  await session.renameSession(name);
  const listed = await session.listSessions();
  return listed.find((entry) => entry.sessionId === sessionId)?.title === name;
}

export function resumeHint(profile: AgentProfile, transcript: Transcript): string | undefined {
  const used = transcript.items.some((item) => item.kind === "user" || item.kind === "assistant");
  if (!used || !transcript.sessionId) return undefined;
  return `${tokens.text.resumeHint}\nccish ${profile.id} --resume ${transcript.sessionId}`;
}
