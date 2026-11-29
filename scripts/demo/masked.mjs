// Runs a command in a pseudo-terminal and passes its screen through, with personal details masked:
// email addresses become you@example.com, the home directory becomes ~ and the user name becomes
// user. For recording demos.
// Keys and the terminal size pass through unchanged. Usage: node scripts/demo/masked.mjs <command> [args]
import { spawnSync } from "node:child_process";
import { homedir, userInfo } from "node:os";
import * as pty from "node-pty";

const [command, ...args] = process.argv.slice(2);
if (!command) {
  process.stderr.write("usage: node scripts/demo/masked.mjs <command> [args]\n");
  process.exit(2);
}

const home = homedir();
const EMAIL = /[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gu;
// Escape sequences (CSI, OSC such as hyperlinks, and two-byte ones) are passed through: only the
// visible text between them is masked, and an address keeps its width so the row stays aligned.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching escape sequences is the point
const ESCAPE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-~])/gu;
const USER = new RegExp(`\\b${userInfo().username.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\b`, "gu");
const maskText = (text) =>
  text
    .split(home)
    .join("~")
    .replace(EMAIL, (address) => "you@example.com".padEnd(address.length))
    .replace(USER, (name) => "user".padEnd(name.length));
const mask = (output) => {
  let masked = "";
  let last = 0;
  for (const match of output.matchAll(ESCAPE)) {
    masked += maskText(output.slice(last, match.index)) + match[0].split(home).join("~");
    last = match.index + match[0].length;
  }
  return masked + maskText(output.slice(last));
};

/** Splits off an escape sequence cut short at the end, to wait for the rest of it. */
function completePart(output) {
  const start = output.lastIndexOf("\x1b");
  if (start < 0) return [output, ""];
  ESCAPE.lastIndex = 0;
  const tail = output.slice(start);
  const match = ESCAPE.exec(tail);
  return match && match.index === 0 ? [output, ""] : [output.slice(0, start), tail];
}

const child = pty.spawn(command, args, {
  name: process.env.TERM ?? "xterm-256color",
  cols: process.stdout.columns || 100,
  rows: process.stdout.rows || 30,
  cwd: process.cwd(),
  env: process.env,
});

// Output that arrives within a few milliseconds is masked together, so a detail split across two
// writes of the same frame is still caught.
let pending = "";
let timer;
let heldOnce = false;
const flush = () => {
  timer = undefined;
  const [ready, rest] = heldOnce ? [pending, ""] : completePart(pending);
  if (ready) process.stdout.write(mask(ready));
  pending = rest;
  // A cut sequence waits for one more write; with none coming, it goes out as it is.
  heldOnce = rest !== "";
  if (heldOnce) timer = setTimeout(flush, 30);
};
child.onData((data) => {
  pending += data;
  heldOnce = false;
  if (timer === undefined) timer = setTimeout(flush, 8);
});

// The program draws for a terminal with output processing off, as it sets its own: a line feed moves
// down without returning to the first column. Left on, every line feed would also return the cursor.
const stty = (args) => spawnSync("stty", args, { stdio: ["inherit", "pipe", "ignore"], encoding: "utf8" });
const saved = process.stdin.isTTY ? stty(["-g"]).stdout.trim() : "";
if (process.stdin.isTTY) process.stdin.setRawMode(true);
if (saved) stty(["-opost"]);
process.stdin.on("data", (data) => child.write(data.toString("utf8")));
process.stdout.on("resize", () => child.resize(process.stdout.columns, process.stdout.rows));
child.onExit(({ exitCode }) => {
  heldOnce = true;
  flush();
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  if (saved) stty([saved]);
  process.exit(exitCode);
});
