import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIN_NODE_MAJOR, nodeCandidates, nodeMajor, tooOldMessage } from "./node-version.ts";

describe("node version", () => {
  it("reads the major version from `node --version` output and process.version", () => {
    expect(nodeMajor("v18.20.8\n")).toBe(18);
    expect(nodeMajor("v25.6.1")).toBe(25);
    expect(nodeMajor("22.1.0")).toBe(22);
    expect(nodeMajor("garbage")).toBe(0);
  });

  it("looks on PATH first, then in Homebrew and the version managers, newest version first", () => {
    const home = mkdtempSync(join(tmpdir(), "ccish-home-"));
    for (const version of ["v18.20.8", "v22.11.0", "v20.1.0"]) {
      mkdirSync(join(home, ".nvm", "versions", "node", version, "bin"), { recursive: true });
    }
    const candidates = nodeCandidates({ PATH: ["/first/bin", "/second/bin"].join(":") }, home);
    expect(candidates.slice(0, 4)).toEqual([
      "/first/bin/node",
      "/second/bin/node",
      "/opt/homebrew/bin/node",
      "/usr/local/bin/node",
    ]);
    const nvm = candidates.filter((path) => path.includes(".nvm"));
    expect(nvm.map((path) => path.split("/").at(-3))).toEqual(["v22.11.0", "v20.1.0", "v18.20.8"]);
    expect(new Set(candidates).size).toBe(candidates.length);
  });

  it("says what is needed and how to get it", () => {
    const message = tooOldMessage("v18.20.8", "/usr/bin/node");
    expect(message).toContain(`Node.js ${MIN_NODE_MAJOR} or newer`);
    expect(message).toContain("/usr/bin/node is Node.js v18.20.8");
    expect(message).toContain(`nvm install ${MIN_NODE_MAJOR}`);
  });
});
