import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { MIN_NODE_MAJOR, nodeCandidates, nodeMajor, tooOldMessage } from "./node-version.ts";

/**
 * Starts a ccish command. A Node.js older than ccish needs cannot even load it (its dependencies
 * use newer syntax), so this checks the version first and, when it is too old, runs the command
 * with a newer Node.js installed on the machine. This module, like the launchers that import it,
 * uses only Node's own modules and no recent syntax.
 */

/** Set for the rerun, so a candidate that turns out too old does not start another search. */
const RERUN = "CCISH_NODE_RERUN";

function newerNode(): string | undefined {
  for (const candidate of nodeCandidates(process.env, homedir())) {
    if (candidate === process.execPath || !existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8", timeout: 5000 });
    if (probe.status === 0 && nodeMajor(probe.stdout) >= MIN_NODE_MAJOR) return candidate;
  }
  return undefined;
}

/** Loads the command module `cli` with this Node.js when it is new enough, or reruns it with a newer one. */
export async function launch(cli: URL): Promise<void> {
  if (nodeMajor(process.version) >= MIN_NODE_MAJOR) {
    await import(cli.href);
    return;
  }
  const node = process.env[RERUN] ? undefined : newerNode();
  if (!node) {
    process.stderr.write(`${tooOldMessage(process.version, process.execPath)}\n`);
    process.exit(1);
  }
  // The rerun owns the terminal; keys such as Ctrl+C are for it, not for this waiting process.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const) process.on(signal, () => {});
  const result = spawnSync(node, [fileURLToPath(cli), ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, [RERUN]: "1" },
  });
  if (result.signal) {
    // End the same way the rerun did.
    process.removeAllListeners(result.signal);
    process.kill(process.pid, result.signal);
  }
  process.exit(result.status ?? 1);
}
