import tokens from "./style-tokens.json" with { type: "json" };

type ColorTokens = typeof tokens.color;
export type ColorRole = { [K in keyof ColorTokens]: ColorTokens[K] extends string ? K : never }[keyof ColorTokens];

export const glyphs = tokens.glyph;
export const layout = tokens.layout;
export const timing = tokens.timing;

export interface Painter {
  color(text: string, role: ColorRole): string;
  bold(text: string): string;
  dim(text: string): string;
}

function foreground(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `38;2;${(value >> 16) & 0xff};${(value >> 8) & 0xff};${value & 0xff}`;
}

function sgr(codes: string, text: string): string {
  return `\x1b[${codes}m${text}\x1b[0m`;
}

export function createPainter(enabled: boolean): Painter {
  if (!enabled) return { color: (text) => text, bold: (text) => text, dim: (text) => text };
  return {
    color: (text, role) => sgr(foreground(tokens.color[role]), text),
    bold: (text) => sgr("1", text),
    dim: (text) => sgr("2", text),
  };
}

export function colorEnabled(stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0") return true;
  return stream.isTTY === true;
}
