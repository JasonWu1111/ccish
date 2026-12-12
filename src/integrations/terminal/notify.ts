import type { AgentEvent } from "../../core/events.ts";
import type { Transcript } from "../../core/transcript.ts";
import tokens from "../../ui/style-tokens.json" with { type: "json" };

export type NotificationChannel = "osc9" | "osc777" | "none";

/** Terminals that show an escape-sequence notification on the desktop, by `TERM_PROGRAM`. */
export function notificationChannel(env: NodeJS.ProcessEnv): NotificationChannel {
  if (env.TERM_PROGRAM === "iTerm.app") return "osc9";
  if (env.TERM_PROGRAM === "ghostty") return "osc777";
  return "none";
}

export function notificationSequence(
  channel: Exclude<NotificationChannel, "none">,
  title: string,
  message: string,
  env: NodeJS.ProcessEnv,
): string {
  // Separators and control characters would end the sequence early.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
  const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f;]/gu, " ");
  const osc =
    channel === "osc9" ? `\x1b]9;${clean(message)}\x07` : `\x1b]777;notify;${clean(title)};${clean(message)}\x07`;
  return env.TMUX ? `\x1bPtmux;${osc.split("\x1b").join("\x1b\x1b")}\x1b\\` : osc;
}

export interface IdleNotifier {
  observe(event: AgentEvent, before: Transcript, after: Transcript): void;
  /** The user typed or pasted: the pending notification is not needed. */
  activity(): void;
  dispose(): void;
}

interface Timers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const REAL_TIMERS: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/**
 * Tells the desktop that the agent is waiting: a while after a turn has ended, or shortly after it
 * asked for permission, unless the user has typed since. Undefined in terminals that show no such
 * notifications.
 */
export function createIdleNotifier(options: {
  agentName: string;
  env: NodeJS.ProcessEnv;
  write: (text: string) => void;
  timers?: Timers;
}): IdleNotifier | undefined {
  const channel = notificationChannel(options.env);
  if (channel === "none") return undefined;
  const timers = options.timers ?? REAL_TIMERS;
  const text = (template: string) => template.replace("{agent}", options.agentName);
  let pending: unknown;
  const cancel = () => {
    if (pending !== undefined) timers.clear(pending);
    pending = undefined;
  };
  const later = (message: string, ms: number) => {
    cancel();
    pending = timers.set(() => {
      pending = undefined;
      options.write(notificationSequence(channel, "ccish", message, options.env));
    }, ms);
  };
  return {
    observe(event, before, after) {
      if (event.type === "turn_started" || event.type === "permission_resolved" || event.type === "question_resolved")
        cancel();
      if (event.type === "permission_request")
        later(text(tokens.text.notifyPermission), tokens.timing.permissionNotifyMs);
      else if (event.type === "question_request") later(text(tokens.text.notifyIdle), tokens.timing.permissionNotifyMs);
      else if (before.turn.active && !after.turn.active && !after.exited)
        later(text(tokens.text.notifyIdle), tokens.timing.idleNotifyMs);
    },
    activity: cancel,
    dispose: cancel,
  };
}
