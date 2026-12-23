<div align="center">

# ccish

**Claude Code's look and feel, for the agent CLIs you already use.**

Run Google's Antigravity CLI or OpenAI's Codex CLI in a terminal interface that reads and handles like Claude Code: the same transcript, the same diffs, the same permission prompts, the same keys.

[![npm](https://img.shields.io/npm/v/ccish?color=d97757&label=npm)](https://www.npmjs.com/package/ccish)
[![CI](https://img.shields.io/github/actions/workflow/status/JasonWu1111/ccish/ci.yml?branch=main&label=CI)](https://github.com/JasonWu1111/ccish/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](#requirements)

English · [简体中文](README.zh-CN.md)

<img src="docs/assets/after-ccish.gif" alt="ccish running Antigravity CLI: it reads the code, edits src/todo.js with a diff, and runs the tests" width="880">

</div>

## Why

I like the agents and models behind Google's Antigravity CLI. What I could not get used to was its terminal interface: after a long time in Claude Code, everything was slightly different, from how a tool call reads to where the diff goes and which key does what.

So ccish keeps the agent and swaps the interface. It starts `agy` through its structured interface, the [Agent Client Protocol](https://agentclientprotocol.com), and renders the session the way Claude Code does. Same agent, same models, same permissions; only the terminal you look at changes. The Codex CLI works the same way, through `codex app-server`, Codex's own structured interface.

## Before and after

The same task, the same prompt: *"The tests fail. Find the bug in src/todo.js, fix it, and run the tests again."*

<table>
  <tr>
    <th width="50%">Before: <code>agy</code></th>
    <th width="50%">After: <code>ccish agy</code></th>
  </tr>
  <tr>
    <td><a href="docs/assets/before-agy.gif"><img src="docs/assets/before-agy.gif" alt="Antigravity CLI's own interface fixing the bug"></a></td>
    <td><a href="docs/assets/after-ccish.gif"><img src="docs/assets/after-ccish.gif" alt="The same session in ccish"></a></td>
  </tr>
</table>

## Highlights

- **It looks like Claude Code, down to the column.** The welcome area, `⏺` tool calls, collapsed read summaries, inline diffs, folded command output, task lists, the `✻` status line and the end-of-turn line follow a [style specification](docs/style-spec.md) measured element by element from the real Claude Code.
- **Permission prompts you already know.** Edits ask with a diff, commands with what they will run; pick with number keys or arrows, decline with Esc. Nothing is ever approved for you.
- **The same keys.** `/` opens the command menu, `@` mentions files, `!` runs a shell command, Ctrl+R searches history, Shift+Tab switches modes, Ctrl+O expands, Esc interrupts, Ctrl+C twice exits.
- **Built-in commands**: `/model`, `/effort`, `/clear`, `/resume`, `/rename`, `/add-dir`, `/copy`, `/diff`, `/tasks`, `/context`, `/help`.
- **Sessions**: a searchable `--resume` list, `--continue`, `/rename` that renames the session in the agent's own records, and the resume command printed on exit.
- **At home in your terminal**: the tab title follows the session like Claude Code's, desktop notifications in iTerm2 and Ghostty, status events in Warp, and Shift/Option+Enter for new lines where the terminal supports the kitty keyboard protocol.
- **The agent's own commands still work.** Commands that only show information (such as agy's `/usage`) print in place; the others open agy's own interface on the alternate screen and bring you back to the same session.
- **Your agent, untouched.** ccish uses the agent installed and signed in on your machine. No API keys, no credentials, no telemetry.

### Permission prompts with diffs

<img src="docs/assets/permissions.gif" alt="Edit and command permission prompts in ccish" width="880">

### Command menu, @ mentions and shell mode

<img src="docs/assets/commands.gif" alt="The slash command menu, the model picker, file mentions and shell mode" width="880">

## Quick start

```sh
npm install -g ccish
ccish agy      # or: ccish codex
```

Prefer to keep typing `agy`? Add an alias: `alias agy='ccish agy'`. ccish itself still starts the real `agy`. The same goes for `codex`.

### Requirements

- Node.js 22 or newer. Started with an older Node.js, ccish reruns itself with a newer one installed on the machine (on PATH, or from Homebrew, nvm, Volta, fnm or asdf) and tells you how to install one if there is none.
- [Antigravity CLI](https://antigravity.google) 1.5.18 or newer, installed and signed in: run `agy` once on its own to sign in.
- Or [Codex CLI](https://github.com/openai/codex) 0.169.0 or newer, signed in with `codex login`, or set up with a model provider of your own in `~/.codex/config.toml`.

## Usage

```
ccish <agent> [prompt] [options]   start an interactive session
ccish agents                       list supported agents and what is installed
ccish probe <agent>                handshake only: show the capabilities and sign-in methods the agent declares
```

<details>
<summary><b>Options</b></summary>

| Option | Effect |
|---|---|
| `-c, --continue` | Continue the most recent session in this directory |
| `--resume [id]` | Resume a session by id; without an id, open the list of saved sessions for this directory to search and pick from (outside a terminal, print the list) |
| `--model <id>` | Choose a model the agent offers |
| `--add-dir <path>` | Let the agent use another directory (repeatable) |
| `--cwd <path>` | Working directory |
| `--dangerously-skip-permissions` | Pass the agent's own approve-everything flag |
| `-p, --print` | Run the agent's own non-interactive mode |
| `-- <args>` | Pass the remaining arguments to the agent unchanged |

</details>

<details>
<summary><b>Commands in a session</b></summary>

- Built in: `/model`, `/effort` (open a picker, or set directly with an argument), `/clear` (start a new session; earlier messages stay on screen), `/resume` (open the list of saved sessions and load the one you pick here; or give a session id), `/rename` (rename the session in the agent's own records; the name shows on the input box's top rule and in the tab title; without a name, the agent's session title is used), `/copy` (copy the last reply to the clipboard), `/diff` (view uncommitted changes), `/tasks` (background commands and subagents), `/add-dir` (add a directory to the current session's workspace), `/context` (context usage), `/help`, `/exit`.
- Commands the agent declares (such as agy's `/goal`, `/compact`, `/plan`) go to the agent unchanged; with Codex, `/compact` and `/review` (the uncommitted changes, or what you type after it) run Codex's own requests for them.
- Commands that exist only in the agent's own interface: those that only show information (such as agy's `/usage`, `/credits`, `/skills`) run in the background and their result shows in the session, with Esc to cancel; the others (such as `/mcp`, `/permissions`, `/rewind`) ask first, then open the agent's own interface on the terminal's alternate screen, continuing the current session, and type the command for you; leaving it (with `/exit` in agy) brings you back to ccish with the session as it was. Codex's own interface (for `/status`, `/mcp`, `/skills` and the like) can open on dialogs of its own, so there you type the command yourself.
- Any other unknown `/` command is reported locally and never sent to the agent.
- Type `!` in an empty input to enter shell mode: the command runs in your shell (`cd` carries over to later commands), and its output is shown and given to the agent as context. Backspace or Esc in an empty input leaves shell mode.

</details>

<details>
<summary><b>Keys</b></summary>

- Enter sends; `\` + Enter, Alt+Enter or Ctrl+J inserts a newline; pasting never sends, and a paste of more than 3 lines folds into `[Pasted text #n +m lines]` and is sent in full.
- ←/→ move, Alt+←/→ move by word, Ctrl+A / Ctrl+E go to the start / end of the line; Ctrl+W and Alt+Backspace delete a word, Ctrl+K / Ctrl+U delete to the end / start of the line, Ctrl+Y pastes back what was deleted.
- Up and Down move within multi-line input and page through history from the first / last line. Input history is saved per project directory in `~/.ccish/history.jsonl` and survives exits; Ctrl+R searches the history of all projects, Ctrl+R again finds older matches, Esc or Tab takes the match.
- Type `@` and the start of a path to list files and directories in the project (hidden ones included; in a git repository, from git's file list, without ignored files), ↓ to choose, Tab or Enter to take it; on send, the referenced file's content (a directory's file list) goes with the message, and `Read path (n lines)` is listed under it.
- A path starting with `@../`, `@~/`, `@/` or `@./` lists that directory's entries, also outside the project; Tab or Enter on a directory opens it, on a file takes it.
- Ctrl+V (or Cmd+V in terminals that pass it through, such as Warp) pastes an image from the clipboard (macOS; Linux needs `wl-paste` or `xclip`) and shows `[Image #n]` in the input; dragging an image file into the terminal sends it as an image too. When the agent does not accept images, only text is pasted.
- Esc interrupts a running turn; with input in the box, Esc twice clears it. Shift+Tab switches modes (the mode you choose is used again next time, except modes that skip permission prompts), Ctrl+O expands the most recently folded output, `/` opens the command list, Ctrl+C twice exits.
- In a permission panel, choose with number keys or Up/Down; Esc declines.
- When the agent asks a question, the input box turns into a choice card: Up/Down or number keys choose, Enter ticks an option of a multiple-choice question and Tab moves to Submit; `Type something.` lets you write your own answer, and `Chat about this` or Esc closes the card to reply freely. The answer goes to the agent as the next message, or, when the agent's turn waits for it (as Codex's does), back to that turn; Esc then stops the turn.
- Messages sent during a turn queue above the status line and go out when the turn ends; Esc interrupts the turn and sends them right away, ↑ takes them back for editing, Ctrl+X Ctrl+S sends now. With an agent that accepts messages during a turn, the first queued message joins the running turn once the current tool call finishes.
- In iTerm2 and Ghostty, a desktop notification appears when a permission request has waited about 6 seconds, or 60 seconds after a turn ends without a key press.

</details>

## Supported agents

| Agent | Minimum version | Structured interface | Generic options | Known limitations |
|---|---|---|---|---|
| agy (Antigravity CLI) | 1.5.18 | `agy acp` | All | Commands run in the agent's own terminal and ccish shows only their output; subagents are shown only as they start, since their steps and end do not pass through ACP; no messages during a turn, so queued messages go out after it; resumed sessions do not replay images |
| codex (Codex CLI) | 0.169.0 | `codex app-server` | All | Modes are Codex's permission presets (Read Only, Default, Approve for me as auto mode, Plan; Full Access only with `--dangerously-skip-permissions`); Codex asks questions only in plan mode, single choice only; commands of Codex's own interface open it without typing the command |

More agents are welcome. ccish speaks the Agent Client Protocol, so an agent that follows the specification needs little more than a profile: see [Adding an agent](CLAUDE.md#adding-an-agent). An agent with a structured protocol of its own, like Codex, gets a driver for it.

## How it works

```
your agent CLI  ⇄  ACP (or Codex's app-server protocol) over stdio  ⇄  ccish driver  →  normalized events  →  transcript  →  Claude Code style UI (Ink)
```

ccish never parses the agent's own screen. The agent reports what it does as structured events (messages, tool calls, diffs, permission requests, plans), and a small per-agent profile smooths over each agent's protocol quirks. The interface is built from measurements of Claude Code, kept in [docs/style-spec.md](docs/style-spec.md) and checked by end-to-end acceptance tests against the real agent (reports for [agy](docs/acceptance/agy.md) and [Codex](docs/acceptance/codex.md)).

## FAQ

**Is this an official tool?**
No. ccish is an independent project, not affiliated with Anthropic, Google or OpenAI.

**Does it change what the agent can do?**
No. It is the same agent with the same models, tools and permission rules; ccish only renders the session and passes your input along.

**Does it send my code or data anywhere?**
No. ccish runs locally and talks only to the agent process it starts on your machine. It has no telemetry.

## Development

```
pnpm install
pnpm dev agy                  run from source
pnpm test                     replay and rendering tests
pnpm typecheck && pnpm lint
pnpm accept:agy               end-to-end acceptance against the real agy (uses quota)
pnpm accept:codex             end-to-end acceptance against the real codex (uses quota)
```

Want to help? Start with [CONTRIBUTING.md](CONTRIBUTING.md); the detailed conventions are in [CLAUDE.md](CLAUDE.md). The demos above are recorded with `npx tsx scripts/demo/record.ts` (needs `pnpm build`, a signed-in agy and [agg](https://github.com/asciinema/agg)).

## License

[MIT](LICENSE). Claude and Claude Code are trademarks of Anthropic; Antigravity and Gemini are trademarks of Google; OpenAI and Codex are trademarks of OpenAI. They are used here only to describe what ccish works with and looks like.
