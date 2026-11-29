import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CaptureSession, captureEnv } from "./driver.ts";
import { SCENARIOS } from "./scenarios.ts";
import { resetWorkspace } from "./workspace.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cols: { type: "string", default: "100" },
    rows: { type: "string", default: "40" },
    out: { type: "string", default: "captures/raw" },
  },
});

const cols = Number(values.cols);
const rows = Number(values.rows);
const selected = positionals.length === 0 ? SCENARIOS : SCENARIOS.filter((s) => positionals.includes(s.name));
const unknown = positionals.filter((name) => !SCENARIOS.some((s) => s.name === name));
if (unknown.length > 0) {
  console.error(`unknown scenarios: ${unknown.join(", ")}; known: ${SCENARIOS.map((s) => s.name).join(", ")}`);
  process.exit(2);
}

const claudeVersion = execFileSync("claude", ["--version"], { encoding: "utf8" }).trim();
const outDir = join(values.out, `${cols}x${rows}`);
mkdirSync(outDir, { recursive: true });

for (const scenario of selected) {
  const cwd = resetWorkspace(scenario.files);
  const args = [
    "--safe-mode",
    "--strict-mcp-config",
    "--no-chrome",
    ...(scenario.model ? ["--model", scenario.model] : []),
    ...(scenario.permissionMode ? ["--permission-mode", scenario.permissionMode] : []),
    ...(scenario.args ?? []),
  ];
  const session = new CaptureSession({
    command: "claude",
    args,
    cwd,
    cols,
    rows,
    env: { ...captureEnv(), ...scenario.env },
  });
  const started = Date.now();
  let error: string | undefined;
  try {
    await scenario.run(session);
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
    session.mark(`error: ${error}`);
  } finally {
    await session.close();
  }
  const file = join(outDir, `${scenario.name}.cast`);
  writeFileSync(
    file,
    session.toCast({ scenario: scenario.name, claudeVersion, args, cols, rows, ...(error ? { error } : {}) }),
  );
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `${error ? "FAIL" : "ok  "} ${scenario.name.padEnd(12)} ${seconds}s  ${file}${error ? `  (${error})` : ""}`,
  );
}
