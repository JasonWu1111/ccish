# ccish

English | [简体中文](README.zh-CN.md)

Use other agent CLIs (such as agy, the Google Antigravity CLI) in your terminal with Claude Code's look and feel. ccish starts the agent's own structured interface (ACP) and renders the session the way Claude Code does, while you keep a command-line workflow.

An unofficial tool, not affiliated with Anthropic or Google. It calls no model APIs and never touches an agent's sign-in credentials: it uses the agents installed and signed in on your machine.

## Install

Requires Node.js 22 or newer. Started with an older Node.js, `ccish` reruns itself with a newer one installed on the machine (on PATH, or installed by Homebrew, nvm, Volta, fnm or asdf), and tells you how to install one if there is none.

```
npm install -g ccish
```

From source:

```
pnpm install
pnpm build
npm link        # provides the ccish command
```

## Usage

```
ccish <agent> [prompt] [options]   start an interactive session
ccish agents                       list supported agents and what is installed
ccish probe <agent>                handshake only: show the capabilities and sign-in methods the agent declares
```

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

Commands in a session:

- Built in: `/model`, `/effort` (open a picker, or set directly with an argument), `/clear` (start a new session; earlier messages stay on screen), `/resume` (open the list of saved sessions and load the one you pick here; or give a session id), `/rename` (rename the session in the agent's own records; the name shows on the input box's top rule and in the tab title; without a name, the agent's session title is used), `/copy` (copy the last reply to the clipboard), `/diff` (view uncommitted changes), `/tasks` (background commands and subagents), `/add-dir` (add a directory to the current session's workspace), `/context` (context usage), `/help`, `/exit`.
- Commands the agent declares (such as agy's `/goal`, `/compact`, `/plan`) go to the agent unchanged.
- Commands that exist only in the agent's own interface: those that only show information (such as agy's `/usage`, `/credits`, `/skills`) run in the background and their result shows in the session, with Esc to cancel; the others (such as `/mcp`, `/permissions`, `/rewind`) ask first, then open the agent's own interface on the terminal's alternate screen, continuing the current session, and type the command for you; leaving it (with `/exit` in agy) brings you back to ccish with the session as it was.
- Any other unknown `/` command is reported locally and never sent to the agent.

- The terminal's tab (window) title works as in Claude Code: `✳ {session title}`, with a turning mark during a turn; the title comes from the agent (agy generates one after the first turn) or from `/rename`, and is cleared on exit.

- Type `!` in an empty input to enter shell mode: the command runs in your shell (`cd` carries over to later commands), and its output is shown and given to the agent as context. Backspace or Esc in an empty input leaves shell mode.

Keys in a session:

- Enter sends; `\` + Enter, Alt+Enter or Ctrl+J inserts a newline; pasting never sends, and a paste of more than 3 lines folds into `[Pasted text #n +m lines]` and is sent in full.
- ←/→ move, Alt+←/→ move by word, Ctrl+A / Ctrl+E go to the start / end of the line; Ctrl+W and Alt+Backspace delete a word, Ctrl+K / Ctrl+U delete to the end / start of the line, Ctrl+Y pastes back what was deleted.
- Up and Down move within multi-line input and page through history from the first / last line. Input history is saved per project directory in `~/.ccish/history.jsonl` and survives exits; Ctrl+R searches the history of all projects, Ctrl+R again finds older matches, Esc or Tab takes the match.
- Type `@` and the start of a path to list files and directories in the project (in a git repository, from git's file list, without ignored files), ↓ to choose, Tab or Enter to take it; on send, the referenced file's content (a directory's file list) goes with the message, and `Read path (n lines)` is listed under it.
- Ctrl+V pastes an image from the clipboard (macOS; Linux needs `wl-paste` or `xclip`) and shows `[Image #n]` in the input; dragging an image file into the terminal sends it as an image too. When the agent does not accept images, only text is pasted.
- Esc interrupts a running turn; with input in the box, Esc twice clears it. Shift+Tab switches modes (the mode you choose is used again next time, except modes that skip permission prompts), Ctrl+O expands the most recently folded output, `/` opens the command list, Ctrl+C twice exits.
- In a permission panel, choose with number keys or Up/Down; Esc declines.
- When the agent asks a question, the input box turns into a choice card: Up/Down or number keys choose, Enter ticks an option of a multiple-choice question and Tab moves to Submit; `Type something.` lets you write your own answer, and `Chat about this` or Esc closes the card to reply freely. The answer goes to the agent as the next message.
- Messages sent during a turn queue above the status line and go out when the turn ends; Esc interrupts the turn and sends them right away, ↑ takes them back for editing, Ctrl+X Ctrl+S sends now. With an agent that accepts messages during a turn, the first queued message joins the running turn once the current tool call finishes.
- In iTerm2 and Ghostty, a desktop notification appears when a permission request has waited about 6 seconds, or 60 seconds after a turn ends without a key press.

## Support matrix

| Agent | Minimum version | Structured interface | Generic options | Known limitations |
|---|---|---|---|---|
| agy (Antigravity CLI) | 1.5.18 | `agy acp` | All | Commands run in the agent's own terminal and ccish shows only their output; subagents are shown only as they start, since their steps and end do not pass through ACP; no messages during a turn, so queued messages go out after it; resumed sessions do not replay images |

## Development

```
pnpm dev <command> [args]   run the sources with tsx
pnpm test                   replay and rendering tests
pnpm typecheck
pnpm lint
pnpm accept:agy             end-to-end acceptance (runs the real agy and uses quota)
```

Project conventions are in `CLAUDE.md`, the interface specification in `docs/style-spec.md`, and the acceptance report in `docs/acceptance/agy.md`.

## License

[MIT](LICENSE)
