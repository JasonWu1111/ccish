import { readdirSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * Finding a Node.js new enough to run ccish. This module is part of the launcher, which the
 * oldest Node.js may run, so it imports only Node's own modules and uses no recent syntax.
 */

export const MIN_NODE_MAJOR = 22;

export function nodeMajor(version: string): number {
  const match = /^v?(\d+)\./u.exec(version.trim());
  return match ? Number(match[1]) : 0;
}

function versionDirs(dir: string, suffix: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => /^v?\d+\./u.test(name))
      .sort((a, b) => compareVersions(b, a))
      .map((name) => join(dir, name, suffix));
  } catch {
    return [];
  }
}

function compareVersions(a: string, b: string): number {
  const parts = (version: string) => version.replace(/^v/u, "").split(".").map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Places a newer Node.js may be installed, in the order they are tried: PATH first, then the usual managers. */
export function nodeCandidates(env: NodeJS.ProcessEnv, home: string): string[] {
  const fromPath = (env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => join(dir, "node"));
  const managed = [
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    ...versionDirs(join(env.NVM_DIR ?? join(home, ".nvm"), "versions", "node"), join("bin", "node")),
    join(env.VOLTA_HOME ?? join(home, ".volta"), "bin", "node"),
    ...versionDirs(join(home, ".local", "share", "fnm", "node-versions"), join("installation", "bin", "node")),
    ...versionDirs(join(home, ".asdf", "installs", "nodejs"), join("bin", "node")),
  ];
  return [...new Set([...fromPath, ...managed])];
}

export function tooOldMessage(version: string, execPath: string): string {
  return [
    `ccish needs Node.js ${MIN_NODE_MAJOR} or newer; ${execPath} is Node.js ${version}, and no newer one was found.`,
    `Install one (for example \`nvm install ${MIN_NODE_MAJOR}\`, or \`brew install node\`) or put it first on PATH.`,
  ].join("\n");
}
