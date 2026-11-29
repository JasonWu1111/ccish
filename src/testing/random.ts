/** Seeded pseudo-random generators for fuzz tests and the simulated agent; the same seed gives the same run. */

export interface Rng {
  /** Float in [0, 1). */
  next(): number;
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(probability: number): boolean;
  /** Picks a key with probability proportional to its weight. */
  weighted<K extends string>(weights: Readonly<Record<K, number>>): K;
}

export function createRng(seed: number): Rng {
  let state = seed >>> 0 || 1;
  const next = () => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    next,
    int,
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T,
    chance: (probability: number) => next() < probability,
    weighted<K extends string>(weights: Readonly<Record<K, number>>): K {
      const entries = Object.entries(weights) as [K, number][];
      const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
      let roll = next() * total;
      for (const [key, weight] of entries) {
        roll -= weight;
        if (roll < 0) return key;
      }
      return (entries.at(-1) as [K, number])[0];
    },
  };
}

const ASCII_WORDS = [
  "fix",
  "the",
  "parser",
  "bug",
  "tokenizer",
  "nextToken",
  "returns",
  "undefined",
  "when",
  "input",
  "starts",
  "with",
  "BOM",
  "JSON.parse",
  "Unexpected",
  "token",
  "refactor",
  "src/parser/tokenizer.ts",
  "npm",
  "test",
  "--watch",
  "a",
  "of",
  "x",
  "README.md",
  "https://example.com/docs/getting-started",
  "0.1.2",
];

const CJK_WORDS = [
  "修复",
  "解析器",
  "空指针问题",
  "帮我看一下",
  "为什么测试失败",
  "顺便补一个回归测试",
  "把这个函数拆成两部分",
  "性能",
  "：",
  "，",
  "。",
  "（可选）",
];

/** Wide symbols that terminals and string-width agree on. */
const SYMBOLS = ["✔", "✗", "→", "…", "·", "—", "≥", "×"];

export interface TextOptions {
  /** Include emoji, whose width some terminals disagree on. */
  emoji?: boolean;
}

export function randomWord(rng: Rng, options: TextOptions = {}): string {
  const kind = rng.weighted({ ascii: 6, cjk: 4, symbol: 1, emoji: options.emoji ? 1 : 0, long: 1 });
  if (kind === "cjk") return rng.pick(CJK_WORDS);
  if (kind === "symbol") return rng.pick(SYMBOLS);
  if (kind === "emoji") return rng.pick(["✅", "🚀", "🔥", "📦"]);
  if (kind === "long") return "x".repeat(rng.int(20, 140));
  return rng.pick(ASCII_WORDS);
}

/** Words joined the way people type: mostly spaces, sometimes none between Chinese words. */
export function randomText(rng: Rng, words: number, options: TextOptions = {}): string {
  let out = "";
  for (let i = 0; i < words; i++) {
    const word = randomWord(rng, options);
    const glue = i === 0 ? "" : /[一-鿿，。：]/u.test(word) && rng.chance(0.6) ? "" : " ";
    out += glue + word;
  }
  return out;
}

function inlineMarkdown(rng: Rng, words: number, options: TextOptions): string {
  return Array.from({ length: words }, () => {
    const word = randomWord(rng, options);
    const style = rng.weighted({ plain: 12, bold: 2, code: 2, italic: 1, link: 1, strike: 1 });
    if (style === "bold") return `**${word}**`;
    if (style === "code") return `\`${word}\``;
    if (style === "italic") return `*${word}*`;
    if (style === "link") return `[${word}](https://example.com/${rng.int(1, 999)})`;
    if (style === "strike") return `~~${word}~~`;
    return word;
  }).join(" ");
}

function randomTable(rng: Rng, options: TextOptions): string {
  const columns = rng.int(1, 7);
  const rows = rng.int(0, 6);
  const cell = () => (rng.chance(0.1) ? "" : inlineMarkdown(rng, rng.int(1, rng.chance(0.2) ? 30 : 4), options));
  const escapePipes = (text: string) => text.replace(/\|/gu, "\\|");
  const header = Array.from({ length: columns }, () => escapePipes(cell() || "h"));
  const align = Array.from({ length: columns }, () => rng.pick(["---", ":--", ":-:", "--:"]));
  const body = Array.from({ length: rows }, () => Array.from({ length: columns }, () => escapePipes(cell())));
  return [header, align, ...body].map((row) => `| ${row.join(" | ")} |`).join("\n");
}

function randomCode(rng: Rng): string {
  const language = rng.pick(["ts", "js", "python", "go", "", "bash", "json", "unknownlang"]);
  const lines = Array.from({ length: rng.int(1, 12) }, () => {
    const indent = rng.chance(0.3) ? "\t".repeat(rng.int(1, 3)) : " ".repeat(rng.int(0, 8));
    const body = rng.pick([
      "const value = compute(input, { retries: 3 });",
      'if err != nil { return fmt.Errorf("parse: %w", err) }',
      "def handler(event, context): return {'ok': True}",
      '{"name": "demo", "version": "1.0.0"}',
      "echo $PATH | tr ':' '\\n'",
      "x".repeat(rng.int(50, 220)),
      "// 中文注释：处理边界情况",
      "",
    ]);
    return `${indent}${body}`;
  });
  return `\`\`\`${language}\n${lines.join("\n")}\n\`\`\``;
}

function randomList(rng: Rng, depth: number, options: TextOptions): string {
  const ordered = rng.chance(0.5);
  const indent = "   ".repeat(depth);
  return Array.from({ length: rng.int(1, 5) }, (_, i) => {
    const marker = ordered ? `${i + 1}.` : "-";
    const task = !ordered && rng.chance(0.2) ? `[${rng.chance(0.5) ? "x" : " "}] ` : "";
    const line = `${indent}${marker} ${task}${inlineMarkdown(rng, rng.int(1, 12), options)}`;
    return depth < 3 && rng.chance(0.25) ? `${line}\n${randomList(rng, depth + 1, options)}` : line;
  }).join("\n");
}

/** A Markdown reply of random blocks: paragraphs, headings, lists, tables, code, quotes and rules. */
export function randomMarkdown(rng: Rng, blocks: number, options: TextOptions = {}): string {
  const out: string[] = [];
  for (let i = 0; i < blocks; i++) {
    const kind = rng.weighted({ paragraph: 5, heading: 2, list: 3, table: 3, code: 2, quote: 1, rule: 1, soft: 1 });
    if (kind === "paragraph") out.push(inlineMarkdown(rng, rng.int(3, 60), options));
    else if (kind === "heading")
      out.push(`${"#".repeat(rng.int(1, 4))} ${inlineMarkdown(rng, rng.int(1, 6), options)}`);
    else if (kind === "list") out.push(randomList(rng, 0, options));
    else if (kind === "table") out.push(randomTable(rng, options));
    else if (kind === "code") out.push(randomCode(rng));
    else if (kind === "quote") out.push(`> ${inlineMarkdown(rng, rng.int(2, 20), options)}`);
    else if (kind === "rule") out.push("---");
    else out.push(Array.from({ length: rng.int(2, 6) }, () => inlineMarkdown(rng, rng.int(1, 8), options)).join("\n"));
  }
  return out.join(rng.chance(0.85) ? "\n\n" : "\n");
}

/** Program output with the things real tools print: colours, progress bars, tabs, long and wide lines. */
export function randomOutput(rng: Rng, lines: number): string {
  return Array.from({ length: lines }, () =>
    rng.pick([
      `\x1b[32m✔\x1b[0m passed ${rng.int(1, 99)} tests`,
      `\x1b[31merror\x1b[0m TS2345: Argument of type 'string' is not assignable`,
      `progress 10%\rprogress 55%\rprogress 100%`,
      `name\tsize\tmodified\t${rng.int(1, 9999)}`,
      `${"=".repeat(rng.int(60, 200))}`,
      `编译完成，耗时 ${rng.int(1, 999)} 毫秒`,
      `\x1b]8;;https://example.com\x07link\x1b]8;;\x07 and \x1b[1mbold\x1b[22m`,
      `   at Object.<anonymous> (/app/src/index.js:${rng.int(1, 300)}:${rng.int(1, 80)})`,
      "",
    ]),
  ).join("\n");
}
