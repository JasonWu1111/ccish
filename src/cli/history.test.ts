import { appendFileSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileHistory } from "./history.ts";

const file = () => join(mkdtempSync(join(tmpdir(), "ccish-history-")), "history.jsonl");

describe("fileHistory", () => {
  it("keeps each project's input apart and survives a restart", () => {
    const path = file();
    fileHistory("/work/a", path).append({ display: "first" });
    fileHistory("/work/b", path).append({ display: "other project" });
    fileHistory("/work/a", path).append({ display: "!ls -la" });
    const reopened = fileHistory("/work/a", path);
    expect(reopened.load()).toEqual([{ display: "first" }, { display: "!ls -la" }]);
    expect(reopened.loadAll?.().map((entry) => entry.display)).toEqual(["first", "other project", "!ls -la"]);
  });

  it("keeps collapsed pastes so recalled placeholders still expand", () => {
    const path = file();
    const pastes = [{ id: 1, label: "[Pasted text #1 +3 lines]", text: "a\nb\nc\nd" }];
    fileHistory("/w", path).append({ display: "fix [Pasted text #1 +3 lines]", pastes });
    expect(fileHistory("/w", path).load()).toEqual([{ display: "fix [Pasted text #1 +3 lines]", pastes }]);
  });

  it("skips repeats, blank input and broken lines, and keeps the file private", () => {
    const path = file();
    const history = fileHistory("/w", path);
    history.append({ display: "same" });
    history.append({ display: "same" });
    history.append({ display: "   " });
    appendFileSync(path, 'not json\n{"display":1}\n');
    history.append({ display: "after" });
    expect(history.load().map((entry) => entry.display)).toEqual(["same", "after"]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).toContain('"project":"/w"');
  });

  it("does not throw when the file cannot be written", () => {
    expect(() => fileHistory("/w", "/dev/null/history.jsonl").append({ display: "x" })).not.toThrow();
    expect(fileHistory("/w", "/nonexistent/dir/history.jsonl").load()).toEqual([]);
  });
});
