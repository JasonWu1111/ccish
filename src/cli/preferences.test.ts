import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { filePreferences, type Preferences, sessionModePreference } from "./preferences.ts";

describe("filePreferences", () => {
  it("keeps each agent's mode across runs", () => {
    const file = join(mkdtempSync(join(tmpdir(), "ccish-prefs-")), "preferences.json");
    filePreferences("agy", file).setMode("auto");
    filePreferences("example", file).setMode("plan");
    expect(filePreferences("agy", file).mode()).toBe("auto");
    expect(filePreferences("example", file).mode()).toBe("plan");
    expect(filePreferences("other", file).mode()).toBeUndefined();
  });

  it("starts from nothing when the file is missing or broken", () => {
    const dir = mkdtempSync(join(tmpdir(), "ccish-prefs-"));
    expect(filePreferences("agy", join(dir, "none.json")).mode()).toBeUndefined();
    writeFileSync(join(dir, "bad.json"), "{not json");
    expect(filePreferences("agy", join(dir, "bad.json")).mode()).toBeUndefined();
  });
});

describe("sessionModePreference", () => {
  function memory(initial?: string): Preferences & { value: string | undefined } {
    const kept = {
      value: initial,
      mode: () => kept.value,
      setMode: (mode: string | undefined) => {
        kept.value = mode;
      },
      sessionName: () => undefined,
      setSessionName: () => {},
    };
    return kept;
  }
  const bypasses = (mode: string) => mode === "bypass_permissions";

  it("does not remember a mode that skips permission requests, and forgets the one before", () => {
    const kept = memory("auto");
    const preference = sessionModePreference(kept, { bypasses, skipPermissions: false });
    preference.setMode("bypass_permissions");
    expect(kept.value).toBeUndefined();
    preference.setMode("plan");
    expect(preference.mode()).toBe("plan");
    expect(
      sessionModePreference(memory("bypass_permissions"), { bypasses, skipPermissions: false }).mode(),
    ).toBeUndefined();
  });

  it("applies nothing to a run started with --dangerously-skip-permissions", () => {
    expect(sessionModePreference(memory("auto"), { bypasses, skipPermissions: true }).mode()).toBeUndefined();
  });

  it("forgets the mode in the file", () => {
    const file = join(mkdtempSync(join(tmpdir(), "ccish-prefs-")), "preferences.json");
    filePreferences("other", file).setMode("auto");
    filePreferences("other", file).setMode(undefined);
    expect(filePreferences("other", file).mode()).toBeUndefined();
  });
});

describe("session names", () => {
  it("keeps names by agent and session", () => {
    const file = join(mkdtempSync(join(tmpdir(), "ccish-prefs-")), "preferences.json");
    filePreferences("agy", file).setMode("auto");
    filePreferences("agy", file).setSessionName("s1", "Terminal layout");
    expect(filePreferences("agy", file).sessionName("s1")).toBe("Terminal layout");
    expect(filePreferences("agy", file).mode()).toBe("auto");
    expect(filePreferences("other", file).sessionName("s1")).toBeUndefined();
  });
});
