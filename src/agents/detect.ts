import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { compareVersions, parseVersion } from "../core/version.ts";
import type { AgentProfile } from "./types.ts";

export type DetectionStatus = "ready" | "outdated" | "unknown-version" | "missing";

export interface Detection {
  profile: AgentProfile;
  status: DetectionStatus;
  path?: string;
  version?: string;
}

export function findExecutable(names: readonly string[], env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dirs = (env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = join(dir, name);
      try {
        if (!statSync(candidate).isFile()) continue;
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {}
    }
  }
  return undefined;
}

function run(path: string, args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    execFile(path, [...args], { timeout: timeoutMs, encoding: "utf8" }, (_error, stdout, stderr) => {
      resolve(`${stdout ?? ""}\n${stderr ?? ""}`);
    });
  });
}

export async function detect(profile: AgentProfile, env: NodeJS.ProcessEnv = process.env): Promise<Detection> {
  const path = findExecutable(profile.executables, env);
  if (!path) return { profile, status: "missing" };
  const version = parseVersion(await run(path, profile.versionArgs, 15_000));
  if (!version) return { profile, status: "unknown-version", path };
  const status = compareVersions(version, profile.minVersion) < 0 ? "outdated" : "ready";
  return { profile, status, path, version };
}
