import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** Top-level settings a clean Codex home keeps: the model, its effort, its provider and its catalog. */
const KEPT_KEYS = new Set(["model", "model_provider", "model_reasoning_effort", "model_catalog_json"]);

/**
 * A temporary Codex home for recordings and acceptance runs: its `config.toml` keeps only the
 * top-level model settings and the `[model_providers.*]` tables of `$CODEX_HOME/config.toml` (by
 * default `~/.codex`). Hooks, MCP servers, plugins and personal instructions would otherwise reach
 * the model and show up in what it says. The copy is made on this machine, readable only by the
 * user, and deleted when the process exits. Without a provider of its own the clean home has no
 * sign-in, so it suits setups whose provider needs no OpenAI account.
 */
export function cleanCodexHome(): string {
  const source = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml");
  const kept: string[] = [];
  let table: string | undefined;
  for (const line of readFileSync(source, "utf8").split("\n")) {
    const header = /^\s*\[([^\]]+)\]\s*$/u.exec(line)?.[1];
    if (header !== undefined) {
      table = header.trim();
      if (table.startsWith("model_providers.")) kept.push("", line);
      continue;
    }
    const key = /^\s*([A-Za-z0-9_]+)\s*=/u.exec(line)?.[1];
    const keep = table === undefined ? key !== undefined && KEPT_KEYS.has(key) : table.startsWith("model_providers.");
    if (keep) kept.push(line);
  }
  const dir = mkdtempSync(join(tmpdir(), "ccish-codex-home-"));
  chmodSync(dir, 0o700);
  const config = `${kept.join("\n").trim()}\n`;
  writeFileSync(join(dir, "config.toml"), config, { mode: 0o600 });
  initialConfigs.set(dir, config);
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const initialConfigs = new Map<string, string>();

/**
 * Puts a clean home's `config.toml` back as it was made, dropping what Codex saved since, such as a
 * folder trusted in its own interface; sessions stay.
 */
export function resetCodexHome(dir: string): void {
  const config = initialConfigs.get(dir);
  if (config !== undefined) writeFileSync(join(dir, "config.toml"), config, { mode: 0o600 });
}
