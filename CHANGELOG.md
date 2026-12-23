# Changelog

Each section is the notes of one release, as published on its [GitHub release](https://github.com/JasonWu1111/ccish/releases). The commit that sets a new version in `package.json` adds its section here: a first paragraph that sums the release up, then `### Added`, `### Changed` or `### Fixed` lists. The release workflow adds the install command and the link to the changes.

## 0.2.1

`/rename` works when agy is slow to start, and `@` finds hidden files outside git repositories.

### Fixed

- **`/rename` in `ccish agy` works on a cold start.** ccish renames an agy session by typing into agy's own interface out of sight. When agy took a few seconds to start, for example after an update or a day without use, ccish typed before agy could take input, and the result was `Could not rename the session in Antigravity.` It now waits until agy has started drawing.
- **Commands that open agy's own interface, such as `/mcp`, are typed in on a cold start too.** They were lost in the same way, leaving agy open with an empty input box.
- **`@` lists hidden files and directories outside a git repository,** such as `.agents/` and `.env`, as Claude Code does. Version control, dependency, build output and cache directories (`.git`, `node_modules`, `.venv`, `.cache` and the like) stay out of the list.
- **`@` offers files from every top-level directory of a very large folder.** Past 50,000 entries, directories late in the alphabet lost their files from the list; now the entries closest to the top are kept.

## 0.2.0

The OpenAI Codex CLI joins: `ccish codex`.

### Added

- **`ccish codex` runs the Codex CLI** through `codex app-server`, Codex's own structured interface, with the same transcript, diffs, permission prompts and keys as `ccish agy`. Sessions are Codex's threads: `--resume`, `--continue`, `/resume` with their history, `/clear`, `/rename`, `/model` and `/effort`. Shift+Tab cycles through Codex's permission presets: Read Only (manual mode), Default (accept edits), Approve for me (auto mode: Codex's automatic reviewer answers requests for more access) and Plan; Full Access shows only in a session started with `--dangerously-skip-permissions`. Command and edit approvals, questions in plan mode, messages that join the running turn, `/compact` and `/review`, `@` files, images, subagents and background commands all work; `--print` runs `codex exec`. Commands that exist only in Codex's own interface, such as `/status` and `/mcp`, open it on the current session and bring you back. Requires Codex CLI 0.169.0 or newer, signed in or set up with a model provider of your own.
- **Questions the agent's turn waits on** show on the question card while the turn runs, and the answers go back to that turn; Esc or `Chat about this` stops it. The answers show as the answer record, as for questions asked at the end of a turn.
- **For distributions:** `AgentProfile.protocol` takes `codex-app-server` besides `acp`.

## 0.1.4

Reliable clipboard image pasting on macOS, including Cmd+V in Warp.

### Fixed

- **Paste images copied from browsers, Electron apps and Finder on macOS.** Clipboard image reading now uses AppKit's `NSPasteboard` directly instead of AppleScript `the clipboard as «class PNGf»`, which failed whenever an app also placed HTML or custom web formats on the pasteboard, or only wrote TIFF, JPEG or a Finder file URL.
- **Cmd+V pastes images in terminals that emit an empty bracketed paste or Super+V.** Terminals such as Warp send an empty bracketed paste when pasting a clipboard image with no plain text; ccish now reads the clipboard image in that case, and also handles Kitty `Super+V` and uppercase `Ctrl+V`.

## 0.1.3

`@` suggestions for paths outside the project, and interrupting right after sending.

### Fixed

- **`@` lists directories outside the project.** A mention starting with `@../`, `@~/`, `@/` or `@./` lists that directory's entries, as in Claude Code: directories first, then files, names starting with what you type, hidden entries left out, the first row selected. Tab or Enter on a directory opens it and lists what is in it; on a file, it takes the path. Before, these paths showed no suggestions, though a whole path typed by hand was still attached.
- **Ctrl+C and Esc interrupt at once.** Pressed right after sending, before the agent has answered anything, they used to wait for its first output, often several seconds; the turn now stops within moments.

## 0.1.2

Model descriptions and agent notes in the `/model` picker.

### Changed

- **The `/model` picker follows Claude Code's layout.** Titles, the selection mark and the hint sit at the second column, numbers at the fourth, and names line up from the eighth; the current model's name and its ✔ are green, and the hint is italic. `/effort` uses the same picker.

### Added

- **Descriptions and notes in the picker.** When the agent describes its models, the descriptions show in a column after the names and wrap within it. A profile can add a note after each one, such as how busy a model is right now, in yellow when it is a warning. In a narrow terminal the descriptions go under the names.
- **For distributions:** `AgentProfile.configNotes` names a command of the agent's executable that prints fresh notes for one config category. ccish runs it each time that option's picker opens, outside the session, so data the session only holds as it was at its start (such as how busy each model is) stays current. The `ConfigOption`, `ConfigValue` and `ConfigValueNote` types are exported.

## 0.1.1

A fix for answering the agent's questions.

### Fixed

- **Type your answer right in the question card.** The `Type something` row is now a one-line field, as in Claude Code: select it and type, digits included, then press Enter. The terminal cursor sits in the row, so an input method's candidates follow it, and the input box's editing keys work there. In a multiple-choice question, typing ticks the row and the typed answer is sent after the ticked options. Before, characters typed on that row were dropped, and the answer went in the input box after pressing Enter.
- The question card's footer wraps in a terminal narrower than it, instead of running past the edge.

## 0.1.0

The first release: Claude Code's look and feel for Google's Antigravity CLI.

### Highlights

- A Claude Code style terminal interface for `agy`, built from measurements of the real Claude Code: the welcome area, tool calls, collapsed read summaries, inline diffs, folded command output, task lists, the status line and the end-of-turn line.
- Permission prompts with diffs; nothing is ever approved for you.
- The same keys: `/` command menu, `@` file mentions, `!` shell mode, Ctrl+R history search, Shift+Tab modes, Ctrl+O expand, Esc interrupt.
- Built-in commands: `/model`, `/effort`, `/clear`, `/resume`, `/rename`, `/add-dir`, `/copy`, `/diff`, `/tasks`, `/context`, `/help`.
- Sessions: a searchable `--resume` list, `--continue`, `/rename` synced to the agent, and the resume command on exit.
- The terminal tab title follows the session; desktop notifications in iTerm2 and Ghostty; status events in Warp; the kitty keyboard protocol for Shift/Option+Enter.
- A library API (`ccish`, `ccish/testing`, `ccish/launch`) to run ccish with more agents.

Requires Node.js 22 or newer and Antigravity CLI 1.5.18 or newer, installed and signed in.
