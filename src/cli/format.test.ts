import { describe, expect, it } from "vitest";
import { agy } from "../agents/agy/profile.ts";
import type { Detection } from "../agents/detect.ts";
import { emptyCapabilities } from "../core/capabilities.ts";
import { createPainter } from "../ui/theme.ts";
import { formatAgents, formatProbe, formatProbeFailure } from "./format.ts";

const plain = createPainter(false);
/** The result connector ends with a no-break space, as in the style spec. */
const CONNECTOR = "  ⎿ \u00a0";

describe("formatAgents", () => {
  it("puts the first agent on the result connector and aligns the rest at column 5", () => {
    const detections: Detection[] = [
      { profile: agy, status: "ready", path: "/opt/bin/agy", version: "1.5.18" },
      {
        profile: { ...agy, id: "example", displayName: "Example", executables: ["example-cli", "example"] },
        status: "missing",
      },
    ];
    expect(formatAgents(plain, detections).split("\n")).toEqual([
      "⏺ Agents",
      `${CONNECTOR}agy      Antigravity  1.5.18   ready      /opt/bin/agy`,
      "     example  Example      -        not found  looked for example-cli, example on PATH",
    ]);
  });
});

describe("formatProbe", () => {
  it("summarises the handshake and lists capabilities and sign-in methods", () => {
    const capabilities = {
      ...emptyCapabilities(1),
      agent: { name: "Demo ACP", version: "2.0.0" },
      sessions: { ...emptyCapabilities(1).sessions, load: true },
      authMethods: [{ id: "oauth", name: "Log in" }],
    };
    const text = formatProbe(
      plain,
      { profile: agy, status: "ready", path: "/opt/bin/agy", version: "1.5.18" },
      { handshake: {}, capabilities, elapsedMs: 1234, protocol: "ACP v1" },
      "/tmp/agy.log",
    );
    expect(text.split("\n").slice(0, 2)).toEqual([
      "⏺ agy · Demo ACP 2.0.0",
      `${CONNECTOR}/opt/bin/agy acp · ACP v1 · handshake 1.2s`,
    ]);
    expect(text).toContain("  sessions  load ✔  list -");
    expect(text).toContain("  sign-in   oauth               Log in");
  });
});

describe("formatProbeFailure", () => {
  it("adds the sign-in hint when the agent reports an authentication problem", () => {
    const text = formatProbeFailure(
      plain,
      agy,
      "agy exited before the handshake (exit code 1)",
      "Error: not logged in",
      "/tmp/a.log",
    );
    expect(text).toContain(`${CONNECTOR}agy exited before the handshake (exit code 1)`);
    expect(text).toContain(agy.loginHint);
  });

  it("omits the sign-in hint for unrelated failures", () => {
    const text = formatProbeFailure(plain, agy, "no handshake response within 20000ms", "", "/tmp/a.log");
    expect(text).not.toContain(agy.loginHint);
  });
});
