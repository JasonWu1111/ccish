import stringWidth from "string-width";
import wrapAnsi from "wrap-ansi";

export interface Style {
  /** `#rrggbb` truecolor or `ansi:<0-15>` palette index. */
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  inverse?: boolean;
}

const RESET = "\x1b[0m";

function colorCode(color: string, layer: "fg" | "bg"): string {
  if (color.startsWith("ansi:")) {
    const index = Number(color.slice(5));
    const base = layer === "fg" ? (index < 8 ? 30 : 82) : index < 8 ? 40 : 92;
    return String(base + index);
  }
  const value = Number.parseInt(color.slice(1), 16);
  return `${layer === "fg" ? 38 : 48};2;${(value >> 16) & 0xff};${(value >> 8) & 0xff};${value & 0xff}`;
}

export function sgr(style: Style): string {
  const codes: string[] = [];
  if (style.bold) codes.push("1");
  if (style.dim) codes.push("2");
  if (style.italic) codes.push("3");
  if (style.underline) codes.push("4");
  if (style.inverse) codes.push("7");
  if (style.strike) codes.push("9");
  if (style.fg) codes.push(colorCode(style.fg, "fg"));
  if (style.bg) codes.push(colorCode(style.bg, "bg"));
  return codes.length > 0 ? `\x1b[${codes.join(";")}m` : "";
}

/** Styles `text`; an empty style returns the text unchanged. */
export function paint(text: string, style: Style): string {
  const open = sgr(style);
  return open && text ? `${open}${text}${RESET}` : text;
}

export function visibleWidth(text: string): number {
  return stringWidth(text);
}

/** Pads with spaces to `width` display columns. */
/** Plain text cut to `width` columns, ending in an ellipsis when it was longer. */
export function truncateTo(text: string, width: number, ellipsis = "…"): string {
  if (visibleWidth(text) <= width) return text;
  let out = "";
  for (const char of text) {
    if (visibleWidth(out + char) > width - visibleWidth(ellipsis)) break;
    out += char;
  }
  return `${out}${ellipsis}`;
}

export function padTo(text: string, width: number): string {
  const gap = width - visibleWidth(text);
  return gap > 0 ? text + " ".repeat(gap) : text;
}

/** Applies a background to a whole line, restoring it after every reset inside the line. */
export function withBackground(line: string, bg: string, width: number): string {
  const open = sgr({ bg });
  return `${open}${padTo(line, width).split(RESET).join(`${RESET}${open}`)}${RESET}`;
}

/** Removes SGR sequences; used by tests and width checks. */
export function stripAnsi(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: matching escape sequences is the point
      .replace(/\x1b\[[0-9;]*m/gu, "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: matching escape sequences is the point
      .replace(/\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/gu, "")
  );
}

/** Replaces tabs with spaces up to the next multiple of `size` columns on each line. */
export function expandTabs(text: string, size = 4): string {
  if (!text.includes("\t")) return text;
  return text
    .split("\n")
    .map((line) => {
      let out = "";
      for (const char of line) {
        if (char === "\t") out += " ".repeat(size - (stringWidth(out) % size));
        else out += char;
      }
      return out;
    })
    .join("\n");
}

/**
 * Text from a program's output made safe to lay out: escape sequences removed, carriage-return
 * overwrites resolved to what the terminal would end up showing, tabs expanded, other control
 * characters dropped.
 */
export function cleanOutput(text: string): string {
  const withoutEscapes = text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching escape sequences is the point
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/gu, "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching escape sequences is the point
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/gu, "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching escape sequences is the point
    .replace(/\x1b[@-_]/gu, "");
  const lines = withoutEscapes.replace(/\r\n/gu, "\n").split("\n");
  const resolved = lines.map((line) => {
    const parts = line.split("\r");
    return parts.at(-1) === "" && parts.length > 1 ? (parts.at(-2) ?? "") : (parts.at(-1) ?? "");
  });
  // biome-ignore lint/suspicious/noControlCharactersInRegex: dropping control characters is the point
  return expandTabs(resolved.join("\n"), 8).replace(/[\x00-\x08\x0b-\x1f\x7f]/gu, "");
}

/** Hard-wraps a styled line to `width` columns; continuation rows start with `continuation`. */
export function wrapStyled(line: string, width: number, continuation = ""): string[] {
  if (visibleWidth(line) <= width) return [line];
  const room = Math.max(1, width - visibleWidth(continuation));
  return wrapAnsi(line, room, { hard: true, trim: false, wordWrap: false })
    .split("\n")
    .map((part, index) => (index === 0 ? part : `${continuation}${part}`));
}
