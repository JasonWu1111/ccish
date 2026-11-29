import type { Transcript } from "../../core/transcript.ts";
import tokens from "../../ui/style-tokens.json" with { type: "json" };

/**
 * The terminal's window or tab title, as Claude Code sets it (OSC 0): a mark and the session's
 * topic. The mark turns between two frames while a turn runs, permission requests included, and
 * rests on the idle mark otherwise. The topic is the agent's name until the session has a title,
 * and stays through a new or another session until that one has its own.
 */
export interface TerminalTitle {
  /** Follows the transcript: its title, and whether a turn runs. */
  update(transcript: Transcript): void;
  /** The saved-session list shown before any session starts. */
  picker(): void;
  /** Writes the title again, after a program that may have set its own. */
  refresh(): void;
  /** Clears the title, as on exit. */
  clear(): void;
}

interface Timers {
  repeat(run: () => void, ms: number): unknown;
  stop(handle: unknown): void;
}

const REAL_TIMERS: Timers = {
  repeat: (run, ms) => setInterval(run, ms),
  stop: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export function titleSequence(text: string): string {
  // A control character would end the sequence early or be taken as one of its own.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f]+/gu, " ").trim();
  return `\x1b]0;${clean}\x07`;
}

export function createTerminalTitle(options: {
  agentName: string;
  agentId: string;
  write: (text: string) => void;
  timers?: Timers;
}): TerminalTitle {
  const timers = options.timers ?? REAL_TIMERS;
  const { glyph, timing, text } = tokens;
  let topic = options.agentName;
  let busy = false;
  let frame = 0;
  let spinner: unknown;
  let last: string | undefined;
  const show = (value: string) => {
    if (value === last) return;
    last = value;
    options.write(titleSequence(value));
  };
  const draw = () => {
    const mark = busy ? (frame % 2 === 0 ? glyph.titleBusy : glyph.titleBusyAlt) : glyph.titleIdle;
    show(`${mark} ${topic}`);
  };
  const setBusy = (next: boolean) => {
    if (next === busy) return;
    busy = next;
    if (spinner !== undefined) timers.stop(spinner);
    spinner = undefined;
    frame = 0;
    if (busy) {
      spinner = timers.repeat(() => {
        frame++;
        draw();
      }, timing.titleSpinMs);
    }
  };
  draw();
  return {
    update(transcript) {
      // A name the user gave comes before the agent's title, and stays through a new session.
      const next = transcript.name || transcript.title;
      if (next) topic = next;
      setBusy(transcript.turn.active);
      draw();
    },
    picker() {
      show(text.titlePicker.replace("{agent}", options.agentId));
    },
    refresh() {
      last = undefined;
      draw();
    },
    clear() {
      setBusy(false);
      last = "";
      options.write(titleSequence(""));
    },
  };
}
