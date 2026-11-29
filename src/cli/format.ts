import type { Detection } from "../agents/detect.ts";
import type { AgentProfile } from "../agents/types.ts";
import type { Capabilities } from "../core/capabilities.ts";
import type { ProbeResult } from "../drivers/acp/probe.ts";
import { type ColorRole, glyphs, type Painter } from "../ui/theme.ts";
import { tildify } from "./paths.ts";

const BODY = " ".repeat(2);
const RESULT_BODY = " ".repeat(5);

function bullet(p: Painter, role: ColorRole, title: string): string {
  return `${p.color(glyphs.messageBullet, role)} ${p.bold(title)}`;
}

function connector(p: Painter): string {
  return p.color(glyphs.resultConnector, "text.secondary");
}

/** A heading line followed by result lines under the `⎿` connector. */
function block(p: Painter, head: string, lines: string[]): string {
  const [first, ...rest] = lines;
  if (first === undefined) return head;
  return [head, `${connector(p)}${first}`, ...rest.map((line) => `${RESULT_BODY}${line}`)].join("\n");
}

const STATUS: Record<Detection["status"], { role: ColorRole; label: (profile: AgentProfile) => string }> = {
  ready: { role: "status.success", label: () => "ready" },
  outdated: { role: "status.warning", label: (profile) => `older than ${profile.minVersion}` },
  "unknown-version": { role: "status.warning", label: () => "version unknown" },
  missing: { role: "status.rejected", label: () => "not found" },
};

export function formatAgents(p: Painter, detections: readonly Detection[]): string {
  const idWidth = Math.max(...detections.map((d) => d.profile.id.length));
  const nameWidth = Math.max(...detections.map((d) => d.profile.displayName.length));
  const versionWidth = Math.max(7, ...detections.map((d) => d.version?.length ?? 0));
  const labelWidth = Math.max(...detections.map((d) => STATUS[d.status].label(d.profile).length));
  const rows = detections.map((d) => {
    const status = STATUS[d.status];
    const location = d.path
      ? tildify(d.path)
      : p.color(`looked for ${d.profile.executables.join(", ")} on PATH`, "text.secondary");
    return [
      p.bold(d.profile.id.padEnd(idWidth)),
      d.profile.displayName.padEnd(nameWidth),
      (d.version ?? "-").padEnd(versionWidth),
      p.color(status.label(d.profile).padEnd(labelWidth), status.role),
      location,
    ].join("  ");
  });
  return block(p, bullet(p, "text.primary", "Agents"), rows);
}

function yesNo(p: Painter, label: string, value: boolean): string {
  return `${label} ${value ? p.color(glyphs.taskDone, "status.success") : p.color("-", "text.secondary")}`;
}

function capabilityRows(p: Painter, c: Capabilities): string[] {
  const row = (label: string, items: [string, boolean][]) =>
    `${BODY}${p.color(label.padEnd(10), "text.secondary")}${items.map(([name, value]) => yesNo(p, name, value)).join("  ")}`;
  return [
    row("sessions", [
      ["load", c.sessions.load],
      ["list", c.sessions.list],
      ["resume", c.sessions.resume],
      ["fork", c.sessions.fork],
      ["close", c.sessions.close],
      ["delete", c.sessions.delete],
      ["add-dir", c.sessions.additionalDirectories],
    ]),
    row("prompt", [
      ["image", c.prompt.image],
      ["audio", c.prompt.audio],
      ["context", c.prompt.embeddedContext],
    ]),
    row("features", [
      ["system-prompt", c.systemPrompt],
      ["steering", c.steering],
      ["mcp-http", c.mcp.http],
      ["mcp-sse", c.mcp.sse],
      ["logout", c.logout],
    ]),
  ];
}

function labeled(p: Painter, label: string, lines: string[]): string[] {
  return lines.map((line, i) => `${BODY}${p.color((i === 0 ? label : "").padEnd(10), "text.secondary")}${line}`);
}

export function formatProbe(p: Painter, detection: Detection, result: ProbeResult, logFile: string): string {
  const { capabilities } = result;
  const agentInfo = [capabilities.agent.title ?? capabilities.agent.name, capabilities.agent.version]
    .filter(Boolean)
    .join(" ");
  const head = bullet(p, "status.success", `${detection.profile.id}${agentInfo ? ` · ${agentInfo}` : ""}`);
  const command = [
    tildify(detection.path ?? detection.profile.executables[0] ?? ""),
    ...detection.profile.launchArgs,
  ].join(" ");
  const summary = p.color(
    `${command} · ACP v${capabilities.protocolVersion} · handshake ${(result.elapsedMs / 1000).toFixed(1)}s`,
    "text.secondary",
  );
  const auth = capabilities.authMethods.map(
    (method) => `${method.id.padEnd(20)}${p.color(method.name, "text.secondary")}`,
  );
  return [
    block(p, head, [summary]),
    "",
    ...capabilityRows(p, capabilities),
    "",
    ...labeled(p, "sign-in", auth.length > 0 ? auth : [p.color("none declared", "text.secondary")]),
    ...labeled(p, "log", [tildify(logFile)]),
  ].join("\n");
}

const SIGN_IN_PATTERN =
  /\b(auth\w*|log(?:ged)?[- ]?in|sign(?:ed)?[- ]?in|credentials?|unauthori[sz]ed|unauthenticated)\b/iu;

export function formatProbeFailure(
  p: Painter,
  profile: AgentProfile,
  message: string,
  stderrTail: string,
  logFile: string,
): string {
  const tail = stderrTail
    .split("\n")
    .filter(Boolean)
    .slice(-8)
    .map((line) => p.dim(line));
  const head = bullet(p, "status.rejected", profile.id);
  const lines = [block(p, head, [message, ...tail]), ""];
  if (SIGN_IN_PATTERN.test(`${message}\n${stderrTail}`)) lines.push(...labeled(p, "hint", [profile.loginHint]));
  lines.push(...labeled(p, "log", [tildify(logFile)]));
  return lines.join("\n");
}

export function formatMissing(p: Painter, detection: Detection): string {
  const head = bullet(p, "status.rejected", detection.profile.id);
  const reason =
    detection.status === "missing"
      ? `not found on PATH (looked for ${detection.profile.executables.join(", ")})`
      : STATUS[detection.status].label(detection.profile);
  return block(p, head, [reason]);
}
