import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalShell } from "./local-shell.ts";

describe("LocalShell", () => {
  it("keeps stdout and stderr in order, reports the exit code and carries cd over", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "ccish-shell-")));
    const shell = new LocalShell(dir, "/bin/sh");
    const first = await shell.run("echo out; echo err >&2; mkdir sub && cd sub; exit 3");
    expect(first.output).toBe("out\nerr\n");
    expect(first.stdout).toBe("out\n");
    expect(first.stderr).toBe("err\n");
    expect(first.exitCode).toBe(3);
    const second = await shell.run("pwd");
    expect(second.stdout.trim()).toBe(dir);
    const third = await shell.run("cd sub && pwd");
    expect(third.stdout.trim()).toBe(join(dir, "sub"));
    expect(shell.directory).toBe(join(dir, "sub"));
  });

  it("stops a running command when interrupted", async () => {
    const shell = new LocalShell(tmpdir(), "/bin/sh");
    const running = shell.run("sleep 30");
    setTimeout(() => shell.interrupt(), 100);
    const result = await running;
    expect(result.interrupted).toBe(true);
  });

  it("falls back to /bin/sh for shells without POSIX -c syntax", () => {
    expect(LocalShell.defaultShell({ SHELL: "/opt/homebrew/bin/fish" })).toBe("/bin/sh");
    expect(LocalShell.defaultShell({ SHELL: "/bin/zsh" })).toBe("/bin/zsh");
  });
});
