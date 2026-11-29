import type { LogoRow } from "../types.ts";

/** agy's mark as its own start screen draws it (agy 1.5.19): half blocks, two pixels a cell. */
export const AGY_LOGO: readonly LogoRow[] = [
  [
    { text: "    " },
    { text: "▄", fg: "#dbb131" },
    { text: "▀", fg: "#f2922e", bg: "#f6912e" },
    { text: "▀", fg: "#f07236", bg: "#f37337" },
    { text: "▄", fg: "#f0583b" },
  ],
  [
    { text: "   " },
    { text: "▀", fg: "#9ec345", bg: "#86c64e" },
    { text: "▀", fg: "#b5b43e", bg: "#75b45e" },
    { text: "▀", fg: "#e2993d", bg: "#cc954d" },
    { text: "▀", fg: "#f67a34", bg: "#ef7947" },
    { text: "▀", fg: "#f86a35", bg: "#e16652" },
    { text: "▀", fg: "#ef5442", bg: "#e14f59" },
  ],
  [
    { text: "  " },
    { text: "▀", fg: "#7cc251", bg: "#80c654" },
    { text: "▀", fg: "#71c25c", bg: "#54b881" },
    { text: "▀", fg: "#5ca98f", bg: "#4097de" },
    { text: "▀", fg: "#5c91b3" },
    { text: "▀", fg: "#8373b0" },
    { text: "▀", fg: "#746fc3", bg: "#4a7ee4" },
    { text: "▀", fg: "#995da8", bg: "#706ece" },
    { text: "▀", fg: "#9c5b97", bg: "#8f64b4" },
  ],
  [
    { text: " " },
    { text: "▄", fg: "#6dc694" },
    { text: "▀", fg: "#61c37d", bg: "#62bad5" },
    { text: "▀", fg: "#43aeab", bg: "#47a8dc" },
    { text: "    " },
    { text: "▀", fg: "#4a80ea", bg: "#3d89fb" },
    { text: "▀", fg: "#6c73d8", bg: "#4a81f0" },
    { text: "▄", fg: "#6579e1" },
  ],
  [
    { text: "▄", fg: "#67b9f4" },
    { text: "▀", fg: "#6bc7a3", bg: "#64b6f6" },
    { text: "▀", fg: "#64b6f6" },
    { text: "      " },
    { text: "▀", fg: "#3886fb" },
    { text: "▀", fg: "#4881f4", bg: "#3883f9" },
    { text: "▄", fg: "#3d85fc" },
  ],
];
