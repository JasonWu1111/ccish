import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import type { CastEvent } from "./driver.ts";
import {
  bufferLines,
  createTerminal,
  cursorOf,
  formatCursor,
  formatRuns,
  type GridLine,
  type HeadlessTerminal,
  lineRuns,
  styleKey,
  writeAsync,
} from "./grid.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    raw: { type: "string", default: "captures/raw" },
    out: { type: "string", default: "captures/frames" },
  },
});

interface CastHeader {
  width: number;
  height: number;
  ccish?: { scenario?: string };
}

function readCast(file: string): { header: CastHeader; events: CastEvent[] } {
  const [first, ...rest] = readFileSync(file, "utf8").split("\n").filter(Boolean);
  return { header: JSON.parse(first ?? "{}"), events: rest.map((line) => JSON.parse(line) as CastEvent) };
}

function castFiles(): string[] {
  if (positionals.length > 0) return positionals;
  const files: string[] = [];
  for (const size of readdirSync(values.raw)) {
    for (const name of readdirSync(join(values.raw, size))) {
      if (name.endsWith(".cast")) files.push(join(values.raw, size, name));
    }
  }
  return files.sort();
}

function renderFrame(lines: GridLine[]): string {
  return lines.map((line) => `${String(line.index).padStart(4)}│${formatRuns(line.runs)}`).join("\n");
}

/** Styled viewport rows, so the timeline also shows animated colors. */
function viewport(term: HeadlessTerminal): string[] {
  const buffer = term.buffer.active;
  const out: string[] = [];
  for (let i = buffer.viewportY; i < buffer.viewportY + term.rows; i++) {
    out.push(formatRuns(lineRuns(term, i)));
  }
  return out;
}

interface StyleStat {
  count: number;
  samples: Set<string>;
}

const globalGlyphs = new Map<string, Map<string, number>>();
const summaryRows: string[] = [];

for (const file of castFiles()) {
  const { header, events } = readCast(file);
  const scenario = header.ccish?.scenario ?? basename(file, ".cast");
  const size = `${header.width}x${header.height}`;
  const outDir = join(values.out, size, scenario);
  mkdirSync(outDir, { recursive: true });

  const term = createTerminal(header.width, header.height);
  const timeline: string[] = [];
  let previous = viewport(term);
  let frameNo = 0;

  const snapshot = async (label: string) => {
    const lines = bufferLines(term);
    const safe = label.replace(/[^\w.-]+/gu, "_").slice(0, 60);
    const name = `${String(frameNo++).padStart(2, "0")}-${safe}`;
    const cursor = cursorOf(term);
    writeFileSync(join(outDir, `${name}.txt`), `${renderFrame(lines)}\n${formatCursor(cursor)}\n`);
    writeFileSync(join(outDir, `${name}.json`), JSON.stringify({ cursor, lines }, null, 1));
  };

  for (const [time, code, data] of events) {
    if (code === "o") {
      await writeAsync(term, data);
      const current = viewport(term);
      for (let row = 0; row < current.length; row++) {
        if (current[row] !== previous[row] && (current[row]?.length ?? 0) > 0) {
          timeline.push(`${time.toFixed(3)} r${String(row).padStart(2)} ${current[row]}`);
        }
      }
      previous = current;
    } else if (code === "r") {
      const [cols, rows] = data.split("x").map(Number);
      term.resize(cols ?? header.width, rows ?? header.height);
      timeline.push(`${time.toFixed(3)} ---- resize: ${data}`);
    } else if (code === "m") {
      timeline.push(`${time.toFixed(3)} ---- mark: ${data}`);
      await snapshot(data);
    } else {
      timeline.push(`${time.toFixed(3)} ---- input: ${JSON.stringify(data)}`);
    }
  }
  await snapshot("end");
  writeFileSync(join(outDir, "timeline.txt"), `${timeline.join("\n")}\n`);

  const styles = new Map<string, StyleStat>();
  for (const line of bufferLines(term)) {
    for (const run of line.runs) {
      const key = styleKey(run.style) || "(default)";
      const stat = styles.get(key) ?? { count: 0, samples: new Set<string>() };
      stat.count += [...run.text].length;
      if (stat.samples.size < 4 && run.text.trim()) stat.samples.add(run.text.trim().slice(0, 40));
      styles.set(key, stat);
      for (const char of run.text) {
        if (char.charCodeAt(0) < 0x80) continue;
        const byStyle = globalGlyphs.get(char) ?? new Map<string, number>();
        byStyle.set(key, (byStyle.get(key) ?? 0) + 1);
        globalGlyphs.set(char, byStyle);
      }
    }
  }
  const palette = [...styles.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([key, stat]) => `${String(stat.count).padStart(6)}  ${key.padEnd(40)}  ${[...stat.samples].join(" | ")}`);
  writeFileSync(join(outDir, "palette.txt"), `${palette.join("\n")}\n`);
  summaryRows.push(`- ${size}/${scenario}: ${frameNo} frames, ${events.length} events`);
  console.log(`analyzed ${file} → ${outDir}`);
}

const glyphRows = [...globalGlyphs.entries()]
  .filter(([char]) => !/[\p{Script=Han}\p{P}]/u.test(char) || /[⎿⏺]/u.test(char))
  .sort((a, b) => [...b[1].values()].reduce((x, y) => x + y, 0) - [...a[1].values()].reduce((x, y) => x + y, 0))
  .map(([char, byStyle]) => {
    const code = `U+${char.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}`;
    const usage = [...byStyle.entries()].map(([key, n]) => `${n}×[${key}]`).join(", ");
    return `| ${char} | ${code} | ${usage} |`;
  });
writeFileSync(
  join(values.out, "summary.md"),
  [
    "# capture summary",
    "",
    ...summaryRows,
    "",
    "## non-ASCII glyphs (CJK text excluded)",
    "",
    "| glyph | code | styles |",
    "|---|---|---|",
    ...glyphRows,
    "",
  ].join("\n"),
);
