import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clipboard } from "../macos-clipboard.ts";
import { solidPng } from "../solid-png.ts";
import { type CaptureSession, sleep } from "./driver.ts";
import { WORKSPACE_DIR, WORKSPACE_FILES } from "./workspace.ts";

const PERMISSION_PROMPT = /Do you want to|❯\s*1\.\s*Yes/u;
const TRUST_PROMPT = /Yes, I trust this folder/u;

export interface Scenario {
  name: string;
  /** `undefined` uses the account's default model. */
  model?: string;
  /** Passed as `--permission-mode`; `undefined` keeps the account default. */
  permissionMode?: string;
  /** Extra environment for this scenario only. */
  env?: Record<string, string>;
  /** Extra arguments for `claude`, such as `--resume`. */
  args?: string[];
  /** Workspace files instead of the default ones. */
  files?: Record<string, string>;
  run(session: CaptureSession): Promise<void>;
}

async function waitReady(session: CaptureSession): Promise<void> {
  await session.waitQuiet(2500, 60_000);
  if (TRUST_PROMPT.test(await session.screen())) {
    session.mark("trust-dialog");
    session.key("down");
    await sleep(300);
    session.key("enter");
    await session.waitQuiet(2500, 60_000);
  }
  session.mark("ready");
}

type PermissionAnswer = "approve" | "reject";

async function turn(session: CaptureSession, prompt: string, answer: PermissionAnswer = "approve"): Promise<void> {
  await session.type(prompt);
  session.mark("prompt-typed");
  session.key("enter");
  session.mark("prompt-sent");
  await sleep(1800);
  session.mark("working");
  // Animated tool rows never go quiet, so a pending permission prompt is checked on every poll.
  const deadline = performance.now() + 180_000;
  let round = 0;
  while (performance.now() < deadline) {
    if (PERMISSION_PROMPT.test(await session.screen())) {
      session.mark(`permission-${round++}`);
      session.key(answer === "approve" ? "enter" : "escape");
      const gone = performance.now() + 10_000;
      while (PERMISSION_PROMPT.test(await session.screen()) && performance.now() < gone) await sleep(200);
      continue;
    }
    if (session.quietFor() >= 3000) break;
    await sleep(500);
  }
  session.mark("turn-done");
}

const haiku = "haiku";

/** Runs one editing step and marks the frame after the screen settles. */
async function step(session: CaptureSession, mark: string, action: () => void | Promise<void>): Promise<void> {
  await action();
  await session.waitQuiet(700, 15_000);
  session.mark(mark);
}

function repeat(session: CaptureSession, key: Parameters<CaptureSession["key"]>[0], times: number): void {
  for (let i = 0; i < times; i++) session.key(key);
}

/** Mixed Han and ASCII text, so the long-text wrap is measured on double-width characters too. */
const LONG_PROMPT =
  "帮我排查一下 src/parser/tokenizer.ts 里的 nextToken 函数：当输入以 UTF-8 BOM 开头时会把第一个 token 识别成 identifier，导致后面的 JSON.parse 报错 Unexpected token，顺便补一个回归测试";

const PASTE_LONG = Array.from({ length: 30 }, (_, i) => `line ${i + 1}: const value${i + 1} = compute(${i + 1});`).join(
  "\n",
);

const MENTION_FILES: Record<string, string> = {
  ...WORKSPACE_FILES,
  "src/utils/strings.ts": "export const upper = (s: string) => s.toUpperCase();\n",
  "src/utils/numbers.ts": "export const double = (n: number) => n * 2;\n",
  "docs/guide.md": "# Guide\n\nHow to use demo-app.\n",
  "package.json": '{ "name": "demo-app", "version": "1.0.0" }\n',
};

/** Waits for the end of a turn that may be animated: until the screen has been quiet a while. */
async function untilQuiet(session: CaptureSession, quietMs = 3000, timeoutMs = 180_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (session.quietFor() < quietMs && performance.now() < deadline) await sleep(500);
}

function notifyScenario(name: string, program: string | undefined): Scenario {
  return {
    name,
    model: haiku,
    ...(program ? { env: { TERM_PROGRAM: program } } : {}),
    async run(session) {
      await waitReady(session);
      await turn(session, "Do not call any tools. Reply only: OK");
      await sleep(65_000);
      session.mark("idle-65s");
    },
  };
}

export const SCENARIOS: Scenario[] = [
  {
    name: "at-mention",
    model: haiku,
    files: MENTION_FILES,
    async run(session) {
      await waitReady(session);
      await step(session, "at", () => session.type("@"));
      await step(session, "at-app", () => session.type("app"));
      await step(session, "at-tab", () => session.key("tab"));
      await session.type("Which functions does it export? Answer with the function names only; do not call any tools.");
      session.mark("prompt-typed");
      session.key("enter");
      await sleep(1500);
      await untilQuiet(session);
      session.mark("turn-done");
      await step(session, "at-dir", () => session.type("@src/ut"));
      await step(session, "at-dir-down", () => session.key("down"));
      await step(session, "at-dir-enter", () => session.key("enter"));
      session.key("ctrl-c");
      await session.waitQuiet(400, 5000);
      await step(session, "at-mid", () => session.type("look at @READ"));
      await step(session, "at-escape", () => session.key("escape"));
      session.key("ctrl-c");
      await session.waitQuiet(400, 5000);
      await step(session, "at-none", () => session.type("@zzzz"));
      session.key("ctrl-c");
      await session.waitQuiet(400, 5000);
    },
  },
  {
    // `@` after a Han character, full-width punctuation, a letter and a parenthesis: which of them start a
    // mention. The Chinese text is test data.
    name: "at-mention-cjk",
    model: haiku,
    files: MENTION_FILES,
    async run(session) {
      await waitReady(session);
      for (const [mark, text] of [
        ["after-han", "看看@READ"],
        ["after-punct", "函数？@READ"],
        ["after-letter", "mail@READ"],
        ["after-paren", "(@READ"],
      ] as const) {
        await step(session, mark, () => session.type(text));
        session.key("ctrl-c");
        await session.waitQuiet(400, 5000);
      }
      await session.type("函数？@src/app.ts 导出了什么？只回答函数名，不要调用工具。");
      session.key("enter");
      await sleep(1500);
      await untilQuiet(session);
      session.mark("sent-after-punct");
    },
  },
  {
    // `@` paths outside the project: relative to the parent, the home directory and the root, and what
    // accepting a directory or a file there does. A sibling directory with known files sits next to the
    // workspace.
    name: "at-mention-outside",
    model: haiku,
    files: MENTION_FILES,
    async run(session) {
      const outside = join(WORKSPACE_DIR, "..", "capture-outside");
      rmSync(outside, { recursive: true, force: true });
      mkdirSync(join(outside, "lib"), { recursive: true });
      writeFileSync(join(outside, "notes.md"), "# Notes\n");
      writeFileSync(join(outside, "lib", "util.ts"), "export const one = 1;\n");
      writeFileSync(join(outside, ".hidden"), "secret\n");
      try {
        await waitReady(session);
        const clear = async () => {
          session.key("ctrl-c");
          await session.waitQuiet(400, 5000);
        };
        await step(session, "at-parent", () => session.type("@../"));
        await step(session, "at-parent-prefix", () => session.type("capture-o"));
        await step(session, "at-parent-down", () => session.key("down"));
        await step(session, "at-parent-tab", () => session.key("tab"));
        await step(session, "at-outside-prefix", () => session.type("no"));
        await step(session, "at-outside-tab", () => session.key("tab"));
        await clear();
        await step(session, "at-outside-middle", () => session.type("@../capture-outside/ote"));
        await clear();
        await step(session, "at-outside-hidden", () => session.type("@../capture-outside/."));
        await clear();
        await step(session, "at-outside-none", () => session.type("@../capture-outside/zz"));
        await clear();
        await step(session, "at-dotdot", () => session.type("@.."));
        await clear();
        await step(session, "at-dot", () => session.type("@./"));
        await clear();
        await step(session, "at-home", () => session.type("@~/"));
        await clear();
        await step(session, "at-root", () => session.type("@/"));
        await clear();
        await step(session, "at-absolute", () => session.type(`@${outside}/`));
        await clear();
        await step(session, "at-case", () => session.type("@../CAPTURE-O"));
        await clear();
        await step(session, "at-tilde", () => session.type("@~"));
        await clear();
        await step(session, "at-dot-tab", () => session.type("@./"));
        await step(session, "at-dot-tab-accepted", () => session.key("tab"));
        await clear();
        await step(session, "at-enter-dir", () => session.type("look at @../capture-outside/"));
        await step(session, "at-enter-dir-down", () => session.key("down"));
        await step(session, "at-enter-dir-down2", () => session.key("down"));
        await step(session, "at-enter-dir-accepted", () => session.key("enter"));
        await step(session, "at-enter-dir-escape", () => session.key("escape"));
        await clear();
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    },
  },
  {
    name: "image-paste",
    model: haiku,
    async run(session) {
      const saved = clipboard.text();
      const red = join(WORKSPACE_DIR, "red.png");
      const blue = join(WORKSPACE_DIR, "blue.png");
      writeFileSync(red, solidPng(48, 32, [220, 40, 40]));
      writeFileSync(blue, solidPng(32, 32, [40, 60, 220]));
      try {
        await waitReady(session);
        clipboard.setText("plain clipboard text");
        await step(session, "no-image", () => session.key("ctrl-v"));
        await sleep(2000);
        session.mark("no-image-later");
        session.key("ctrl-c");
        await session.waitQuiet(400, 5000);
        clipboard.setPng(red);
        await step(session, "image", () => session.key("ctrl-v"));
        await step(session, "image-text", () => session.type(" and "));
        await step(session, "image-path", () => session.paste(blue));
        await step(session, "image-more", () =>
          session.type(" What colour is each? Answer with the colours only; do not call any tools."),
        );
        session.key("enter");
        await sleep(1500);
        session.mark("sent");
        await untilQuiet(session);
        session.mark("turn-done");
        clipboard.setPng(red);
        await step(session, "again", () => session.key("ctrl-v"));
        await step(session, "backspace", () => session.key("backspace"));
        await step(session, "backspace-2", () => session.key("backspace"));
        session.key("ctrl-c");
        await session.waitQuiet(400, 5000);
      } finally {
        clipboard.setText(saved);
      }
    },
  },
  {
    // The queries match prompts that other scenarios send (`table` several, `essay` two); changing those
    // prompts requires updating the queries here and in `resume-picker`.
    name: "history-search",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await step(session, "search", () => session.key("ctrl-r"));
      await step(session, "search-query", () => session.type("table"));
      await step(session, "search-next", () => session.key("ctrl-r"));
      await step(session, "search-next-2", () => session.key("ctrl-r"));
      await step(session, "search-escape", () => session.key("escape"));
      await step(session, "search-again", () => session.key("ctrl-r"));
      await step(session, "search-again-query", () => session.type("essay"));
      await step(session, "search-tab", () => session.key("tab"));
      session.key("ctrl-c");
      await session.waitQuiet(400, 5000);
      await step(session, "typed", () => session.type("draft"));
      await step(session, "typed-search", () => session.key("ctrl-r"));
      await step(session, "typed-none", () => session.type("zzzz-nothing"));
      await step(session, "typed-escape", () => session.key("escape"));
      await step(session, "down-search", () => session.key("ctrl-r"));
      await step(session, "down-search-up", () => session.key("up"));
      await step(session, "down-search-down", () => session.key("down"));
      session.key("escape");
      await session.waitQuiet(400, 5000);
    },
  },
  {
    name: "resume-picker",
    model: haiku,
    args: ["--resume"],
    async run(session) {
      await session.waitQuiet(2500, 60_000);
      session.mark("picker");
      await step(session, "picker-down", () => session.key("down"));
      await step(session, "picker-down-2", () => session.key("down"));
      const query = "table";
      await step(session, "picker-type", () => session.type(query));
      await step(session, "picker-backspace", () => repeat(session, "backspace", query.length));
      await step(session, "picker-up", () => session.key("up"));
      session.key("enter");
      await session.waitQuiet(3000, 60_000);
      session.mark("resumed");
      await step(session, "command", async () => {
        await session.type("/resume");
        await sleep(300);
        session.key("enter");
      });
      await step(session, "command-escape", () => session.key("escape"));
    },
  },
  {
    // The /model picker: the name and description columns, the current model's mark, moving the selection,
    // and a narrow terminal, where the description column has less room.
    name: "model-picker",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await step(session, "picker", async () => {
        await session.type("/model");
        await sleep(400);
        session.key("enter");
      });
      await step(session, "picker-down", () => session.key("down"));
      await step(session, "picker-down-2", () => session.key("down"));
      session.resize(64, 40);
      await session.waitQuiet(1200, 15_000);
      session.mark("picker-narrow");
      session.resize(100, 40);
      await session.waitQuiet(1200, 15_000);
      await step(session, "picker-escape", () => session.key("escape"));
    },
  },
  {
    name: "steering",
    model: haiku,
    permissionMode: "bypassPermissions",
    async run(session) {
      await waitReady(session);
      await session.type("Use Bash to run `sleep 10 && echo first`, then tell me the output in one sentence.");
      session.key("enter");
      await sleep(5000);
      session.mark("running");
      await session.type("Also, end your reply with one more word: banana.");
      session.key("enter");
      await sleep(300);
      session.mark("steered");
      for (let i = 1; i <= 10; i++) {
        await sleep(1500);
        session.mark(`after-${i}`);
      }
      await untilQuiet(session);
      session.mark("turn-done");
    },
  },
  {
    name: "local-commands",
    model: haiku,
    async run(session) {
      const saved = clipboard.text();
      try {
        await waitReady(session);
        // A committed file with an uncommitted change, for /diff.
        const git = (...args: string[]) => execFileSync("git", args, { cwd: WORKSPACE_DIR });
        git("add", "-A");
        git("-c", "user.name=capture", "-c", "user.email=capture@example.com", "commit", "-qm", "init");
        writeFileSync(join(WORKSPACE_DIR, "src/app.ts"), `${WORKSPACE_FILES["src/app.ts"]}export const VERSION = 2;\n`);
        await turn(
          session,
          'Do not call any tools. Reply in two lines: "hello" on the first, "goodbye" on the second.',
        );
        for (const [mark, command] of [
          ["copy", "/copy"],
          ["tasks", "/tasks"],
          ["diff", "/diff"],
          ["add-dir", "/add-dir"],
        ] as const) {
          await session.type(command);
          await sleep(400);
          session.key("enter");
          await session.waitQuiet(1200, 15_000);
          session.mark(mark);
          if (mark === "diff") {
            await step(session, "diff-down", () => session.key("down"));
            await step(session, "diff-enter", () => session.key("enter"));
          }
          session.key("escape");
          await session.waitQuiet(800, 10_000);
          session.mark(`${mark}-escape`);
          session.key("escape");
          await session.waitQuiet(500, 5000);
        }
        await session.type("/add-dir /tmp");
        await sleep(400);
        session.key("enter");
        await session.waitQuiet(1200, 15_000);
        session.mark("add-dir-path");
        session.key("escape");
        await session.waitQuiet(800, 10_000);
        session.mark("add-dir-path-escape");
      } finally {
        clipboard.setText(saved);
      }
    },
  },
  {
    name: "add-dir-yes",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await session.type("/add-dir /tmp");
      await sleep(400);
      session.key("enter");
      await session.waitQuiet(1200, 15_000);
      await step(session, "confirmed", () => session.key("enter"));
      await step(session, "again", async () => {
        await session.type("/add-dir /tmp");
        await sleep(400);
        session.key("enter");
      });
      await step(session, "missing", async () => {
        session.key("escape");
        await session.waitQuiet(500, 5000);
        await session.type("/add-dir /no/such/dir");
        await sleep(400);
        session.key("enter");
      });
    },
  },
  {
    name: "local-commands-2",
    model: haiku,
    permissionMode: "bypassPermissions",
    async run(session) {
      await waitReady(session);
      const git = (...args: string[]) => execFileSync("git", args, { cwd: WORKSPACE_DIR });
      git("add", "-A");
      git("-c", "user.name=capture", "-c", "user.email=capture@example.com", "commit", "-qm", "init");
      writeFileSync(
        join(WORKSPACE_DIR, "src/app.ts"),
        (WORKSPACE_FILES["src/app.ts"] ?? "").replace("a + b", "a + b + 0").replace("a * b", "b * a"),
      );
      writeFileSync(join(WORKSPACE_DIR, "README.md"), "# demo-app\n");
      await session.type("/diff");
      await sleep(400);
      session.key("enter");
      await session.waitQuiet(1200, 15_000);
      session.mark("diff");
      await step(session, "diff-down", () => session.key("down"));
      await step(session, "diff-view", () => session.key("enter"));
      session.key("escape");
      await session.waitQuiet(800, 10_000);
      session.key("escape");
      await session.waitQuiet(800, 10_000);
      session.mark("diff-escape");
    },
  },
  {
    // The session name on the input box's top rule: whether a title Claude Code generates shows there,
    // and how a name given with /rename sits, is truncated and is cleared. The names are Han text, so the
    // rule's length and the truncation are measured on double-width characters.
    name: "session-title",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await turn(session, "Do not call any tools. Reply only: OK");
      await sleep(8000);
      await session.waitQuiet(1500, 20_000);
      session.mark("after-turn");
      const command = async (mark: string, text: string) => {
        await session.type(text);
        await sleep(400);
        session.key("enter");
        await session.waitQuiet(1500, 60_000);
        session.mark(mark);
      };
      await command("renamed", "/rename 终端排版测试");
      await step(session, "renamed-typing", () => session.type("abc"));
      session.key("escape");
      await sleep(200);
      session.key("escape");
      await session.waitQuiet(800, 10_000);
      await command("renamed-long", `/rename ${"一个很长的会话名称用来观察截断方式".repeat(4)}`);
      await command("renamed-auto", "/rename");
      await turn(session, "Do not call any tools. Reply only: Got it");
      session.mark("after-second-turn");
      await command("cleared", "/clear");
    },
  },
  notifyScenario("notify-iterm", "iTerm.app"),
  notifyScenario("notify-ghostty", "ghostty"),
  notifyScenario("notify-plain", undefined),
  notifyScenario("notify-apple", "Apple_Terminal"),
  {
    name: "notify-permission",
    model: haiku,
    permissionMode: "default",
    env: { TERM_PROGRAM: "iTerm.app" },
    async run(session) {
      await waitReady(session);
      await session.type("Use Bash to run `touch notify.txt && ls`, then reply with the output only.");
      session.key("enter");
      await session.waitForText(PERMISSION_PROMPT, 90_000);
      session.mark("permission");
      await sleep(70_000);
      session.mark("permission-70s");
      session.key("enter");
      await untilQuiet(session);
      session.mark("turn-done");
    },
  },
  {
    name: "notify-typing",
    model: haiku,
    env: { TERM_PROGRAM: "iTerm.app" },
    async run(session) {
      await waitReady(session);
      await turn(session, "Do not call any tools. Reply only: OK");
      await sleep(40_000);
      session.mark("typing");
      await session.type("x");
      await sleep(70_000);
      session.mark("after-typing-70s");
    },
  },
  {
    name: "attachments-2",
    model: haiku,
    files: MENTION_FILES,
    async run(session) {
      const saved = clipboard.text();
      const red = join(WORKSPACE_DIR, "red.png");
      writeFileSync(red, solidPng(48, 32, [220, 40, 40]));
      try {
        await waitReady(session);
        await step(session, "paste-text", () =>
          session.paste(Array.from({ length: 6 }, (_, i) => `row ${i + 1}`).join("\n")),
        );
        clipboard.setPng(red);
        await step(session, "then-image", () => session.key("ctrl-v"));
        await step(session, "then-mention", () => session.type(" @src/app.ts @src/utils/ "));
        await session.type("What is each of these attachments? Answer in one sentence each; do not call any tools.");
        session.key("enter");
        await sleep(1500);
        session.mark("sent");
        await untilQuiet(session);
        session.mark("turn-done");
        await step(session, "mid-backspace", async () => {
          clipboard.setPng(red);
          session.key("ctrl-v");
          await sleep(500);
          await session.type("ab");
          session.key("left");
          session.key("left");
          session.key("backspace");
        });
        session.key("ctrl-c");
        await session.waitQuiet(400, 5000);
      } finally {
        clipboard.setText(saved);
      }
    },
  },
  {
    name: "startup",
    model: haiku,
    async run(session) {
      await waitReady(session);
      for (let i = 1; i <= 3; i++) {
        session.key("shift-tab");
        await session.waitQuiet(1000);
        session.mark(`mode-${i}`);
      }
      await session.type("/");
      await session.waitQuiet(1000);
      session.mark("slash-menu");
      session.key("escape");
      await session.waitQuiet(800);
      session.key("backspace");
      await session.waitQuiet(800);
      await session.type("?");
      await session.waitQuiet(1000);
      session.mark("shortcuts");
      session.key("escape");
      await session.waitQuiet(800);
    },
  },
  {
    name: "input",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await step(session, "typed", () => session.type("fix the parser bug"));
      await step(session, "left-6", () => repeat(session, "left", 6));
      await step(session, "insert-middle", () => session.type("nasty "));
      await step(session, "ctrl-a", () => session.key("ctrl-a"));
      await step(session, "ctrl-e", () => session.key("ctrl-e"));
      await step(session, "alt-left-2", () => repeat(session, "alt-left", 2));
      await step(session, "alt-right", () => session.key("alt-right"));
      await step(session, "ctrl-w", () => session.key("ctrl-w"));
      await step(session, "delete-forward", () => session.key("delete"));
      await step(session, "ctrl-k", () => session.key("ctrl-k"));
      await step(session, "ctrl-u", () => session.key("ctrl-u"));
      await step(session, "long", () => session.type(LONG_PROMPT, 6));
      await step(session, "long-up", () => session.key("up"));
      await step(session, "long-ctrl-a", () => session.key("ctrl-a"));
      await step(session, "long-down", () => session.key("down"));
      await step(session, "ctrl-c-clears", () => session.key("ctrl-c"));
      await step(session, "line-1", () => session.type("first line\\"));
      await step(session, "backslash-enter", () => session.key("enter"));
      await step(session, "line-2", () => session.type("second line"));
      await step(session, "alt-enter", () => session.key("alt-enter"));
      await step(session, "line-3", () => session.type("third"));
      await step(session, "multi-up", () => session.key("up"));
      await step(session, "multi-up-2", () => session.key("up"));
      await step(session, "multi-up-3", () => session.key("up"));
      await step(session, "multi-cleared", () => session.key("ctrl-c"));
      await step(session, "paste-short", () => session.paste("line a\nline b\nline c"));
      await step(session, "paste-short-cleared", () => session.key("ctrl-c"));
      await step(session, "paste-long", () => session.paste(PASTE_LONG));
      await step(session, "paste-long-cleared", () => session.key("ctrl-c"));
      await step(session, "cjk", () => session.type("修复解析器里的空指针问题"));
      await step(session, "cjk-left-3", () => repeat(session, "left", 3));
      await step(session, "cjk-backspace", () => session.key("backspace"));
      await step(session, "escape", () => session.key("escape"));
      await step(session, "escape-2", () => session.key("escape"));
    },
  },
  {
    name: "shell-mode",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await step(session, "bang", () => session.type("!"));
      await step(session, "typed", () => session.type("ls"));
      await step(session, "ran", async () => {
        session.key("enter");
        await sleep(1500);
      });
      await step(session, "bang-2", () => session.type("!"));
      await step(session, "failing", async () => {
        await session.type("echo out && echo err >&2 && exit 3");
        session.key("enter");
        await sleep(1500);
      });
      await step(session, "long-output", async () => {
        session.type("!");
        await sleep(200);
        await session.type("seq 1 30");
        session.key("enter");
        await sleep(1500);
      });
      await step(session, "bang-backspace", async () => {
        await session.type("!");
        await sleep(300);
        session.key("backspace");
      });
      await step(session, "bang-escape", async () => {
        await session.type("!");
        await sleep(300);
        session.key("escape");
      });
      await step(session, "bang-text-backspace", async () => {
        await session.type("!pwd");
        await sleep(300);
        session.key("ctrl-a");
        session.key("backspace");
      });
      session.key("ctrl-u");
      await session.waitQuiet(500, 5000);
      await turn(
        session,
        "What was the first command I just ran in the shell, and which files did it list? Answer in one sentence.",
      );
    },
  },
  {
    name: "shell-mode-2",
    model: haiku,
    async run(session) {
      await waitReady(session);
      const shell = async (mark: string, command: string) => {
        await session.type("!");
        await sleep(200);
        await session.type(command);
        session.key("enter");
        const deadline = performance.now() + 60_000;
        await sleep(1500);
        while (/esc to interrupt/u.test(await session.screen()) && performance.now() < deadline) await sleep(300);
        await session.waitQuiet(1500, 30_000);
        session.mark(mark);
      };
      await shell("stderr-ok", "echo out; echo warn >&2");
      await shell("cd", "cd src");
      await shell("pwd", "pwd");
      await shell("empty-output", "true");
    },
  },
  {
    name: "subagent",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await session.type(
        "Use the Task/Agent tool to start two subagents working in parallel: one reads README.md and summarizes it, the other reads src/app.ts and lists the exported functions. When both are done, sum up in two sentences.",
      );
      session.key("enter");
      session.mark("prompt-sent");
      for (let i = 1; i <= 6; i++) {
        await sleep(2500);
        session.mark(`running-${i}`);
      }
      while (session.quietFor() < 4000) await sleep(500);
      session.mark("turn-done");
    },
  },
  {
    name: "background-bash",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await session.type(
        'Use the Bash tool\'s run_in_background parameter to run `for i in 1 2 3 4 5 6; do echo tick $i; sleep 2; done` in the background. Do not wait for it to finish; reply "Started" first.',
      );
      session.key("enter");
      session.mark("prompt-sent");
      for (let i = 1; i <= 4; i++) {
        await sleep(2500);
        session.mark(`running-${i}`);
      }
      while (session.quietFor() < 3000) await sleep(500);
      session.mark("turn-done");
      await sleep(8000);
      session.mark("after-task");
      session.key("down");
      await session.waitQuiet(1000, 10_000);
      session.mark("manage");
      session.key("escape");
      await session.waitQuiet(800, 10_000);
      await turn(session, "What is the last line of output from the background command?");
    },
  },
  {
    name: "bypass-mode",
    model: haiku,
    permissionMode: "bypassPermissions",
    async run(session) {
      await waitReady(session);
      await session.waitQuiet(1000, 10_000);
      session.mark("bypass");
    },
  },
  {
    name: "ask-question",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await session.type(
        "Before you start, use the AskUserQuestion tool to ask me a single-choice question: should this project use TypeScript or JavaScript? Give two options. Once I answer, reply with only one line of hello world code in the language I chose, and do not call any other tools.",
      );
      session.key("enter");
      await session.waitForText(/TypeScript[\s\S]*JavaScript[\s\S]*(Enter|enter)/u, 90_000);
      await session.waitQuiet(1500, 20_000);
      session.mark("card");
      await step(session, "down", () => session.key("down"));
      await step(session, "down-2", () => session.key("down"));
      await step(session, "down-3", () => session.key("down"));
      await step(session, "up-back", () => {
        session.key("up");
        session.key("up");
        session.key("up");
      });
      session.key("enter");
      await sleep(2000);
      session.mark("answered");
      while (session.quietFor() < 3000) await sleep(500);
      session.mark("turn-done");
      await session.type(
        "Now ask me a multiple-choice question: which checks to turn on (lint, test, typecheck), allowing more than one. Then reply only with what I picked.",
      );
      session.key("enter");
      await session.waitForText(/lint[\s\S]*typecheck[\s\S]*(Enter|enter)/u, 90_000);
      await session.waitQuiet(1500, 20_000);
      session.mark("multi-card");
      await step(session, "multi-toggle", () => session.key("enter"));
      await step(session, "multi-down", () => session.key("down"));
      await step(session, "multi-toggle-2", () => session.key("enter"));
      await step(session, "multi-tab", () => session.key("tab"));
      session.key("enter");
      await sleep(2000);
      session.mark("multi-answered");
      while (session.quietFor() < 3000) await sleep(500);
      session.mark("multi-done");
    },
  },
  {
    name: "ask-question-type",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await session.type(
        "Before you start, use the AskUserQuestion tool to ask me a single-choice question: should this project use TypeScript or JavaScript? Give two options. Once I answer, reply with only the answer I gave, and do not call any other tools.",
      );
      session.key("enter");
      await session.waitForText(/TypeScript[\s\S]*JavaScript[\s\S]*(Enter|enter)/u, 90_000);
      await session.waitQuiet(1500, 20_000);
      session.mark("card");
      await step(session, "type-row", () => repeat(session, "down", 2));
      await step(session, "typed", () => session.type("Rust"));
      await step(session, "typed-digits", () => session.type(" 2024"));
      await step(session, "left", () => repeat(session, "left", 2));
      await step(session, "backspace", () => repeat(session, "backspace", 3));
      await step(session, "up-away", () => session.key("up"));
      await step(session, "down-back", () => session.key("down"));
      session.key("enter");
      await sleep(2000);
      session.mark("answered");
      while (session.quietFor() < 3000) await sleep(500);
      session.mark("turn-done");
      await session.type(
        "Now ask me a multiple-choice question: which checks to turn on (lint, test, typecheck), allowing more than one. Then reply only with what I picked.",
      );
      session.key("enter");
      await session.waitForText(/lint[\s\S]*typecheck[\s\S]*(Enter|enter)/u, 90_000);
      await session.waitQuiet(1500, 20_000);
      session.mark("multi-card");
      await step(session, "multi-type-row", () => repeat(session, "down", 3));
      await step(session, "multi-typed", () => session.type("格式化"));
      await step(session, "multi-up-away", () => session.key("up"));
      await step(session, "multi-down-back", () => session.key("down"));
      await step(session, "multi-cleared", () => repeat(session, "backspace", 3));
      await step(session, "multi-empty-enter", () => session.key("enter"));
      await step(session, "multi-retyped", () => session.type("fmt"));
      await step(session, "multi-enter", () => session.key("enter"));
      await step(session, "multi-tab", () => session.key("tab"));
      session.key("enter");
      await sleep(2000);
      session.mark("multi-answered");
      while (session.quietFor() < 3000) await sleep(500);
      session.mark("multi-done");
      await session.type(
        "Now ask me one more single-choice question: tabs or spaces? Then reply only with what I picked.",
      );
      session.key("enter");
      await session.waitForText(/[Tt]abs[\s\S]*[Ss]paces[\s\S]*(Enter|enter)/u, 90_000);
      await session.waitQuiet(1500, 20_000);
      session.mark("last-card");
      await step(session, "last-type-row", () => repeat(session, "down", 2));
      await step(session, "last-empty-enter", () => session.key("enter"));
      await step(session, "last-escape", () => session.key("escape"));
    },
  },
  {
    name: "queue-cancel",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await session.type("Do not call any tools. Write a 3000-word essay about keyboards.");
      session.key("enter");
      await sleep(1200);
      await session.type("second queued message", 2);
      session.key("enter");
      await sleep(200);
      await session.type("third one", 2);
      session.key("enter");
      await sleep(600);
      session.mark("queued");
      session.key("escape");
      await sleep(1500);
      session.mark("escape");
      await session.waitQuiet(1500, 30_000);
      session.mark("settled");
    },
  },
  {
    name: "resize",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await turn(
        session,
        "Do not call any tools. Introduce the terminal in a paragraph of about 40 words, then give a table with 2 columns and 2 rows.",
      );
      await step(session, "narrow", () => session.resize(70, 40));
      await step(session, "typed", () => session.type("keep typing"));
      await step(session, "wide", () => session.resize(100, 40));
    },
  },
  {
    name: "paste",
    model: haiku,
    async run(session) {
      await waitReady(session);
      const lines = (n: number) => Array.from({ length: n }, (_, i) => `row ${i + 1}`).join("\n");
      for (const n of [4, 6, 8, 10, 12]) {
        await step(session, `paste-${n}-lines`, () => session.paste(lines(n)));
        await step(session, `paste-${n}-cleared`, () => session.key("ctrl-u"));
        session.key("ctrl-c");
        await session.waitQuiet(400, 5000);
      }
      await step(session, "paste-800-chars", () => session.paste("x".repeat(800)));
      session.key("ctrl-c");
      await session.waitQuiet(400, 5000);
      await step(session, "paste-1200-chars", () => session.paste("y".repeat(1200)));
      session.key("ctrl-c");
      await session.waitQuiet(400, 5000);
      await step(session, "kill", () => session.type("keep this text"));
      await step(session, "ctrl-u", () => session.key("ctrl-u"));
      await step(session, "ctrl-y", () => session.key("ctrl-y"));
      session.key("ctrl-c");
      await session.waitQuiet(400, 5000);
      await step(session, "paste-twice-1", () => session.paste(lines(20)));
      await step(session, "paste-twice-2", () => session.paste(lines(20)));
      session.key("ctrl-c");
      await session.waitQuiet(400, 5000);
      await step(session, "paste-then-type", async () => {
        session.paste(lines(20));
        await sleep(300);
        await session.type(" Reply with just ok");
      });
      session.key("enter");
      await sleep(1500);
      while (session.quietFor() < 3000) await sleep(500);
      session.mark("turn-done");
    },
  },
  // The table scenarios fill the cells with Han text, so widths, alignment and wrapping are measured on
  // double-width characters: the Chinese in their prompts and Markdown is test data.
  {
    name: "table",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await turn(
        session,
        "不要调用任何工具，不要输出表格以外的文字。输出两张 Markdown 表格。第一张 5 列：模块、文件路径、职责说明、负责人、状态，4 行数据；文件路径用行内代码；职责说明每格 40 个汉字左右；状态列用**粗体**。第二张 3 列，分别用 :--- 、 :---: 、 ---: 对齐，表头是 名称、版本、下载量，3 行数据，下载量带千分位。",
      );
    },
  },
  {
    name: "table-verbatim",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await session.paste(`Do not call any tools. Output the three Markdown tables below verbatim, without changing a single character or adding any other text:

| 名称 | 说明 | 状态 |
|---|---|---|
| tokenizer | 把源代码切分成 token 序列，处理字符串转义、数字字面量、注释和 UTF-8 BOM，并在遇到非法字符时报告精确的行号与列号，供上层解析器做错误恢复 | 已完成 |
| parser | 递归下降 | 进行中 |

| 列 A | 列 B |
|:--|--:|
| \`code\` 与 **粗体** | [链接](https://example.com) |
| 含有 \\| 竖线 |  |

| a | b | c | d | e | f | g | h |
|---|---|---|---|---|---|---|---|
| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |`);
      await session.waitQuiet(800, 10_000);
      session.mark("prompt-typed");
      session.key("enter");
      session.mark("prompt-sent");
      await sleep(1800);
      while (session.quietFor() < 3000) await sleep(500);
      session.mark("turn-done");
    },
  },
  {
    name: "table-widths",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await session.paste(`Do not call any tools. Output the Markdown below verbatim, without changing a single character or adding any other text:

普通段落里的[链接](https://example.com/docs)和~~删除线~~。

| 名称 | 说明 | 状态 |
|---|---|---|
| tokenizer | 把源代码切分成 token 序列，处理字符串转义、数字字面量、注释和 UTF-8 BOM，并在遇到非法字符时报告精确的行号与列号 | 已完成 |
| parser | 递归下降 | 进行中 |

| 模块 | 路径 | 负责人 | 优先级 | 状态 |
|---|---|---|---|---|
| 词法分析 | \`src/parser/tokenizer.ts\` | 张三 | P0 | 已完成 |
| 语法分析 | \`src/parser/parser.ts\` | 李四 | P1 | 进行中 |

- [ ] 待办任务
- [x] 已完成任务
  - 嵌套条目
    1. 更深一层

### 三级标题

\`\`\`
plain code block
\`\`\``);
      await session.waitQuiet(800, 10_000);
      session.mark("prompt-typed");
      session.key("enter");
      session.mark("prompt-sent");
      await sleep(1800);
      while (session.quietFor() < 3000) await sleep(500);
      session.mark("turn-done");
    },
  },
  {
    name: "table-rows",
    model: haiku,
    async run(session) {
      await waitReady(session);
      const greek =
        "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega";
      const table = (text: string) =>
        `| 名称 | 说明 | 状态 |\n|---|---|---|\n| tokenizer | ${text} | 已完成 |\n| parser | short | 进行中 |`;
      await session.paste(`Do not call any tools. Output the Markdown below verbatim, without changing a single character or adding any other text:

${table(`${greek} alpha beta gamma`)}

${table(`${greek} alpha beta gamma delta epsilon zeta eta theta iota`)}

${table(`${greek} alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi`)}

1. 第一层
   1. 第二层
      1. 第三层
         1. 第四层
- 无序一层
  - 无序二层
    - 无序三层

> 引用第一段
>
> 引用第二段

---

最后一段`);
      await session.waitQuiet(800, 10_000);
      session.mark("prompt-typed");
      session.key("enter");
      session.mark("prompt-sent");
      await sleep(1800);
      while (session.quietFor() < 3000) await sleep(500);
      session.mark("turn-done");
    },
  },
  {
    name: "long-reply",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await session.type(
        'Do not call any tools. Output 120 lines; line n is "Line n: " followed by a sentence of about 8 words. No code block and no other text.',
      );
      session.key("enter");
      session.mark("prompt-sent");
      for (let i = 1; i <= 6; i++) {
        await sleep(1500);
        session.mark(`streaming-${i}`);
      }
      while (session.quietFor() < 3000) await sleep(500);
      session.mark("turn-done");
    },
  },
  {
    name: "markdown",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await turn(
        session,
        "Do not call any tools. Reply directly in Markdown with: a level-2 heading; a paragraph containing **bold** and `inline code`; a bulleted list of 3 items; a numbered list of 3 items; a table with 2 columns and 3 rows; a 5-line TypeScript code block; a one-sentence quote.",
      );
    },
  },
  {
    name: "read",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await turn(session, "Read README.md and src/app.ts and summarize this project in one sentence.");
    },
  },
  {
    name: "edit",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await turn(
        session,
        "In src/app.ts, add a function sub(a: number, b: number) that returns a - b, below the add function. Edit the file directly.",
      );
    },
  },
  {
    name: "edit-manual",
    model: haiku,
    permissionMode: "default",
    async run(session) {
      await waitReady(session);
      await turn(
        session,
        "In src/app.ts, add a function sub(a: number, b: number) that returns a - b, below the add function. Edit the file directly.",
      );
    },
  },
  {
    name: "edit-reject",
    model: haiku,
    permissionMode: "default",
    async run(session) {
      await waitReady(session);
      await turn(session, "Rename the mul function in src/app.ts to multiply. Edit the file directly.", "reject");
    },
  },
  {
    name: "bash",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await turn(session, "Run the command `seq 1 60`, then tell me what the last line of output is.");
    },
  },
  {
    name: "bash-manual",
    model: haiku,
    permissionMode: "default",
    async run(session) {
      await waitReady(session);
      await turn(session, "Run the command `touch notes.txt && echo created`, then tell me what it printed.");
    },
  },
  {
    name: "todo",
    model: haiku,
    env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" },
    async run(session) {
      await waitReady(session);
      await turn(
        session,
        "Do this in 3 steps: 1) read README.md; 2) read src/app.ts; 3) summarize how the two relate. Before you start, you must call your to-do list tool (TodoWrite or the task tools) to record these 3 steps, and update their status with that tool as each step is done.",
      );
    },
  },
  {
    name: "interrupt",
    model: haiku,
    async run(session) {
      await waitReady(session);
      await session.type("Do not call any tools. Write a 2000-word essay about the cursor in a terminal.");
      session.key("enter");
      session.mark("prompt-sent");
      await sleep(6000);
      session.mark("before-interrupt");
      session.key("escape");
      await session.waitQuiet(2500);
      session.mark("turn-done");
    },
  },
  {
    // Interrupting before the reply shows any text (Ctrl+C, then Esc) and Ctrl+C once text shows.
    name: "interrupt-ctrl-c",
    model: haiku,
    async run(session) {
      await waitReady(session);
      // Empties what an interrupt puts back; a second Esc on an empty input would open Rewind.
      const clear = async () => {
        session.key("ctrl-a");
        session.key("ctrl-k");
        await session.waitQuiet(600);
      };
      await session.type("Do not call any tools. Write a 2000-word essay about the cursor in a terminal.");
      session.key("enter");
      session.mark("early-sent");
      await sleep(300);
      session.mark("early-ctrl-c");
      session.key("ctrl-c");
      await session.waitQuiet(2500);
      session.mark("early-done");
      await clear();
      await session.type("Do not call any tools. Write a 2000-word essay about panes in a terminal.");
      session.key("enter");
      session.mark("esc-sent");
      await sleep(300);
      session.mark("early-esc");
      session.key("escape");
      await session.waitQuiet(2500);
      session.mark("early-esc-done");
      await clear();
      await session.type(
        "Do not call any tools and do not think. Reply at once with the numbers 1 to 400, one per line.",
      );
      session.key("enter");
      session.mark("text-sent");
      const deadline = performance.now() + 60_000;
      while (!/^⏺ /mu.test(await session.screen()) && performance.now() < deadline) await sleep(100);
      await sleep(500);
      session.mark("text-ctrl-c");
      session.key("ctrl-c");
      await session.waitQuiet(2500);
      session.mark("text-done");
    },
  },
  {
    name: "thinking",
    async run(session) {
      await waitReady(session);
      await turn(
        session,
        "Do not call any tools. Think it through carefully, then answer: how many numbers from 1 to 300 are multiples of 7 and contain the digit 3 when written in decimal?",
      );
    },
  },
];
