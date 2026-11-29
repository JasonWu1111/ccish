import { describe, expect, it } from "vitest";
import { compareVersions, parseVersion } from "./version.ts";

describe("parseVersion", () => {
  it("reads a bare version", () => {
    expect(parseVersion("1.5.18\n")).toBe("1.5.18");
  });

  it("reads the version out of a labelled multi-line output", () => {
    expect(parseVersion("example 0.216.0\ninstallation: local\n")).toBe("0.216.0");
  });

  it("returns undefined when there is no version", () => {
    expect(parseVersion("command not found")).toBeUndefined();
  });
});

describe("compareVersions", () => {
  it("compares numerically, not lexically", () => {
    expect(compareVersions("1.5.18", "1.5.9")).toBeGreaterThan(0);
    expect(compareVersions("0.99.0", "0.216.0")).toBeLessThan(0);
    expect(compareVersions("1.5.18", "1.5.18")).toBe(0);
  });
});
