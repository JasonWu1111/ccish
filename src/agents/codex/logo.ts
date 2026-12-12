import type { LogoRow } from "../types.ts";

/** The blue Codex's own interface draws its `>_` mark in (codex 0.169.0). */
const BLUE = "#63a8f8";

/** Codex's `>_` mark, in half blocks, two pixels a cell. */
export const CODEX_LOGO: readonly LogoRow[] = [
  [{ text: "██▄", fg: BLUE }],
  [{ text: " ▀██▄", fg: BLUE }],
  [{ text: "   ███", fg: BLUE }],
  [{ text: " ▄██▀", fg: BLUE }],
  [{ text: "██▀   ██████", fg: BLUE }],
];
