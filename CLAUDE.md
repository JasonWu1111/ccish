# ccish

A terminal CLI that starts another agent CLI's structured interface and renders the session in Claude Code's terminal style, keeping a command-line workflow. The supported agents are agy (Google Antigravity CLI, over ACP) and codex (OpenAI Codex CLI, over its app-server protocol); the architecture targets any agent CLI.

## Scope

Does:

- Start an agent's structured interface (ACP, Codex's app-server and the like), receive session events, and render them as a Claude Code style terminal UI.
- Handle input, permission requests, interrupts, mode and model switching, and listing and resuming sessions.

Does not:

- Call model APIs or implement agent capabilities.
- Bundle, modify or download agent programs; it uses the version installed on the user's machine.
- Read, store or forward an agent's sign-in credentials. When sign-in is needed, it tells the user to run the agent's own login command.
- Scrape or parse the output of an agent's interactive interface (PTY).
- Use Claude, Anthropic, Google, Antigravity or other trademarks as the main element of the package name, command name or interface text; the README states that this is an unofficial tool.

## Command-line contract

```
ccish <agent> [prompt] [options] [-- <agent's own arguments>]
ccish agents            List supported agents and what is installed (path, version, whether the minimum version is met)
ccish probe <agent>     Handshake only: print the capabilities and sign-in methods the agent declares, without a conversation
```

Generic options: `--resume [sessionId]` (without an id, opens the session list in the interface; prints the list when not in a terminal), `--continue`, `--model <id>`, `--add-dir <path>` (repeatable), `--cwd <path>`, `--dangerously-skip-permissions`, `-p, --print`.

- Started with a prompt: enter the interface and send that prompt right away.
- `-p, --print`: run the agent's own non-interactive mode and pass its output through, without the interface.
- Arguments after `--` are appended to the agent's launch command unchanged.
- A generic option the current agent does not support: exit and say why; never ignore it silently.
- Input starting with `/` in a session is resolved in this order, earlier first:
  1. Built-in commands handled by ccish: `/model`, `/effort` (offered when the agent exposes the ACP config categories `model`, `thought_level`; the picker shows each value's description and note, and opens at once with the notes it has while the profile's `configNotes` refreshes them), `/clear` (`session/new`; earlier messages stay on screen), `/resume` (offered when the agent can list and load sessions: the session list, or load by id; the screen switches to that session), `/add-dir` (offered when the agent supports additional directories and `session/resume`: resume the current session with the new directory list), `/rename` (offered when the driver can rename sessions through the protocol, or when the profile provides `native.rename` and the agent can list sessions: rename with the protocol's request, or in the agent's own interface opened out of sight, then check the session list; the name shows on the input box's top rule and in the terminal title, is remembered by session id and restored when that session loads; without a name, the agent's session title is used), `/copy` (copy the last reply to the clipboard), `/diff` (a `git diff HEAD` panel), `/tasks` (background commands and subagents panel), `/context` (context usage the agent reports), `/help`, `/exit`, `/quit`.
  2. Commands the agent declares through `available_commands_update`, sent to the agent unchanged; and commands a driver declares for requests of its protocol (such as Codex's `/compact` and `/review`), which the driver carries out when the message is sent.
  3. Native-interface commands in the profile's `native.commands`: ask with a confirmation dialog first; once confirmed, close the ACP process and run the agent's own interface through a pseudo-terminal on the terminal's alternate screen (`native.resumeArgs` opens the current session), typing the command once the interface has started drawing and is idle (keys typed before it sets the terminal up are lost, and a cold start can be silent for seconds; not when `native.typeCommand` is false: the confirmation then asks the user to enter it, since the agent's interface may open on dialogs of its own that a typed Enter would answer); when the agent's interface exits, reload the session and return to ccish. Not run during a turn or while a permission request is unanswered. Commands marked `print` only print a result: they run in the agent's non-interactive mode (`options.print`) in the background, with an in-progress status line and Esc to cancel, and the output shows as a local command result (tab-separated columns aligned); when the output says the command needs the interface (`native.printUnavailable`), the interface opens instead. While the interface runs, the terminal's output processing is off (`stty -opost`) and restored on return: the agent's interface draws with line feeds that do not return to the first column, and would land in the wrong columns otherwise.
  4. Anything else is reported locally as an unknown command and never sent to the agent.
- Typing `!` in an empty input enters shell mode: ccish runs the command in the user's shell (the working directory carries over between commands), shows the result, and sends it to the agent as a message. This is a command the user runs; it goes through no permission request and is not an agent capability.
- Attachments: files and directories referenced with `@path` and pasted images go with the message as ACP content blocks (the Codex driver sends images as `image` inputs with data URLs and leaves `@path` in the text for Codex to read). When the agent declares `embeddedContext`, files are embedded as `resource` (a directory as its file list; files over 256 KB or binary ones as `resource_link`); otherwise they go as `resource_link`. Images are sent only when the agent declares `image`; otherwise Ctrl+V pastes text only.
- Input sent during a turn is queued. When the session can add messages to a running turn (the profile's `extensions.steer` over ACP, or a request of the protocol, such as Codex's `turn/steer`), the first queued message joins the current turn when a running tool call finishes; if the agent declines, it stays queued and is sent after the turn as usual. Commands and shell commands always wait for the turn to end.

## Architecture

Data flow:

```
agent process ⇄ driver (protocol) → AgentEvent (normalized events) → transcript reducer → UI (Ink)
UI actions (send / interrupt / approve / switch mode …) → session controller → driver
```

| Directory | Responsibility | Constraints |
|---|---|---|
| `src/core/` | Normalized events `AgentEvent`, session state `Transcript`, capability model `Capabilities`, pure reducers | No I/O, no React, never names an agent |
| `src/drivers/<protocol>/` | One driver per protocol: protocol messages → `AgentEvent`, UI actions → protocol requests: `acp/` (ACP) and `codex/` (the Codex app-server protocol). `src/drivers/` itself holds the session interface (`types.ts`), the choice of driver by the profile's `protocol` (`index.ts`), and what drivers share: the agent process, recording, diff placement | Follows the protocol specification strictly; no per-agent branches |
| `src/agents/<id>/` | One profile per agent; the only place for agent-specific knowledge | Talks to other layers only through the profile interface |
| `src/ui/` | Ink components and theme | Reads only `Transcript` and `Capabilities` |
| `src/cli/` | Argument parsing, command routing, session controller, process lifecycle | |
| `src/integrations/warp/` | Status events when running in Warp | Only when `TERM_PROGRAM=WarpTerminal` |
| `src/integrations/terminal/` | Terminal title (OSC 0); desktop notifications (a permission request waiting, no input after a turn) | The title is written in every terminal; notifications only in iTerm2 (OSC 9) and Ghostty (OSC 777) |
| `src/index.ts`, `src/testing/index.ts`, `src/cli/launch.ts` | The library entries `ccish`, `ccish/testing` and `ccish/launch`: `run(argv, { agents })` and the profile types; replaying recorded sessions in a profile's tests; starting a command with a new enough Node.js | Public API: breaking changes need a new major version (minor while 0.x) |
| `src/testing/` | Tools for replaying fixtures in tests | Used only by tests |
| `scripts/` | `record-acp.ts` and `record-codex.ts` (record protocol sessions), `codex-home.ts` (a temporary Codex home without the user's hooks, MCP servers and instructions, for recordings and acceptance), `fixture-sanitize.ts` (scrub recordings), `capture-claude/` (measure Claude Code's interface), `e2e/` (end-to-end acceptance), `demo/` (record the README demos: `npx tsx scripts/demo/record.ts [scenario ...]`, rendered with agg; agy and ccish run behind `masked.mjs`, which hides email addresses, the home directory and the user name) | Demos use agent quota; re-record them when the interface they show changes |
| `fixtures/<agent>/` | Recorded protocol sessions for replay tests | See "Testing" |
| `docs/` | The interface style specification; acceptance reports under `acceptance/`; the README's demo GIFs under `assets/` | |
| `captures/` | Recordings and frame files from interface measurements | Not committed |

### Extending with more agents

`run(argv, { agents, version })` (from `ccish`) runs the same command with agents beyond the built-in ones; a distribution's own entry passes its profiles, and its launcher calls `launch(new URL("./cli.js", import.meta.url))` from `ccish/launch`. Each entry also has a `ccish-source` export condition pointing at the TypeScript sources, so a project linked to a checkout of this repository runs and tests against the sources without building them (`tsx --conditions=ccish-source`, TypeScript's `customConditions`, Vite's `resolve.conditions`). No tool turns it on by default, which matters: the published package has no sources, so only a linked checkout can use it. The scripts take such agents too: `scripts/record-acp.ts --agents <module> --out <dir>` (the module exports `agents`, and optionally `streamOf` by agent id to tell interleaved text streams apart), and `scripts/e2e/acceptance.ts --targets <module>` (the module exports `targets`; a target names its built command in `cli` and its report path in `report`).

### Driver interface

Every driver implements the same interface, with these semantics (the code has the exact names):

- `start(profile, options)`: start the agent process, complete the handshake and the sign-in check, and return a session.
- The session provides `events` (an async stream of `AgentEvent`), `prompt(content)`, `cancel()`, `respondPermission(requestId, optionId)`, and, per capability, `setMode`, `setModel`, `listSessions`, `loadSession`, `forkSession`, `close`, `steer` (a message joins the running turn), `answerQuestions` (answers to questions the running turn waits on), `renameSession` (a protocol request that names the session).
- Methods for unsupported capabilities are not implemented; callers check `Capabilities` first.

### Profile interface

Fill in what a new agent needs:

- `id`, `displayName`
- Detection: executable candidates, how to read the version, minimum version
- Launch: the driver (`protocol`: `acp` or `codex-app-server`), launch arguments (such as `["acp"]`), environment variables
- Option mapping: generic options → agent launch arguments or protocol fields; options that are not supported, for the error message
- Capability overrides on top of what the handshake declares. Only switch off capabilities that do not actually work, or add capabilities verified by replay tests
- Normalization hook: after the driver produces events and before the reducer, fixes the agent's protocol deviations (inconsistent field names, missing tool kinds, diffs to rebuild…); an event's `meta` carries the `_meta` of the notification and update, for the hook only
- Extension methods: the agent's private protocol extensions (`_meta` fields, methods starting with an underscore), mapped to generic operations or UI capabilities; `extensions.steer` gives the request method, parameters and acceptance check for adding a message to a running turn, and the driver implements `steer` from it
- Login hint: the command to show a user who is not signed in
- Launch arguments of the agent's own non-interactive mode, for `--print`
- Native interface (optional): arguments that open the agent's own interface on a session id, and the commands that exist only in that interface; ccish's built-in commands and commands the agent declares over ACP are not listed; `typeCommand: false` means the command is not typed in for the user; `rename(name)` gives the lines that rename the session and leave, which ccish types into that interface opened in a background pseudo-terminal (nothing it draws is shown or read) before checking the session list
- Logo (optional): `logo`, the agent's own mark, drawn at the top of the transcript in the layout of Claude Code's welcome area
- The normalization hook also receives `session_ready` (with the response's `_meta`) and can add session information such as the plan name (`subscription`)
- Config value notes (optional): each config value keeps its ACP `description` and `_meta` (`meta`, for the normalization hook), and the hook can set a `note` (text, optionally a warning) that the picker shows after the description. Data the session holds only as it was at the start (such as how busy each model is) comes fresh from `configNotes`: for one config category, the arguments of a command of the agent's executable that prints it and exits, and `parse` for its standard output; ccish runs it each time that option's picker opens, outside the session, with a 5-second limit, and keeps the earlier notes when it fails

### Normalized events

`AgentEvent` follows ACP v1 semantics and uses ACP enum values:

- Text: `agent_message_chunk`, `user_message_chunk`, `agent_thought_chunk`
- Tool calls: `tool_call` / `tool_call_update`
  - `kind`: read, edit, delete, move, search, execute, think, fetch, switch_mode, other
  - `status`: pending, in_progress, completed, failed
  - Content types: content, diff, terminal
- Plans: `plan`, entry status pending, in_progress, completed
- Permission requests: option `kind` allow_once, allow_always, reject_once, reject_always
- Questions the running turn waits on: `question_request` points at a tool call whose `summary.questions` the question card shows; the answers go back through the session (`answerQuestions`) and are kept in `summary.answers`, shown as the answer record. Questions asked at the end of a turn (no `question_request`) are answered with the next message
- Session: available commands, current mode, config options, session info, usage, subagents
- Turn end: `stopReason` end_turn, max_tokens, max_turn_requests, refusal, cancelled; plus two abnormal ends, an agent error and the process exiting

Drivers for protocols other than ACP produce the same events.

### Hard rules

- `core/` and `ui/` never import `agents/` and never check an agent id; agent differences are expressed as `Capabilities` or profile hooks.
- Capabilities = what the handshake declares + profile overrides. Declare only what actually works; the UI hides or grays out entry points for unsupported capabilities instead of failing at run time.
- Never approve a permission request automatically. Only when the user passes `--dangerously-skip-permissions` is it mapped to the agent's own equivalent flag. Every permission request can be declined.
- The mode chosen with Shift+Tab is remembered per agent and applied to new sessions (start, `/clear`, `/resume`); a mode that skips permission requests (styled as bypass) is not remembered, and choosing it forgets the remembered mode; a run started with `--dangerously-skip-permissions` does not apply the remembered mode.
- `--add-dir`: mapped to a launch argument when the profile has one; otherwise passed to the session through ACP's `additionalDirectories`, and ccish exits with an explanation if the handshake does not declare that capability.
- Every way a turn ends (normal end, interrupt, agent error, process exit) is wrapped up: unfinished tool calls are marked failed or cancelled, unanswered permission requests are withdrawn, and the interface shows why the turn ended.
- An interrupt (Esc, or Ctrl+C during a turn) is sent at once, also before the agent has sent anything for the turn; if the agent still sends output for the turn after that, it is sent once more.
- Unknown event types and fields: ignore them and write a debug log entry; never crash.
- The agent's stderr goes to a log file, not the interface; when startup fails, the last lines and troubleshooting hints are shown.
- On exit, if the session had messages, show the resume command (`ccish <agent> --resume <session id>`).
- Logs, input history (`history.jsonl`, per project directory), remembered modes and session names (`preferences.json`) and session caches live in `~/.ccish/` (the `CCISH_HOME` environment variable moves it elsewhere), never in the agent's own data directory.

## Interface style

The measured specification is the authority: `docs/style-spec.md` describes each element's structure, colors, glyphs, column positions and timing, and `src/ui/style-tokens.json` is the machine-readable form of the same values.

- `src/ui/theme.ts` takes values only from `style-tokens.json`; components never hard-code colors, glyphs, indentation, folding thresholds or animation timings.
- An element the specification does not cover: first add a scenario to `scripts/capture-claude/scenarios.ts` and measure it, add it to the specification and the tokens, then implement it.
- Interface snapshot tests assert structure against the specification (glyph positions, columns, colors by role, blank lines, folding thresholds), not character-by-character output.
- Never copy Claude Code's logo, product name or version line; "Claude" in interface text is replaced with the current agent's `displayName`.
- ACP `plan` updates render as the task list in the specification; a tool call's `kind` decides its rendering (`read` and `search` join the read-only summary, `edit` renders a diff, `execute` renders command output).

Keys match Claude Code: Enter sends, Esc interrupts, Shift+Tab switches modes, Ctrl+O expands folded content, Ctrl+C twice exits, Up and Down move within multi-line input and page through history at its edges, Ctrl+R searches history, `/` opens the command list (the agent's declared commands merged with ccish's built-in ones), `!` enters shell mode, `@` lists project files (a path starting with `/`, `~/`, `./` or `../` lists that directory, inside the project or outside it), Ctrl+V pastes an image from the clipboard. Editing keys, paste folding and cursor behavior of the input box are in `docs/style-spec.md`, "Input area". In a permission panel, number keys and Up/Down choose an option, and Esc declines.

- The input box uses the terminal's own cursor (Ink `useCursor`), so a CJK input method's candidate window follows the insertion point; the cursor is never simulated with an inverted character.
- Like Claude Code, ccish requests the kitty keyboard protocol (Ink `kittyKeyboard`, auto mode, disambiguate flag): only in terminals that support it can Option+Enter and Shift+Enter be told apart from Enter. Key handling accepts both encodings, before and after the protocol is on; in acceptance and random simulation, `CaptureSession`'s `kitty` option simulates a terminal that supports it.
- `src/ui/App.tsx` assembles the dynamic area into one text whose line count is known exactly, to place the cursor and keep the dynamic area shorter than the terminal; no rendering function returns a line wider than the width it is given.

Measuring again (after Claude Code updates, or for a new scenario):

```
pnpm capture:claude [scenario ...] [--cols 100 --rows 40]   drive the real claude and record into captures/raw/
pnpm analyze:claude                                         replay and export frame files into captures/frames/
```

Recording runs `claude` in `~/.ccish/capture-workspace` and uses a little quota. `captures/` holds local paths and account details and is never committed. Compare old and new frame files, then update the specification and the tokens, and the measurement baseline in the specification with them.

## Adding an agent

1. Find the agent's structured interface: check `<cli> --help` for an ACP subcommand or flag. Without ACP, check for another structured protocol and add a driver if needed.
2. Create `src/agents/<id>/profile.ts` with detection, launch, option mapping and the login hint, and register it in `src/agents/index.ts`.
3. Run `ccish probe <id> --record fixtures/<id>/handshake.ndjson` to confirm the handshake works, check the declared capabilities and sign-in methods, and keep the handshake fixture.
4. Record these scenarios into `fixtures/<id>/` with `npx tsx scripts/record-acp.ts <id> [scenario ...]`, or for a driver of its own a recording script that drives that driver, as `scripts/record-codex.ts` does (recordings are scrubbed automatically; the scenarios are defined in the script): plain question and answer, reading a file, editing a file, running a command, permission requests (approved once and declined once), an interrupt mid-turn, an agent error, plan updates; when the agent supports them, resuming a session and subagents.
5. Run the replay tests and interface snapshots. Where normalization is wrong, fix it in the agent's profile hooks, never in `core/`, `ui/` or the generic driver.
6. Walk through the whole flow by hand in Warp and in macOS Terminal.
7. Update the support matrix in the README: agent, minimum version, supported generic options, known limitations.

For an ACP agent that follows the specification, step 2 is declarative configuration with no hooks.

## Supported agents

### agy (Google Antigravity CLI)

- Structured interface: `agy acp` (ACP v1, stdio). Useful launch arguments include `--add-dir`, `--dangerously-skip-permissions`, `--disable-telemetry`.
- Handshake (measured on 1.5.18): loading, resuming, listing and closing sessions, image input; `_meta.antigravity.systemPrompt.append` declares that a system prompt can be appended.
- Non-interactive mode: `agy -p --output-format stream-json [--input-format stream-json]`; `--print` uses `agy -p <prompt>`.
- Sessions: `session/new` returns `modes` (default, accept-edits, auto, plan) and `configOptions` (a `model` dropdown); permission options are only `allow` (allow_once) and `deny` (reject_once); after a denial the agent ends the turn.
- Protocol deviations (handled by `src/agents/agy/normalize.ts`):
  - Tool calls carry the non-standard fields `name` and `args`, with capitalized parameter names (`Path`, `CommandLine`, `toolSummary`).
  - Plans are not sent as ACP `plan` but through the `update_steps` tool, with step states `pending`, `in_progress`, `done`.
  - Command output is in `rawOutput.output`, with headers such as `Created At` and `Command exited with code N`, and CRLF line endings.
  - The diff in a permission request is only a fragment (`Target` → `Replacement`), and the diff after completion is the whole file; `src/drivers/acp/diff-context.ts` locates both at file line numbers.
  - `session/list` ignores `cwd` and returns sessions of every directory; `AcpSession.listSessions` filters them.
  - `initialize` returns both camelCase and snake_case fields (`loadSession` and `load_session`); only the camelCase fields ACP defines are read.
  - Subagents start through the `invoke_subagent` tool (kind `other`, parameters `Role`, `Prompt`, `TypeName`); the call completes as soon as the subagent starts, and the subagent's own steps and end never pass through ACP. The profile normalizes it into a call with `summary.agent`, and the interface groups them as background agents.
  - When `run_command`'s `WaitMsBeforeAsync` runs out, the command moves to the background and the agent goes on with the turn, following up later with `schedule` (come back to check at a set time) and `manage_task` (look at background tasks); `completed` is sent only when the command ends. Core decides "background" by a generic rule (the command has not ended but the agent went on), without agy fields.
  - File links in replies are `[name](file:///absolute/path)` and may point outside the recording environment.
  - Questions to the user use the `ask_question` tool (`questions: [{ question, options: string[], is_multi_select }]`); the call stays `pending`, and the agent then sends the question and `- [n] option` lines again as text and ends the turn; the answer comes back with the next message. The profile maps it to `summary.questions` and drops that text.
  - In plan mode the plan is written as a document: `write_file` with `ArtifactMetadata` (`Summary`, `UserFacing`, `RequestFeedback`) and `Content`, written into agy's own directory (such as `implementation_plan.md`); when `RequestFeedback` is true, the turn ends for the user to review. In plan mode agy still asks permission for research commands.
  - After a denial agy may retry another way instead of ending the turn.
  - Accepts images, embedded files (`resource`) and file links (`resource_link`); when `session/load` replays history, images are not replayed and files come back as separate `resource_link` chunks (`name` is the file name).
  - No extension for adding messages to a running turn: messages sent during a turn go out after it ends.
  - A cancel that arrives before agy has sent anything for the turn ends it as `cancelled` within milliseconds. agy keeps the cancelled prompt and joins it to the next one: `session/load` replays them as one user message.
  - Session titles: `session_info_update` after the first turn (a generated title); renamed sessions also send it on `session/load`. `session/set_title` is not implemented, and `/rename` is not available in `agy -p`; renaming goes through its own interface (typing `/rename name` and `/exit` in `agy --conversation <id>`), which works while the ACP process holds the same session, and later turns keep the new name.
  - Renamed sessions have `updatedAt` `0001-01-01T00:00:00Z` in `session/list`; a time before 1970 counts as no time.
- Reference handling of these deviations is in [t3code](https://github.com/pingdotgg/t3code) under `apps/server/src/provider/acp/` (MIT; code copied from it keeps its copyright notice in a `NOTICE` file):
  - `AntigravityProtocol.ts`: tool call field normalization, tool classification, approval options
  - `AntigravityEditLocation.ts`: paths and diff reconstruction for edit tools
  - `AntigravityChildWork.ts`: subagent activity
  - `AntigravityTurnOutcome.ts`: deciding how a turn ended
  - `AntigravityAcpSupport.ts`: permission modes, model selection, prompt assembly

### codex (OpenAI Codex CLI)

- Structured interface: `codex app-server` (stdio, newline-delimited JSON-RPC whose messages leave out the `jsonrpc` field; `codex app-server generate-ts --experimental --out <dir>` writes the schema of the installed version). ccish speaks its v2 thread API through `src/drivers/codex/` and opts into `experimentalApi`, which plan mode (`collaborationMode`) needs. The protocol is Codex's own, so the driver holds what ACP leaves to profiles; the profile (`src/agents/codex/profile.ts`) holds detection, launch, options, native commands, mode styles and the logo (the `>_` mark Codex's own interface draws before its name, in its blue `#63a8f8`).
- Handshake (measured on 0.169.0): `initialize` returns only the user agent (with the version) and `codexHome`; the driver declares sessions (load, list, resume, fork), added directories, images and steering itself. Then `account/read`: `requiresOpenaiAuth` with no account means not signed in (hint: `codex login`); a provider of the user's own needs no account. `model/list` gives the models, their reasoning efforts and whether they take images. Notifications ccish has no use for, some of which name the machine, MCP servers and hooks, are opted out of in `initialize` (`optOutNotificationMethods`).
- Sessions are threads: `thread/start` (cwd), `thread/list` (by cwd, newest updated first; a session's title is its name, or else its first message), `thread/resume` with `excludeTurns`, then `thread/turns/list` (ascending, full items) for the history; the thread left is unsubscribed. `/rename` uses `thread/name/set`; Codex names no thread by itself.
- Turns: `turn/start` answers at once with the turn's id, but the turn runs only from `turn/started`, and an interrupt sent before it is refused ("no active turn"): the driver holds `turn/interrupt` until `turn/started`. A turn ends with `turn/completed` (`completed`, `interrupted` → cancelled, `failed` → the turn's error). `turn/steer` (with `expectedTurnId`) adds a message to the running turn. Settings the user changes (mode, model, effort, added directories) go with every later `turn/start`, as overrides Codex keeps for the thread.
- Modes: Codex's permission presets, `read-only` (Read Only: `on-request`, read-only sandbox; manual style), `auto` (Default: `on-request`, workspace-write sandbox; accept-edits style), `auto-review` (Approve for me: as Default, with `approvalsReviewer: "auto_review"`, so Codex's automatic reviewer answers requests for more access in the user's place; auto style), `full-access` (Full Access: `never`, no sandbox; bypass style, offered only when the thread already runs with it), and `plan` (the `plan` collaboration mode on top of the preset). Every preset sends its `approvalsReviewer` (`user` or `auto_review`), since Codex keeps the reviewer for the thread. The current mode comes from the thread's sandbox and reviewer; presets that Codex's managed policy does not allow (`configRequirements/read`: allowed approval policies, reviewers and sandbox modes) are not offered. What the automatic reviewer approves goes ahead quietly, as in Claude Code's auto mode; what it denies or does not decide in time (`item/autoApprovalReview/completed`) shows as a warning with its rationale. `--dangerously-skip-permissions` passes `-c approval_policy="never" -c sandbox_mode="danger-full-access"`; `--add-dir` adds the directory to the workspace-write sandbox's `writableRoots`.
- Items map to tool calls: `commandExecution` (the command without its `/bin/zsh -lc '…'` wrapper; commands whose parsed actions only read or search show as reads or searches; output streams in `outputDelta`), `fileChange` (each change's unified diff split into hunks placed at their line), `mcpToolCall` (`server - tool (MCP)`), `webSearch`, `imageView`, `collabAgentToolCall` (`spawnAgent` is a background agent named by its nickname or the start of its task), `subAgentActivity` (multi-agent v2: `started` is a background agent named by the last part of its path, `interacted` gives it more work, `completed` ends it); Codex reports a subagent's end twice, as an activity or collaboration state and as the subagent's own thread completing its turn, and only the first counts until it is given more work; `plan` (the proposed plan of plan mode, a document with the question whether to implement it; answering yes leaves plan mode, as Codex's own interface does), `contextCompaction` and review items. Reasoning arrives as summary or raw text deltas; both are thoughts. `turn/plan/updated` is the task list.
- Input: images go as `image` inputs with data URLs; files and directories mentioned with `@` as text inputs of their own (`<file path="…">…</file>`, a directory as its listing; large or binary files stay as the `@path` for Codex to read), which loaded history shows as attachments again. A turn interrupted before any output shows as Interrupted in loaded history, keeping its prompt apart from the next one.
- Requests to the user: command and file-change approvals (accept, accept for the session or with Codex's proposed command prefix, decline; Esc answers `cancel`, which also stops the turn), extra permissions (for the turn or the session), MCP elicitations (a confirmation without fields becomes a permission request; forms with fields, links and verifications are declined with a notice), and `item/tool/requestUserInput`, which the turn waits on: its questions show on the question card, single choice with a typed answer; Esc stops the turn. MCP tool approvals of Codex's own apps also arrive as `requestUserInput`. Codex asks questions only in plan mode.
- `/compact` (`thread/compact/start`) and `/review` (`review/start`: the uncommitted changes, or the instructions typed after it) are driver commands; other commands of Codex's own interface open `codex resume <id> --no-daemon`, without typing the command, since Codex can open on dialogs of its own (such as trusting the folder). Without `--no-daemon`, Codex's interface runs on a shared background app-server (which it may download and start), and that server keeps the thread open after the interface exits, so ccish could not load the session again ("already has an active writer"). `--print` runs `codex exec <prompt>`.
- A model of a provider in the user's config may be missing from `model/list`: it stays the current model, first in the picker, with no effort option, and images are left to Codex and the provider.
- Recording: `npx tsx scripts/record-codex.ts [scenario ...] --clean-home` drives the real driver against a temporary Codex home made by `scripts/codex-home.ts` (only the model settings and providers of the user's config), so hooks, MCP servers, plugins and personal instructions stay out of fixtures; `--disable hooks` does not stop configured hooks. `pnpm accept:codex --clean-home` runs acceptance the same way, putting the home's `config.toml` back before each scenario (Codex saves a folder trusted in its own interface there, which would change the default mode of later scenarios); `CCISH_CODEX_MODEL=<id>=<name>` names the model the acceptance picks, for a provider with models of its own.
- References: [t3code](https://github.com/pingdotgg/t3code) `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts` (permission presets and turn settings) and `packages/effect-codex-app-server`; orca `src/main/codex/app-server/`.

## Tech stack and commands

- TypeScript (strict), ESM, Node ≥ 22, pnpm.
- UI: Ink + React.
- ACP: `@agentclientprotocol/sdk`, default entry (ACP v1 stable).
- Tests: vitest; interface snapshots with ink-testing-library.
- Build: tsup, output in `dist/`; `package.json`'s `bin` declares `ccish`, pointing at the launcher `dist/ccish.js` (`src/cli/launcher.ts`, which calls `src/cli/launch.ts`). It checks the Node.js version and loads `dist/cli.js` only when `MIN_NODE_MAJOR` is met; otherwise it reruns with a newer Node.js installed on the machine. These files and `src/cli/node-version.ts` may import only Node's own modules, because older Node versions cannot even parse the dependencies' syntax.
- Linting and formatting: Biome, for code and JSON only; Markdown files are not run through a formatter.
- Language: code, comments, documentation and interface text are in English. `README.zh-CN.md` is the Chinese translation of `README.md`: changing `README.md` requires updating it.

```
pnpm dev <command> [args]    run the sources with tsx, e.g. pnpm dev probe agy
pnpm test                    replay tests and interface snapshots
pnpm typecheck
pnpm lint
pnpm build
pnpm accept:agy [scenario ...]      build, then drive ccish agy in a pseudo-terminal for end-to-end acceptance; report in docs/acceptance/agy.md
pnpm accept:codex [scenario ...] [--clean-home]   the same for ccish codex; report in docs/acceptance/codex.md
pnpm monkey [--seeds 1-8 --steps 150 --agent fake|real]   random simulation: random input drives ccish agy, checking the screen at every step
```

Releasing: one commit `chore: release <version>` on `main` sets the version in `package.json` and adds its notes to `CHANGELOG.md` under `## <version>`; pushing it is the release. `.github/workflows/release.yml` then checks, builds and publishes to npm through trusted publishing (no npm token; npm trusts that workflow file, so renaming it requires updating the trusted publisher on npmjs.com), tags `v<version>` and creates the GitHub release from the changelog section (`scripts/release-notes.ts`). A version with a hyphen goes to the `next` dist-tag. Details in CONTRIBUTING.md, "Releasing".

Before committing, run `pnpm typecheck && pnpm lint && pnpm test`. A pull request describes the behavior before and after the change, under separate headings ([CONTRIBUTING.md](CONTRIBUTING.md), `.github/pull_request_template.md`); with no change a user can see or rely on, it says "No behavior change" and why.

## Testing

- Protocol and normalization: replay `fixtures/<agent>/*.ndjson` and assert the resulting `AgentEvent` sequence and `Transcript` state. Each line is one record `{"t": milliseconds, "dir": "out" | "in", "msg": <JSON-RPC message>}`; `out` goes from client to agent, `in` from agent to client; the format is defined in `src/drivers/recording.ts`. `src/testing/replay.ts` replays a recording through the mapping of the driver the profile's `protocol` names.
- Records with `dir` `note` are annotations by the recording script (steps, stop reasons, errors) and are skipped on replay.
- Interface: rendering functions are asserted as plain-text structure and style codes; `src/testing/replay.ts` sends replays through the same event pipeline as live sessions (`src/drivers/acp/pipeline.ts`).
- End to end: `scripts/e2e/acceptance.ts` checks glyphs, column positions, colors and attributes item by item against `docs/style-spec.md` and `src/ui/style-tokens.json`, and checks real effects such as file changes; it uses agent quota.
- Random tests: `src/ui/fuzz.test.ts` generates random edit sequences, Markdown, tool output and event streams from fixed seeds and asserts invariants (no line wider than the width, cursor consistent with the line layout, no concurrent sends); set `CCISH_FUZZ_SEEDS` for more seeds. The generators are in `src/testing/random.ts`.
- End-to-end acceptance and random simulation point `CCISH_HOME` at a separate directory, so input history and logs stay out of the user's own `~/.ccish`. The image scenario in acceptance overwrites the macOS clipboard (and restores the text in it afterwards).
- Random simulation: `scripts/e2e/monkey.ts` puts `scripts/e2e/fake-agent.ts` (an ACP agent that streams random Markdown, tool calls, permission requests, plans and errors from a seed) first on PATH as `agy`, then types, edits, pastes (including image file paths), sends, runs `/` and `!` commands, `@` mentions, Ctrl+R searches and `/resume`, and resizes the terminal at random, checking at every step: no line past the right edge, no leftover input box or status line, no duplicated messages, the cursor inside the input box, no crash output; at the end, every message sent while idle appears exactly once. A failing seed reruns as is; recordings and frames are kept in `captures/monkey/`. `--agent real` uses the real agy with fewer steps and uses quota.
- When fixing an interface problem, first make the matching random test or acceptance scenario reproduce it.
- When fixing a protocol problem, first add a fixture that reproduces it.
- Scrub fixtures before committing: user paths become placeholder paths; tokens, accounts, email addresses and private code are removed. Record in a dedicated empty test directory.

## References

- ACP specification: https://agentclientprotocol.com ; agent registry: https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json
- A single-agent terminal client with TypeScript + Ink + ACP (MIT): https://github.com/fenner888/devin-tui
- Warp status event format: `crates/warp_core/src/cli_agent_protocol.rs` in the [Warp repository](https://github.com/warpdotdev/warp) (OSC 777, identifier `warp://cli-agent`). That repository is AGPL: refer to the protocol format only and never copy code; batrachianai/toad likewise is for reference only.
- agy non-interactive mode: https://antigravity.google/docs/cli/headless
