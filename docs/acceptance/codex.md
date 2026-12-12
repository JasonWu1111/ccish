# codex end-to-end acceptance report

- Date: 2026-12-12
- ccish: 740f7f8 (with uncommitted changes) (built dist/cli.js)
- codex: codex-cli 0.169.0
- Terminal: 100×40, xterm-256color, truecolor
- Result: 318/318 checks passed

Method: `pnpm accept:codex --clean-home` runs `ccish codex` in a pseudo-terminal, with a temporary agent home that keeps only the user's model settings, types each scenario's input and answers permission requests, rebuilds the character grid at every mark with `@xterm/headless`, and asserts glyphs, column positions, colors and attributes item by item against `docs/style-spec.md` and `src/ui/style-tokens.json`, along with real effects such as file changes.

## Summary

| Scenario | Covers | Passed | Time |
|---|---|---|---|
| startup | Startup, input area, mode switching, --model, command menu | 14/14 | 12s |
| slash-commands | /model picker, /model <name>, unknown command | 17/17 | 21s |
| native-handoff | Native interface command: after a confirmation, opens the agent's own interface on the current session, which stays on return | 8/8 | 33s |
| markdown | User message, assistant message and Markdown rendering, turn-end line | 16/16 | 14s |
| read | Combined summary of read-only tools | 4/4 | 14s |
| edit-approve | Edit permission panel, approval, diff | 17/17 | 23s |
| edit-reject | Rejecting an edit | 4/4 | 33s |
| bash | Running a command, folded output, Ctrl+O to expand | 5/5 | 13s |
| interrupt | Working line and interruption | 6/6 | 19s |
| interrupt-early | Ctrl+C right after sending interrupts at once, before the agent has sent anything | 3/3 | 13s |
| continue | --continue resumes the session | 3/3 | 21s |
| input-editing | Input box editing: real cursor, moving and deleting, wrapping long text, multiple lines, paste, Esc to clear (against Claude Code measurements) | 35/35 | 36s |
| shell-mode | ! enters shell mode: commands run locally, cd persists, failures are colored, the result goes to the agent | 9/9 | 22s |
| table | Tables with CJK text: natural width, wrapping in cells, records in a narrow terminal (against Claude Code's rendering of the same Markdown) | 5/5 | 37s |
| long-reply | A reply longer than a screen: the input box stays at the bottom while streaming, no duplicates in the scrollback | 5/5 | 73s |
| dev-loop | Development loop: run the tests, find the failure, change the code, run the tests again | 5/5 | 41s |
| paste-prompt | Pasting a stack trace with a question: folded placeholder, the full content is sent | 5/5 | 10s |
| queue-history | Typing while a turn runs: queued sending; ↑ through the history | 10/10 | 15s |
| resize | Resizing the terminal: the input box is redrawn at the new width, with no ghost copy | 3/3 | 11s |
| subagent | Starting subagents: shown together as a group of background agents, listed by role | 7/7 | 59s |
| background-task | Background command: Running in the background, reported separately when it ends | 6/6 | 42s |
| question | The agent asks a question: choice card, single and multiple choice, answer record | 16/16 | 20s |
| plan-review | Plan mode: the plan document shows as Markdown, carried out after confirming on the review card | 6/6 | 26s |
| mention | @ file mentions: completion menu, Tab to accept, the files and directories read are listed under the message | 14/14 | 18s |
| mention-outside | @ paths outside the project: ../, ~/ and / list that directory, Tab or Enter opens a directory and takes a file | 13/13 | 18s |
| image | Images: Ctrl+V pastes the clipboard image, a dragged-in image file, the images are listed under the message | 9/9 | 12s |
| history-search | Input history: kept after quitting, ↑ recalls the previous session's input, Ctrl+R searches | 11/11 | 30s |
| resume | Resuming a session: --resume opens the session list and loads the chosen one; /resume within a session | 11/11 | 47s |
| steering | Sending a message while a turn runs: queued first; joins the current turn after a tool call ends when the agent supports it | 6/6 | 64s |
| notify | Desktop notifications (iTerm2): while a permission request waits, when nobody types after a turn | 2/2 | 84s |
| kitty-keys | Terminals with the kitty keyboard protocol (Warp, iTerm2, Ghostty): Option+Enter and Shift+Enter start a new line, shortcuts work as usual | 14/14 | 15s |
| terminal-title | Terminal (tab) title: the agent's name, spinning during a turn, the session title, /rename synced to the agent's own records, cleared on exit | 9/9 | 29s |
| local-commands | Commands ccish handles itself: /copy, /tasks, /diff, /add-dir; on exit, a hint on how to resume | 18/18 | 29s |
| print | --print mode | 2/2 | 11s |

## Known differences from Claude Code

- The welcome area has Claude Code's layout, with the agent's own logo on the left (an agent without a logo shows only text); it does not show the account.
- The working line's token count is estimated from the characters streamed; the verbs come from ccish's own list.
- Ctrl+O appends the most recently folded output in full to the history; there is no Claude Code full-screen transcript view.
- Codex speaks its own app-server protocol rather than ACP; ccish has a driver for it, so the session reads and handles the same way.
- Modes follow Codex's permission presets: Read Only (manual mode), Default (accept edits: Codex edits the workspace and runs sandboxed commands without asking) and Plan; Full Access shows as bypass mode only in a session started with `--dangerously-skip-permissions`. Codex asks only when a command or edit needs more than its sandbox allows, so ordinary read-only commands run without a permission panel.
- Codex asks questions (`request_user_input`) only in plan mode, and only single-choice ones; the turn waits for the answer, which goes back to that turn rather than as a new message.
- A proposed plan is a document with no file name; choosing Yes, implement this plan leaves plan mode, as Codex's own interface does.
- `/compact` and `/review` run Codex's own requests for them. Commands that exist only in Codex's own interface (such as `/status`, `/mcp`, `/skills`) open it on the alternate screen after a confirmation; ccish does not type the command there, since Codex can open on dialogs of its own.
- Codex does not name sessions by itself: the session list shows a session's first message until it is renamed with `/rename`, which uses Codex's own request.
- Messages sent during a turn join it once a tool call ends (`turn/steer`).
- As in Claude Code, the thinking text is not shown; the working line shows thinking.
- Shell mode sends the command and its output to the agent as one message with `<bash-input>`, `<bash-stdout>` and `<bash-stderr>` tags, in a format ccish defines; what the agent replies to it differs from Claude Code's model.
- A single-line paste folds from 1000 characters: measured, 800 characters do not fold and 1200 do; the exact threshold was not measured.
- The input box placeholder is always `Message <agent>`; no next-message suggestion is generated as in Claude Code.
- Several queued messages are sent one by one (one turn each); Claude Code merges them into the next turn.
- Background commands have no Claude Code ↓ management panel.

## Scenarios that do not apply

- native-print (Native command that only prints a result (/usage): no interface switch, the result shows in the transcript): Codex has no command that only prints a result: its own-interface commands all open it
- plan (Task list): the model of the provider this run uses is not given Codex's update_plan tool, so no task list comes; turn/plan/updated is covered by the replay and unit tests

## startup: Startup, input area, mode switching, --model, command menu

| Check | Result | Evidence |
|---|---|---|
| Welcome area: the name Codex is bold, followed by the version | ✅ | `line 0, col 0: ⟦b⟧Codex⟦/⟧⟦fg=#999999⟧ v0.169.0⟦/⟧ → {"bold":true}` |
| Welcome area: the second row is the model (with reasoning effort and plan) | ✅ | `DeepSeek-V4-Pro with high effort` |
| Input area: a full-width rule above and below | ✅ | `line 4, col 0: ⟦fg=#888888⟧────────────────────────────────────────────────────────────────────────────────────────────────────⟦/⟧ \| line 6, col 0: ⟦fg=#888888⟧───────────────────────────────────────────────────────────` |
| Input area rule color rule.input | ✅ | `line 4, col 0: ⟦fg=#888888⟧────────────────────────────────────────────────────────────────────────────────────────────────────⟦/⟧ → {"fg":"#888888"}` |
| Prompt ❯ at column 0 | ✅ | `line 5, col 0: ❯ ⟦dim⟧Message Codex⟦/⟧` |
| Placeholder text is dim when the input is empty | ✅ | `line 5, col 2: ❯ ⟦dim⟧Message Codex⟦/⟧ → {"dim":true}` |
| Footer shows manual mode at column 2 | ✅ | `  ⏸ manual mode on (shift+tab to cycle)                                      DeepSeek-V4-Pro · High` |
| Manual mode label color mode.manual | ✅ | `line 7, col 2:   ⟦fg=#999999⟧⏸ manual mode on (shift+tab to cycle)                                      DeepSeek-V4-Pro · High⟦/⟧ → {"fg":"#999999"}` |
| --model takes effect: the footer shows DeepSeek-V4-Pro | ✅ | `  ⏸ manual mode on (shift+tab to cycle)                                      DeepSeek-V4-Pro · High` |
| Shift+Tab press 1: ⏵⏵ accept edits on uses #af87ff | ✅ | `line 7, col 2:   ⟦fg=#af87ff⟧⏵⏵ accept edits on⟦/⟧⟦fg=#999999⟧ (shift+tab to cycle)                                    DeepSeek-V4-Pro · High⟦/⟧ → {"fg":"#af87ff"}` |
| Shift+Tab press 2: ⏸ plan mode on uses #48968c | ✅ | `line 7, col 2:   ⟦fg=#48968c⟧⏸ plan mode on⟦/⟧⟦fg=#999999⟧ (shift+tab to cycle)                                        DeepSeek-V4-Pro · High⟦/⟧ → {"fg":"#48968c"}` |
| Shift+Tab press 3: ⏸ manual mode on uses #999999 | ✅ | `line 7, col 2:   ⟦fg=#999999⟧⏸ manual mode on (shift+tab to cycle)                                      DeepSeek-V4-Pro · High⟦/⟧ → {"fg":"#999999"}` |
| Command menu selected row accent.interactive | ✅ | `line 7, col 2:   ⟦fg=#b1b9f9⟧❯ /model       Switch the model for this session⟦/⟧ → {"fg":"#b1b9f9"}` |
| Command menu other rows text.secondary | ✅ | `line 8, col 0:   ⟦fg=#999999⟧  /effort      Set the reasoning effort⟦/⟧ → {"fg":"#999999"}` |

## slash-commands: /model picker, /model <name>, unknown command

| Check | Result | Evidence |
|---|---|---|
| Command menu lists the built-in /model | ✅ | `line 7, col 2:   ⟦fg=#b1b9f9⟧❯ /model       Switch the model for this session⟦/⟧` |
| Model picker title at column 2 is bold accent.interactive | ✅ | `line 5, col 2:   ⟦fg=#b1b9f9 b⟧Select model⟦/⟧ → {"fg":"#b1b9f9","bold":true}` |
| Model picker marks the current model with a status.success ✔ | ✅ | `line 8, col 23:   ⟦fg=#b1b9f9⟧❯⟦/⟧ ⟦fg=#999999⟧1.  ⟦/⟧⟦fg=#4eba65⟧DeepSeek-Flash ✔⟦/⟧  ⟦fg=#999999⟧Latest frontier agentic coding model with image input.⟦/⟧ → {"fg":"#4eba65"}` |
| Model picker selection ❯ at column 2 is accent.interactive | ✅ | `line 8, col 2:   ⟦fg=#b1b9f9⟧❯⟦/⟧ ⟦fg=#999999⟧1.  ⟦/⟧⟦fg=#4eba65⟧DeepSeek-Flash ✔⟦/⟧  ⟦fg=#999999⟧Latest frontier agentic coding model with image input.⟦/⟧ → {"fg":"#b1b9f9"}` |
| Model picker names start at column 8 | ✅ | `line 8, col 8:   ⟦fg=#b1b9f9⟧❯⟦/⟧ ⟦fg=#999999⟧1.  ⟦/⟧⟦fg=#4eba65⟧DeepSeek-Flash ✔⟦/⟧  ⟦fg=#999999⟧Latest frontier agentic coding model with image input.⟦/⟧` |
| Model picker hint at column 2 is italic text.secondary | ✅ | `line 11, col 2:   ⟦fg=#999999 i⟧Enter to confirm · Esc to cancel⟦/⟧ → {"fg":"#999999","italic":true}` |
| After choosing, the /model command is echoed | ✅ | `line 4, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧/model⟦/⟧⟦bg=#373737⟧                                                                                        ` |
| After choosing, Set model to … shows under the connector | ✅ | `line 5, col 2: ⟦fg=#999999⟧  ⎿  ⟦/⟧Set model to DeepSeek-V4-Pro` |
| The footer shows the new model on the right | ✅ | `DeepSeek-V4-Pro \|   ⏸ manual mode on (shift+tab to cycle)                                      DeepSeek-V4-Pro · High` |
| Unknown command shows as an error status.rejected | ✅ | `line 8, col 5: ⟦fg=#999999⟧  ⎿  ⟦/⟧⟦fg=#ff6b80⟧Unknown command: /nope⟦/⟧ → {"fg":"#ff6b80"}` |
| Unknown command is not sent to the agent | ✅ | `no turn started` |
| /model <name> switches directly | ✅ | `  ⏸ manual mode on (shift+tab to cycle)                                      DeepSeek-V4-Pro · High` |
| /effort opens the reasoning effort picker | ✅ | `effort picker` |
| After choosing in /effort, the footer shows the new reasoning effort | ✅ | `  ⏸ manual mode on (shift+tab to cycle)                                       DeepSeek-V4-Pro · Max` |
| /context shows the context usage | ✅ | `line 17, col 19: ⟦fg=#999999⟧  ⎿  ⟦/⟧The agent has not reported context usage yet.` |
| /help lists commands, native commands and keys | ✅ | `line 35, col 0:      Opened in Codex's own interface, then back here when it exits:` |
| /clear starts a new session | ✅ | `line 45, col 5: ⟦fg=#999999⟧  ⎿  ⟦/⟧Started a new session · earlier messages stay above` |

## native-handoff: Native interface command: after a confirmation, opens the agent's own interface on the current session, which stays on return

| Check | Result | Evidence |
|---|---|---|
| Confirms before opening codex's interface (title in status.warning) | ✅ | `line 11, col 2:   ⟦fg=#ffc107 b⟧Open Codex's own interface?⟦/⟧ → {"fg":"#ffc107","bold":true}` |
| The confirmation asks the user to enter /status in codex's interface | ✅ | `line 14, col 10:   /status there, then /exit to come back here.` |
| Opened codex's own interface on this session | ✅ | `line 5, col 22: ⟦fg=#eeeeee bg=#444444 b dim⟧› ⟦/⟧⟦fg=#eeeeee bg=#444444⟧Remember this word: driftwood. Reply only with "OK".⟦/⟧⟦bg=#444444⟧                                    ` |
| ccish did not type the command for the user | ✅ | `not found` |
| On return, the welcome area shows again | ✅ | `line 0, col 0: ⟦b⟧Codex⟦/⟧⟦fg=#999999⟧ v0.169.0⟦/⟧` |
| On return, the session's history shows | ✅ | `line 6, col 0: ⟦fg=#ffffff⟧⏺⟦/⟧ OK` |
| /status was not sent to the model as a message | ✅ | `not found` |
| On return, the session keeps its context | ✅ | `line 10, col 0: ⟦fg=#ffffff⟧⏺⟦/⟧ driftwood` |

## markdown: User message, assistant message and Markdown rendering, turn-end line

| Check | Result | Evidence |
|---|---|---|
| User message starts with ❯ | ✅ | `line 4, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧Do not call any tools. Reply directly in Markdown with: a level-2 heading; a paragraph containing ⟦/⟧` |
| User message background userMessage.bg | ✅ | `line 4, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧Do not call any tools. Reply directly in Markdown with: a level-2 heading; a paragraph containing ⟦/⟧ → {"fg":"#999999","bg":"#373737"}` |
| User message ❯ color userMessage.prompt | ✅ | `line 4, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧Do not call any tools. Reply directly in Markdown with: a level-2 heading; a paragraph containing ⟦/⟧ → {"fg":"#999999","bg":"#373737"}` |
| User message text color userMessage.text | ✅ | `line 4, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧Do not call any tools. Reply directly in Markdown with: a level-2 heading; a paragraph containing ⟦/⟧ → {"fg":"#ffffff","bg":"#373737"}` |
| User message background reaches the last column | ✅ | `line 4, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧Do not call any tools. Reply directly in Markdown with: a level-2 heading; a paragraph containing ⟦/⟧ → {"fg":"#ffffff","bg":"#373737"}` |
| Assistant message ⏺ at column 0, text from column 2 | ✅ | `line 8, col 0: ⟦fg=#ffffff⟧⏺⟦/⟧ ⟦b⟧Markdown Demo⟦/⟧` |
| Assistant message dot text.primary | ✅ | `line 8, col 0: ⟦fg=#ffffff⟧⏺⟦/⟧ ⟦b⟧Markdown Demo⟦/⟧ → {"fg":"#ffffff"}` |
| One blank line between blocks | ✅ | `line 8, col 0: ⟦fg=#ffffff⟧⏺⟦/⟧ ⟦b⟧Markdown Demo⟦/⟧` |
| Inline code uses markdown.inlineCode | ✅ | `inline code, inline code` |
| Tables use box-drawing lines, with a separator between data rows | ✅ | `line 16, col 0:   ┌───────┬───────┐; separators=2` |
| Quote bar is dim | ✅ | `line 29, col 0:   ⟦dim⟧▎⟦/⟧ ⟦i⟧Clear communication makes collaboration easier.⟦/⟧ → {"dim":true}` |
| Quote text is italic | ✅ | `line 29, col 0:   ⟦dim⟧▎⟦/⟧ ⟦i⟧Clear communication makes collaboration easier.⟦/⟧ → {"italic":true}` |
| Code blocks are highlighted with the ANSI palette | ✅ | `palette colors present` |
| Markdown headings show no # | ✅ | `no heading markers` |
| Turn-end line format ✻ <verb> for Ns · done h:mm AM | ✅ | `line 31, col 0: ⟦fg=#999999⟧✻ Polished for 3s · done 9:58 AM⟦/⟧` |
| Turn-end line color text.secondary | ✅ | `line 31, col 0: ⟦fg=#999999⟧✻ Polished for 3s · done 9:58 AM⟦/⟧ → {"fg":"#999999"}` |

## read: Combined summary of read-only tools

| Check | Result | Evidence |
|---|---|---|
| File reads combine into a one-row summary at column 2 | ✅ | `line 9, col 2:   ⟦fg=#999999⟧Read ⟦/⟧⟦fg=#999999 b⟧2⟦/⟧⟦fg=#999999⟧ files (ctrl+o to expand)⟦/⟧` |
| Summary text text.secondary | ✅ | `line 9, col 2:   ⟦fg=#999999⟧Read ⟦/⟧⟦fg=#999999 b⟧2⟦/⟧⟦fg=#999999⟧ files (ctrl+o to expand)⟦/⟧ → {"fg":"#999999"}` |
| The count in the summary is bold | ✅ | `line 9, col 2:   ⟦fg=#999999⟧Read ⟦/⟧⟦fg=#999999 b⟧2⟦/⟧⟦fg=#999999⟧ files (ctrl+o to expand)⟦/⟧ → {"fg":"#999999","bold":true}` |
| No separate Read tool row | ✅ | `no ⏺ Read( rows` |

## edit-approve: Edit permission panel, approval, diff

| Check | Result | Evidence |
|---|---|---|
| The file was changed as asked | ✅ | `src/app.ts contains sub` |
| Tool dot while awaiting approval text.secondary | ✅ | `line 9, col 0: ⟦fg=#999999⟧⏺⟦/⟧ ⟦b⟧Update⟦/⟧(src/app.ts) → {"fg":"#999999"}` |
| Result row while awaiting approval is Waiting… | ✅ | `line 10, col 2: ⟦fg=#999999⟧  ⎿  Waiting…⟦/⟧` |
| Permission panel top rule accent.interactive | ✅ | `line 12, col 0: ⟦fg=#b1b9f9⟧────────────────────────────────────────────────────────────────────────────────────────────────────⟦/⟧ → {"fg":"#b1b9f9"}` |
| Permission panel title Edit file is bold | ✅ | `line 13, col 0:  ⟦fg=#b1b9f9 b⟧Edit file⟦/⟧ → {"fg":"#b1b9f9","bold":true}` |
| A dashed rule above and below the preview | ✅ | `2 dashed rules` |
| Dashed rule color rule.dashed | ✅ | `line 15, col 0: ⟦fg=#505050⟧╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌⟦/⟧ → {"fg":"#505050"}` |
| Added line background in the preview diff.added.bg | ✅ | `line 17, col 0: ⟦fg=#50c850 bg=#022800⟧ 5 +⟦/⟧⟦fg=#f92672 bg=#022800⟧export⟦/⟧⟦fg=#f8f8f2 bg=#022800⟧ ⟦/⟧⟦fg=#66d9ef bg=#022800⟧function⟦/⟧⟦fg=#f8f8f2 bg=#022800⟧ ⟦/⟧⟦fg=#a6e22 → {"fg":"#50c850","bg":"#022800"}` |
| Added line marker in the preview diff.added.gutter | ✅ | `line 17, col 0: ⟦fg=#50c850 bg=#022800⟧ 5 +⟦/⟧⟦fg=#f92672 bg=#022800⟧export⟦/⟧⟦fg=#f8f8f2 bg=#022800⟧ ⟦/⟧⟦fg=#66d9ef bg=#022800⟧function⟦/⟧⟦fg=#f8f8f2 bg=#022800⟧ ⟦/⟧⟦fg=#a6e22 → {"fg":"#50c850","bg":"#022800"}` |
| Question text | ✅ | `line 23, col 0:  Do you want to make this edit to ⟦b⟧app.ts⟦/⟧?` |
| Selected option accent.interactive | ✅ | `line 24, col 0:  ⟦fg=#b1b9f9⟧❯⟦/⟧ ⟦fg=#999999⟧1.⟦/⟧ ⟦fg=#b1b9f9⟧Yes⟦/⟧ → {"fg":"#b1b9f9"}` |
| Bottom hint Esc to cancel | ✅ | `Esc to cancel` |
| Tool dot after approval status.success | ✅ | `line 9, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧Update⟦/⟧(src/app.ts) → {"fg":"#4eba65"}` |
| Tool name Update is bold | ✅ | `line 9, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧Update⟦/⟧(src/app.ts) → {"bold":true}` |
| Result row ⎿ Added N lines follows the connector | ✅ | `line 10, col 2: ⟦fg=#999999⟧  ⎿  ⟦/⟧Added ⟦b⟧4⟦/⟧ lines` |
| Result diff rows are indented 5 columns | ✅ | `line 12, col 0:      ⟦fg=#50c850 bg=#022800⟧ 5 +⟦/⟧⟦fg=#f92672 bg=#022800⟧export⟦/⟧⟦fg=#f8f8f2 bg=#022800⟧ ⟦/⟧⟦fg=#66d9ef bg=#022800⟧function⟦/⟧⟦fg=#f8f8f2 bg=#022800⟧ ⟦/⟧⟦fg=#` |
| Diff line-number width = digits of the largest line number + 1 | ✅ | `line 12, col 0:      ⟦fg=#50c850 bg=#022800⟧ 5 +⟦/⟧⟦fg=#f92672 bg=#022800⟧export⟦/⟧⟦fg=#f8f8f2 bg=#022800⟧ ⟦/⟧⟦fg=#66d9ef bg=#022800⟧function⟦/⟧⟦fg=#f8f8f2 bg=#022800⟧ ⟦/⟧⟦fg=#` |

## edit-reject: Rejecting an edit

| Check | Result | Evidence |
|---|---|---|
| The file is unchanged after the rejection | ✅ | `src/app.ts unchanged` |
| A permission panel appeared | ✅ | `permission-0 frame` |
| Rejected tool dot status.rejected | ✅ | `line 8, col 0: ⟦fg=#ff6b80⟧⏺⟦/⟧ ⟦b⟧Update⟦/⟧(src/app.ts) → {"fg":"#ff6b80"}` |
| Rejected result row | ✅ | `line 9, col 2: ⟦fg=#999999⟧  ⎿  Rejected update to ⟦/⟧⟦fg=#999999 b⟧src/app.ts⟦/⟧` |

## bash: Running a command, folded output, Ctrl+O to expand

| Check | Result | Evidence |
|---|---|---|
| Command tool dot status.success | ✅ | `line 6, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧Bash⟦/⟧(seq 1 60) → {"fg":"#4eba65"}` |
| The first output line follows the connector | ✅ | `line 7, col 2: ⟦fg=#999999⟧  ⎿  ⟦/⟧1` |
| Only the first 3 output lines show, the rest is folded | ✅ | `line 10, col 0:      ⟦dim⟧… +57 lines (ctrl+o to expand)⟦/⟧` |
| Fold hint is dim | ✅ | `line 10, col 0:      ⟦dim⟧… +57 lines (ctrl+o to expand)⟦/⟧ → {"dim":true}` |
| Ctrl+O expands the full output | ✅ | `line 76, col 0:      60` |

## interrupt: Working line and interruption

| Check | Result | Evidence |
|---|---|---|
| Working line format <frame> <verb>… (Ns …) | ✅ | `line 6, col 0: ⟦fg=#d77757⟧· ⟦/⟧⟦fg=#eb9f7f⟧Th⟦/⟧⟦fg=#d77757⟧inking… ⟦/⟧⟦fg=#999999⟧(1s)⟦/⟧` |
| Working line symbol accent.brand | ✅ | `line 6, col 0: ⟦fg=#d77757⟧· ⟦/⟧⟦fg=#eb9f7f⟧Th⟦/⟧⟦fg=#d77757⟧inking… ⟦/⟧⟦fg=#999999⟧(1s)⟦/⟧ → {"fg":"#d77757"}` |
| The working line's verb has a shimmer accent.brandShimmer | ✅ | `line 6, col 0: ⟦fg=#d77757⟧· ⟦/⟧⟦fg=#eb9f7f⟧Th⟦/⟧⟦fg=#d77757⟧inking… ⟦/⟧⟦fg=#999999⟧(1s)⟦/⟧` |
| Footer hint esc to interrupt | ✅ | `line 11, col 42:   ⟦fg=#999999⟧⏸ manual mode on (shift+tab to cycle) · esc to interrupt                    DeepSeek-Flash · High⟦/⟧` |
| After Esc, the interruption row shows | ✅ | `line 6, col 2: ⟦fg=#999999⟧  ⎿  Interrupted · What should Codex do instead?⟦/⟧` |
| Interruption row color text.secondary | ✅ | `line 6, col 2: ⟦fg=#999999⟧  ⎿  Interrupted · What should Codex do instead?⟦/⟧ → {"fg":"#999999"}` |

## interrupt-early: Ctrl+C right after sending interrupts at once, before the agent has sent anything

| Check | Result | Evidence |
|---|---|---|
| The interruption row shows within 1 s of Ctrl+C (Claude Code: under 0.1 s) | ✅ | `252 ms` |
| The input box is back to idle, without esc to interrupt | ✅ | `footer=  ⏸ manual mode on (shift+tab to cycle)           ` |
| The next message gets its reply | ✅ | `line 10, col 0: ⟦fg=#ffffff⟧⏺⟦/⟧ OK` |

## continue: --continue resumes the session

| Check | Result | Evidence |
|---|---|---|
| The resumed session shows the earlier user message | ✅ | `line 4, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧Remember this word: narwhal. Reply only with "OK".⟦/⟧⟦bg=#373737⟧                                            ` |
| The resumed session shows the earlier assistant reply | ✅ | `line 6, col 0: ⟦fg=#ffffff⟧⏺⟦/⟧ OK` |
| The resumed session keeps its context | ✅ | `line 10, col 0: ⟦fg=#ffffff⟧⏺⟦/⟧ narwhal` |

## input-editing: Input box editing: real cursor, moving and deleting, wrapping long text, multiple lines, paste, Esc to clear (against Claude Code measurements)

| Check | Result | Evidence |
|---|---|---|
| Typed text shows in the input box | ✅ | `["❯ fix the parser bug"]` |
| The cursor is the real terminal cursor, at the end of the text (column 20) | ✅ | `cursor: line 5, col 20, visible; expected line 5, col 20; box ["❯ fix the parser bug"]` |
| After ← 6 times the cursor is at column 14 | ✅ | `cursor: line 5, col 14, visible; expected line 5, col 14; box ["❯ fix the parser bug"]` |
| Text is inserted at the cursor | ✅ | `["❯ fix the parsnasty er bug"]` |
| The cursor follows the insertion (column 20) | ✅ | `cursor: line 5, col 20, visible; expected line 5, col 20; box ["❯ fix the parsnasty er bug"]` |
| Ctrl+A goes to the line start (column 2) | ✅ | `cursor: line 5, col 2, visible; expected line 5, col 2; box ["❯ fix the parsnasty er bug"]` |
| Ctrl+E goes to the line end (column 26) | ✅ | `cursor: line 5, col 26, visible; expected line 5, col 26; box ["❯ fix the parsnasty er bug"]` |
| Alt+← twice moves left by words (column 20) | ✅ | `cursor: line 5, col 20, visible; expected line 5, col 20; box ["❯ fix the parsnasty er bug"]` |
| Alt+→ moves right by a word (column 22) | ✅ | `cursor: line 5, col 22, visible; expected line 5, col 22; box ["❯ fix the parsnasty er bug"]` |
| Ctrl+W deletes the word before the cursor | ✅ | `["❯ fix the parsnasty  bug"]` |
| Delete deletes the character after the cursor | ✅ | `["❯ fix the parsnasty bug"]` |
| Ctrl+K deletes to the line end | ✅ | `["❯ fix the parsnasty"]` |
| Ctrl+U clears to the line start and hints ctrl+y to paste deleted text | ✅ | `  ⏸ manual mode on (shift+tab to cycle)                                ctrl+y to paste deleted text` |
| Ctrl+Y pastes the deleted text back | ✅ | `["❯ fix the parsnasty"]` |
| Long mixed CJK text wraps by words with continuation rows indented 2 columns (same breaks as Claude Code) | ✅ | `["❯ 帮我排查一下 src/parser/tokenizer.ts 里的 nextToken 函数：当输入以 UTF-8 BOM 开头时会把第一个","  token 识别成 identifier，导致后面的 JSON.parse 报错 Unexpected token，顺便补一个回归测试"]` |
| The cursor at the end of the long text is on the second row, column 90 | ✅ | `cursor: line 6, col 90, visible; expected line 6, col 90; box ["❯ 帮我排查一下 src/parser/tokenizer.ts 里的 nextToken 函数：当输入以 UTF-8 BOM 开头时会把第一个","  token 识别成 identifier，导致后面的 JSON.parse 报错 Unexpected token，顺便补一个回归测试"]` |
| ↑ moves between wrapped rows and keeps the column (first row, column 89) | ✅ | `cursor: line 5, col 89, visible; expected line 5, col 89; box ["❯ 帮我排查一下 src/parser/tokenizer.ts 里的 nextToken 函数：当输入以 UTF-8 BOM 开头时会把第一个","  token 识别成 identifier，导致后面的 JSON.parse 报错 Unexpected token，顺便补一个回归测试"]` |
| ↓ returns to the original column on the second row (column 90) | ✅ | `cursor: line 6, col 90, visible; expected line 6, col 90; box ["❯ 帮我排查一下 src/parser/tokenizer.ts 里的 nextToken 函数：当输入以 UTF-8 BOM 开头时会把第一个","  token 识别成 identifier，导致后面的 JSON.parse 报错 Unexpected token，顺便补一个回归测试"]` |
| \ + Enter at the line end starts a new line without sending | ✅ | `["❯ first line",""]` |
| After the new line the cursor is at the start of the new row | ✅ | `cursor: line 6, col 2, visible; expected line 6, col 2; box ["❯ first line",""]` |
| Alt+Enter starts a new line | ✅ | `["❯ first line","  second line","  third"]` |
| In multi-line input ↑ moves to the same column on the previous line | ✅ | `cursor: line 6, col 7, visible; expected line 6, col 7; box ["❯ first line","  second line","  third"]` |
| ↑ again goes to the first line | ✅ | `cursor: line 5, col 7, visible; expected line 5, col 7; box ["❯ first line","  second line","  third"]` |
| A 3-line paste is inserted as is | ✅ | `["❯ line a","  line b","  line c"]` |
| A 30-line paste folds into a placeholder | ✅ | `["❯ [Pasted text #1 +29 lines]"]` |
| With a folded paste the footer hints paste again to expand | ✅ | `  paste again to expand                                                       DeepSeek-Flash · High` |
| CJK characters count as wide: after ← 3 times at column 20 | ✅ | `cursor: line 5, col 20, visible; expected line 5, col 20; box ["❯ 修复解析器里的空指针问题"]` |
| Backspace deletes the CJK character before the cursor | ✅ | `["❯ 修复解析器里的空针问题"]` |
| After the deletion the cursor is at column 18 | ✅ | `cursor: line 5, col 18, visible; expected line 5, col 18; box ["❯ 修复解析器里的空针问题"]` |
| The first Esc only hints esc again to clear | ✅ | `  ⏸ manual mode on (shift+tab to cycle)                                          esc again to clear` |
| The second Esc clears the input | ✅ | `["❯ Message Codex"]` |
| Typing ! in empty input enters shell mode: input box rule mode.shell | ✅ | `line 4, col 0: ⟦fg=#fd5db1⟧────────────────────────────────────────────────────────────────────────────────────────────────────⟦/⟧ → {"fg":"#fd5db1"}` |
| Shell mode prompt ! uses mode.shell | ✅ | `line 5, col 0: ⟦fg=#fd5db1⟧! ⟦/⟧⟦dim⟧Message Codex⟦/⟧ → {"fg":"#fd5db1"}` |
| Shell mode footer shows ! for shell mode | ✅ | `  ! for shell mode                                                            DeepSeek-Flash · High` |
| Backspace in empty input leaves shell mode | ✅ | `["❯ Message Codex"]` |

## shell-mode: ! enters shell mode: commands run locally, cd persists, failures are colored, the result goes to the agent

| Check | Result | Evidence |
|---|---|---|
| The command row starts with ! at column 0 | ✅ | `line 4, col 0: ⟦fg=#fd5db1 bg=#413c41⟧! ⟦/⟧⟦fg=#ffffff bg=#413c41⟧ls⟦/⟧⟦bg=#413c41⟧                                                                                            ` |
| Command row ! uses mode.shell | ✅ | `line 4, col 0: ⟦fg=#fd5db1 bg=#413c41⟧! ⟦/⟧⟦fg=#ffffff bg=#413c41⟧ls⟦/⟧⟦bg=#413c41⟧                                                                                             → {"fg":"#fd5db1","bg":"#413c41"}` |
| Command row background shellMessage.bg reaches the last column | ✅ | `line 4, col 0: ⟦fg=#fd5db1 bg=#413c41⟧! ⟦/⟧⟦fg=#ffffff bg=#413c41⟧ls⟦/⟧⟦bg=#413c41⟧                                                                                             → {"bg":"#413c41"}` |
| Command output follows the connector (column 5) | ✅ | `line 5, col 2: ⟦fg=#999999⟧  ⎿  ⟦/⟧README.md` |
| The agent receives the command result and replies | ✅ | `⏺ reply after the command` |
| Output of a non-zero exit uses status.rejected | ✅ | `line 18, col 2: ⟦fg=#999999⟧  ⎿  ⟦/⟧⟦fg=#ff6b80⟧out⟦/⟧ → {"fg":"#ff6b80"}` |
| cd stays in effect for later commands | ✅ | `line 37, col 2: ⟦fg=#999999⟧  ⎿  ⟦/⟧~/.ccish/capture-workspace/src` |
| ↑ recalls the previous shell command and returns to shell mode | ✅ | `["! pwd"]` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |

## table: Tables with CJK text: natural width, wrapping in cells, records in a narrow terminal (against Claude Code's rendering of the same Markdown)

| Check | Result | Evidence |
|---|---|---|
| 100 columns: link, two tables, task list and nested numbering match Claude Code row by row | ✅ | `25 lines identical` |
| 50 columns: the table that does not fit becomes records, the other wraps within cells, matching Claude Code row by row | ✅ | `34 lines identical` |
| Table headers are not bold | ✅ | `line 34, col 0:   │   名称    │                                  说明                                   │  状态  │` |
| Field names are bold in records | ✅ | `line 40, col 0:   ⟦b⟧名称:⟦/⟧ tokenizer → {"bold":true}` |
| The link address is underlined | ✅ | `line 7, col 19: ⟦bg=#373737⟧  ⟦/⟧⟦fg=#ffffff bg=#373737⟧普通段落里的链接 (⟦/⟧⟦fg=#ffffff bg=#373737 u⟧https://example.com/docs⟦/⟧⟦fg=#ffffff bg=#373737⟧)和~~删除线~~。⟦/⟧⟦bg=#373737⟧        → {"fg":"#ffffff","bg":"#373737","underline` |

## long-reply: A reply longer than a screen: the input box stays at the bottom while streaming, no duplicates in the scrollback

| Check | Result | Evidence |
|---|---|---|
| All 120 lines appear | ✅ | `1..120 present` |
| Each line appears once (no duplicates in the scrollback) | ✅ | `no repeats` |
| The user message appears once | ✅ | `1 copies` |
| The input box and footer stay at the bottom of the screen while streaming | ✅ | `8/8 frames` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |

## dev-loop: Development loop: run the tests, find the failure, change the code, run the tests again

| Check | Result | Evidence |
|---|---|---|
| Commands show as ⏺ Bash(…), at least twice | ✅ | `line 10, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧Bash⟦/⟧(pwd && rg --files -g 'package.json' -g 'src/tokenizer.js' -g '*test*' -g '"'!node_modules'…) \| line 16, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧Bash⟦/⟧(git status --short) \| line 22, col ` |
| The code change is in the transcript: an edit call with a diff, or a command that changes the file | ✅ | `line 35, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧Update⟦/⟧(src/tokenizer.js)` |
| Permission requests appear one at a time and are approved | ✅ | `1 permission prompts` |
| The tests pass after the fix (node --test run again in the workspace) | ✅ | `` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |

## paste-prompt: Pasting a stack trace with a question: folded placeholder, the full content is sent

| Check | Result | Evidence |
|---|---|---|
| The input box shows the folded placeholder | ✅ | `["❯ [Pasted text #1 +11 lines] What is the most likely cause of this error? Answer in one sentence","  and do not call any tools."]` |
| The sent user message has the first line of the full stack | ✅ | `line 4, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧TypeError: Cannot read properties of undefined (reading 'value')⟦/⟧⟦bg=#373737⟧                              ` |
| The sent user message has the last line of the full stack | ✅ | `line 15, col 0: ⟦bg=#373737⟧  ⟦/⟧⟦fg=#ffffff bg=#373737⟧    at Module.load (node:internal/modules/cjs/loader:1289:32) What is the most likely cause of ⟦/⟧⟦bg=#373737⟧   ⟦/⟧` |
| Every stack line has the user message background | ✅ | `line 15, col 0: ⟦bg=#373737⟧  ⟦/⟧⟦fg=#ffffff bg=#373737⟧    at Module.load (node:internal/modules/cjs/loader:1289:32) What is the most likely cause of ⟦/⟧⟦bg=#373737⟧   ⟦/⟧ → {"bg":"#373737"}` |
| The agent replies | ✅ | `line 18, col 0: ⟦fg=#ffffff⟧⏺⟦/⟧ The parser’s ⟦fg=#b1b9f9⟧parsePrimary⟦/⟧ is dereferencing a missing token, most likely because the tokenizer` |

## queue-history: Typing while a turn runs: queued sending; ↑ through the history

| Check | Result | Evidence |
|---|---|---|
| A message sent while a turn runs is queued above the working line | ✅ | `line 12, col 0: ⟦fg=#999999 bg=#373737⟧❯ Then sum it up in one sentence.⟦/⟧⟦bg=#373737⟧                                                                   ⟦/⟧` |
| The queued message is text.secondary | ✅ | `line 12, col 0: ⟦fg=#999999 bg=#373737⟧❯ Then sum it up in one sentence.⟦/⟧⟦bg=#373737⟧                                                                   ⟦/⟧ → {"fg":"#999999","bg":"#373737"}` |
| The queued message has the user message background | ✅ | `line 12, col 0: ⟦fg=#999999 bg=#373737⟧❯ Then sum it up in one sentence.⟦/⟧⟦bg=#373737⟧                                                                   ⟦/⟧ → {"fg":"#999999","bg":"#373737"}` |
| Below the queued message: Queued · ctrl+x ctrl+s to send now | ✅ | `line 13, col 2: ⟦fg=#999999⟧  ⎿  Queued · ctrl+x ctrl+s to send now⟦/⟧` |
| The input box hints Press up to edit queued messages | ✅ | `["❯ Press up to edit queued messages"]` |
| The queued message is sent after the turn ends | ✅ | `line 4, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧Do not call any tools. Describe the cursor in a terminal in 8 sentences.⟦/⟧⟦bg=#373737⟧                       \| line 18, col 0: ⟦fg=#999999 bg=#373737⟧❯ ` |
| ↑ recalls the latest message, the rule reads History 2/2 | ✅ | `─── History 2/2 ────────────── ["❯ Then sum it up in one sentence."]` |
| ↑ again recalls the earlier message | ✅ | `["❯ Do not call any tools. Describe the cursor in a terminal in 8 sentences."]` |
| ↓ past the latest entry restores the empty input | ✅ | `["❯ Message Codex"]` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |

## resize: Resizing the terminal: the input box is redrawn at the new width, with no ghost copy

| Check | Result | Evidence |
|---|---|---|
| The input box rules are redrawn at 80 columns | ✅ | `80 cols` |
| One input box on the screen (no ghost copy at the old width) | ✅ | `2 rule rows` |
| While typing on, the cursor is on the prompt row | ✅ | `cursor: line 11, col 28, visible` |

## subagent: Starting subagents: shown together as a group of background agents, listed by role

| Check | Result | Evidence |
|---|---|---|
| Subagent launches combine into one row ⏺ N background agents launched | ✅ | `line 11, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧2⟦/⟧ background agents launched` |
| The dot of launched subagents is status.success | ✅ | `line 11, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧2⟦/⟧ background agents launched → {"fg":"#4eba65"}` |
| One row per subagent, tree branches at column 3 | ✅ | `├ readme_summary \| └ app_exports` |
| Subagent names are bold | ✅ | `line 12, col 5:    ⟦fg=#999999⟧├⟦/⟧ ⟦b⟧readme_summary⟦/⟧ → {"bold":true}` |
| The raw tool name invoke_subagent does not show | ✅ | `no raw tool name` |
| Local file links in the reply show only their text | ✅ | `not found` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |

## background-task: Background command: Running in the background, reported separately when it ends

| Check | Result | Evidence |
|---|---|---|
| The command row shows as ⏺ Bash(…) | ✅ | `line 8, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧Bash⟦/⟧(for i in 1 2 3 4 5 6; do echo tick $i; sleep 4; done)` |
| Once the agent works on, the command's result row is Running in the background | ✅ | `  ⎿  Running in the background` |
| The background command's dot is status.success | ✅ | `line 8, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧Bash⟦/⟧(for i in 1 2 3 4 5 6; do echo tick $i; sleep 4; done) → {"fg":"#4eba65"}` |
| When the command ends, a separate row reports its exit code | ✅ | `line 16, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ Background command "for i in 1 2 3 4 5 6; do echo tick $i; sleep 4; done" completed (exit code 0)` |
| The background command is not marked Interrupted | ✅ | `no Interrupted rows` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |

## question: The agent asks a question: choice card, single and multiple choice, answer record

| Check | Result | Evidence |
|---|---|---|
| Card label chip: black text on accent.interactive | ✅ | `line 10, col 0: ⟦fg=#000000 bg=#b1b9f9⟧ ☐ Language ⟦/⟧ → {"fg":"#000000","bg":"#b1b9f9"}` |
| The question is bold | ✅ | `line 12, col 0: ⟦fg=#ffffff b⟧Should this project use TypeScript or JavaScript?⟦/⟧ → {"fg":"#ffffff","bold":true}` |
| The first option is selected by default, ❯ in accent.interactive | ✅ | `line 14, col 0: ⟦fg=#b1b9f9⟧❯⟦/⟧ ⟦fg=#999999⟧1.⟦/⟧ ⟦fg=#b1b9f9⟧TypeScript (Recommended)⟦/⟧ → {"fg":"#b1b9f9"}` |
| The Type something row is text.secondary | ✅ | `line 18, col 0:   ⟦fg=#999999⟧3. Type something.⟦/⟧ → {"fg":"#999999"}` |
| The last option is Chat about this | ✅ | `line 20, col 0:   4. Chat about this` |
| ↓ moves the selection | ✅ | `line 16, col 0: ⟦fg=#b1b9f9⟧❯⟦/⟧ ⟦fg=#999999⟧2.⟦/⟧ ⟦fg=#b1b9f9⟧JavaScript⟦/⟧` |
| Selected, the empty Type something field shows its placeholder dimmed | ✅ | `line 18, col 0: ⟦fg=#b1b9f9⟧❯⟦/⟧ ⟦fg=#999999⟧3.⟦/⟧ ⟦dim⟧Type something.⟦/⟧ → {"dim":true}` |
| The cursor waits in the Type something field, at column 5 | ✅ | `cursor: line 18, col 5, visible` |
| Typing on that row, digits included, fills the field | ✅ | `line 18, col 0: ⟦fg=#b1b9f9⟧❯⟦/⟧ ⟦fg=#999999⟧3.⟦/⟧ Rust 2024` |
| The typed answer is in the default color | ✅ | `line 18, col 0: ⟦fg=#b1b9f9⟧❯⟦/⟧ ⟦fg=#999999⟧3.⟦/⟧ Rust 2024 → {}` |
| The cursor follows the typed text | ✅ | `cursor: line 18, col 14, visible` |
| While the card shows, agy's own text copy of the options does not | ✅ | `no text copy` |
| After answering, Answered Codex's questions: shows | ✅ | `line 9, col 0: ⟦fg=#999999⟧⏺⟦/⟧ Answered Codex's questions:` |
| The typed answer is recorded as · question → answer | ✅ | `line 10, col 2: ⟦fg=#999999⟧  ⎿  · Should this project use TypeScript or JavaScript? → Rust 2024⟦/⟧` |
| The agent receives the answer and goes on | ✅ | `line 12, col 0: ⟦fg=#ffffff⟧⏺⟦/⟧ fn main() { println!("Hello, world!"); }` |
| The raw tool name ask_question does not show | ✅ | `no raw tool name` |

## plan-review: Plan mode: the plan document shows as Markdown, carried out after confirming on the review card

| Check | Result | Evidence |
|---|---|---|
| Shift+Tab enters plan mode | ✅ | `line 7, col 2:   ⟦fg=#48968c⟧⏸ plan mode on⟦/⟧⟦fg=#999999⟧ (shift+tab to cycle)                                         DeepSeek-Flash · High⟦/⟧ → {"fg":"#48968c"}` |
| The plan document shows as its own row | ✅ | `line 24, col 0: ⟦fg=#4eba65⟧⏺⟦/⟧ ⟦b⟧Plan⟦/⟧` |
| The plan renders as Markdown, not as an added diff | ✅ | `not found` |
| When the agent asks for review, a card offers Yes, implement this plan | ✅ | `line 48, col 0: ⟦fg=#b1b9f9⟧❯⟦/⟧ ⟦fg=#999999⟧1.⟦/⟧ ⟦fg=#b1b9f9⟧Yes, implement this plan⟦/⟧` |
| After choosing, the answer record shows | ✅ | `line 44, col 2: ⟦fg=#999999⟧  ⎿  · Implement this plan? → Yes, implement this plan⟦/⟧` |
| After the confirmation, src/app.ts was changed as planned | ✅ | `export function sub(a: number, b: number): number {` |

## mention: @ file mentions: completion menu, Tab to accept, the files and directories read are listed under the message

| Check | Result | Evidence |
|---|---|---|
| After typing @, matching files are listed under the input box, rows starting with + | ✅ | `line 7, col 4:   ⟦fg=#999999⟧  + src/app.ts⟦/⟧` |
| Suggestion rows are text.secondary | ✅ | `line 7, col 4:   ⟦fg=#999999⟧  + src/app.ts⟦/⟧ → {"fg":"#999999"}` |
| No row is selected before ↓ | ✅ | `no ❯ row` |
| ↓ selects the first row, the whole row in accent.interactive | ✅ | `line 7, col 2:   ⟦fg=#b1b9f9⟧❯ + src/app.ts⟦/⟧ → {"fg":"#b1b9f9"}` |
| After Tab the input box holds @path and a space | ✅ | `["❯ @src/app.ts"]` |
| After accepting, the cursor is after the space | ✅ | `cursor: line 5, col 14, visible; expected line 5, col 14; box ["❯ @src/app.ts"]` |
| The sent message keeps the @paths | ✅ | `line 4, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧@src/app.ts 导出了哪些函数？@src/utils/ 里有哪些文件？只回答名字，不要调用工具。⟦/⟧⟦bg=#373737⟧                  ⟦/⟧` |
| The files read and their line counts are listed under the message | ✅ | `line 5, col 10: ⟦fg=#999999⟧  ⎿  Read ⟦/⟧⟦fg=#999999 b⟧src/app.ts⟦/⟧⟦fg=#999999⟧ (7 lines)⟦/⟧` |
| The file path is bold | ✅ | `line 5, col 10: ⟦fg=#999999⟧  ⎿  Read ⟦/⟧⟦fg=#999999 b⟧src/app.ts⟦/⟧⟦fg=#999999⟧ (7 lines)⟦/⟧ → {"fg":"#999999","bold":true}` |
| The directory is listed as Listed directory | ✅ | `line 6, col 22: ⟦fg=#999999⟧  ⎿  Listed directory ⟦/⟧⟦fg=#999999 b⟧src/utils/⟦/⟧` |
| Codex read the file and the directory (the reply names add, mul and the files in utils) | ✅ | `⏺ add、mul   numbers.ts、strings.ts  ✻ Polished for 1s · done 10:07 AM` |
| Typing a directory prefix lists the directory and its files | ✅ | `line 16, col 0:   ⟦fg=#999999⟧  + src/utils/⟦/⟧` |
| Esc closes the suggestion menu and keeps the input | ✅ | `["❯ @src/u"] footer=  ⏸ manual mode on (shift+tab to cycle) ` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |

## mention-outside: @ paths outside the project: ../, ~/ and / list that directory, Tab or Enter opens a directory and takes a file

| Check | Result | Evidence |
|---|---|---|
| A path from ../ lists the parent directory's entries, the first row selected, without + | ✅ | `line 7, col 2:   ⟦fg=#b1b9f9⟧❯ ../capture-outside/⟦/⟧` |
| The selected row is accent.interactive | ✅ | `line 7, col 2:   ⟦fg=#b1b9f9⟧❯ ../capture-outside/⟦/⟧ → {"fg":"#b1b9f9"}` |
| Tab on a directory puts its path in the input, without a space | ✅ | `["❯ @../capture-outside/"]` |
| The cursor is after the / | ✅ | `cursor: line 5, col 22, visible; expected line 5, col 22; box ["❯ @../capture-outside/"]` |
| The directory's entries are listed: directories first, hidden entries left out | ✅ | `["  ❯ ../capture-outside/lib/","    ../capture-outside/notes.md"]` |
| ↓ selects the next row | ✅ | `line 8, col 2:   ⟦fg=#b1b9f9⟧❯ ../capture-outside/notes.md⟦/⟧` |
| Enter on a file puts its path and a space in the input | ✅ | `["❯ @../capture-outside/notes.md"]` |
| The cursor is after the space | ✅ | `cursor: line 5, col 31, visible; expected line 5, col 31; box ["❯ @../capture-outside/notes.md"]` |
| After a file is taken the list closes | ✅ | `footer=  ⏸ manual mode on (shift+tab to cycle) ` |
| ~/ lists the home directory, at most 10 rows | ✅ | `10 rows` |
| / lists the root directory | ✅ | `line 8, col 4:   ⟦fg=#999999⟧  /bin/⟦/⟧` |
| Hidden entries are not offered | ✅ | `footer=  ⏸ manual mode on (shift+tab to cycle) ` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |

## image: Images: Ctrl+V pastes the clipboard image, a dragged-in image file, the images are listed under the message

| Check | Result | Evidence |
|---|---|---|
| Ctrl+V inserts [Image #1] in the input box | ✅ | `["❯ [Image #1]"]` |
| No space is added after the placeholder | ✅ | `cursor: line 5, col 12, visible; expected line 5, col 12; box ["❯ [Image #1]"]` |
| A pasted image file path becomes an image too | ✅ | `["❯ [Image #1] and [Image #2]"]` |
| Both images are listed under the message, one per row | ✅ | `line 6, col 5: ⟦fg=#999999⟧  ⎿  ⟦/⟧[Image #1] \| line 7, col 5: ⟦fg=#999999⟧  ⎿  ⟦/⟧[Image #2]` |
| The connector of image rows is text.secondary | ✅ | `line 6, col 5: ⟦fg=#999999⟧  ⎿  ⟦/⟧[Image #1] → {"fg":"#999999"}` |
| Codex saw the images (the reply names red and blue) | ✅ | `⏺ Red, blue  ✻ Polished for 2s · done 10:08 AM` |
| Numbering continues within the session | ✅ | `["❯ [Image #3]"]` |
| Backspace after a placeholder deletes it whole | ✅ | `["❯ Message Codex"]` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |

## history-search: Input history: kept after quitting, ↑ recalls the previous session's input, Ctrl+R searches

| Check | Result | Evidence |
|---|---|---|
| In a new session ↑ recalls the last input of the previous session | ✅ | `─── History 2/2 ──────── ["❯ Do not call any tools. Just reply: second"]` |
| After Ctrl+R the footer is search prompts: | ✅ | `  search prompts:   Press Ctrl-C again to exit                                DeepSeek-Flash · High` |
| While searching, the cursor is after the query in the footer | ✅ | `cursor: line 7, col 23, visible; footer line 7` |
| The input box shows the newest match | ✅ | `["❯ Do not call any tools. Just reply: second"]` |
| The matched text is #ffc107 | ✅ | `line 5, col 30: ❯ Do not call any tools. Just ⟦fg=#ffc107⟧reply⟦/⟧: second → {"fg":"#ffc107"}` |
| Ctrl+R again moves to an older match | ✅ | `["❯ Do not call any tools. Just reply: first"]` |
| Without a match the footer is no matching prompt: | ✅ | `  no matching prompt: replyzzz  ⏸ manual mode on (shift+tab to cycle)         DeepSeek-Flash · High` |
| Without a match the previous match stays | ✅ | `["❯ Do not call any tools. Just reply: first"]` |
| Esc ends the search and keeps the match | ✅ | `["❯ Do not call any tools. Just reply: first"]` |
| After the search the cursor is at the match | ✅ | `cursor: line 5, col 30, visible; expected line 5, col 30; box ["❯ Do not call any tools. Just reply: first"]` |
| After the search the footer shows the mode row again | ✅ | `  ⏸ manual mode on (shift+tab to cycle)                                       DeepSeek-Flash · High` |

## resume: Resuming a session: --resume opens the session list and loads the chosen one; /resume within a session

| Check | Result | Evidence |
|---|---|---|
| --resume opens the session list | ✅ | `line 4, col 2:   ⟦fg=#b1b9f9 b⟧Resume session⟦/⟧⟦fg=#999999 b⟧ (1 of 25)⟦/⟧` |
| The title is bold accent.interactive | ✅ | `line 4, col 2:   ⟦fg=#b1b9f9 b⟧Resume session⟦/⟧⟦fg=#999999 b⟧ (1 of 25)⟦/⟧ → {"fg":"#b1b9f9","bold":true}` |
| A search box above the list | ✅ | `line 6, col 2:   ⟦dim⟧│⟦/⟧ ⟦fg=#999999⟧⌕ Search…⟦/⟧                                                                                    ⟦dim⟧│⟦/⟧` |
| The first item is selected by default | ✅ | `line 10, col 2:   ⟦fg=#b1b9f9⟧❯ Remember this word: narwhal. Reply only with "OK" and do not call any tools.⟦/⟧ → {"fg":"#b1b9f9"}` |
| ↓ moves to the next item | ✅ | `total 25` |
| The bottom hint is italic text.secondary | ✅ | `line 39, col 2:   ⟦fg=#999999 i⟧Type to search · Enter to resume · Esc to close⟦/⟧ → {"fg":"#999999","italic":true}` |
| A slow load shows a working line | ✅ | `line 3, col 0: ⟦fg=#d77757⟧✳ Sketchin⟦/⟧⟦fg=#eb9f7f⟧g… ⟦/⟧` |
| Choosing loads the session and shows the earlier messages | ✅ | `line 3, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧Remember this word: narwhal. Reply only with "OK" and do not call any tools.⟦/⟧⟦bg=#373737⟧                  ` |
| /resume within a session opens the same list | ✅ | `list shown` |
| Esc closes the list and returns to the input box | ✅ | `["❯ Message Codex"]` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |

## steering: Sending a message while a turn runs: queued first; joins the current turn after a tool call ends when the agent supports it

| Check | Result | Evidence |
|---|---|---|
| A message sent while a turn runs shows as queued first | ✅ | `line 11, col 0: ⟦fg=#999999 bg=#373737⟧❯ Also, end your reply with the word: banana.⟦/⟧⟦bg=#373737⟧                                                       ⟦/⟧` |
| The queued message is text.secondary | ✅ | `line 11, col 0: ⟦fg=#999999 bg=#373737⟧❯ Also, end your reply with the word: banana.⟦/⟧⟦bg=#373737⟧                                                       ⟦/⟧ → {"fg":"#999999","bg":"#373737"}` |
| Codex followed the added request | ✅ | `⏺ The command’s output was first, so I’m ending with banana.` |
| No stale input box or working line is left in the scrollback | ✅ | `stale rules=none; stale spinners=none` |
| The message joins the current turn: shown after the command and before the reply, with one turn end | ✅ | `tool 8, message 11, turn ends 15` |
| Once joined, it shows as an ordinary user message | ✅ | `line 11, col 0: ⟦fg=#999999 bg=#373737⟧❯ ⟦/⟧⟦fg=#ffffff bg=#373737⟧Also, end your reply with the word: banana.⟦/⟧⟦bg=#373737⟧                                                    → {"fg":"#ffffff","bg":"#373737"}` |

## notify: Desktop notifications (iTerm2): while a permission request waits, when nobody types after a turn

| Check | Result | Evidence |
|---|---|---|
| About 60 seconds after the turn ends, waiting for your input is sent | ✅ | `sent at 59.0s after the turn ended` |
| Notifications do not show on the screen | ✅ | `no notification text on screen` |

## kitty-keys: Terminals with the kitty keyboard protocol (Warp, iTerm2, Ghostty): Option+Enter and Shift+Enter start a new line, shortcuts work as usual

| Check | Result | Evidence |
|---|---|---|
| At startup the kitty keyboard protocol is queried and turned on | ✅ | `CSI ? u, CSI > 1 u` |
| The terminal's reply to the query is not echoed on the screen | ✅ | `not found` |
| Option+Enter starts a new line without sending | ✅ | `["❯ 第一行",""]` |
| After the new line the cursor is at the start of the new row | ✅ | `cursor: line 6, col 2, visible; expected line 6, col 2; box ["❯ 第一行",""]` |
| Shift+Enter starts a new line | ✅ | `["❯ 第一行","  第二行",""]` |
| Ctrl+J starts a new line | ✅ | `["❯ 第一行","  第二行","  第三行","  第四行"]` |
| Ctrl+A goes to the start of the current line | ✅ | `cursor: line 8, col 2, visible; expected line 8, col 2; box ["❯ 第一行","  第二行","  第三行","  第四行"]` |
| The first Esc hints esc again to clear | ✅ | `  ⏸ manual mode on (shift+tab to cycle)                                          esc again to clear` |
| The second Esc clears the input | ✅ | `["❯ Message Codex"]` |
| Shift+Tab switches the mode | ✅ | `⏵⏵ accept edits on (shift+tab to cycle)                     ` |
| Ctrl+R starts a history search | ✅ | `  search prompts:   ⏵⏵ accept edits on (shift+tab to cycle)                   DeepSeek-Flash · High` |
| Esc ends the search | ✅ | `  ⏵⏵ accept edits on (shift+tab to cycle)                                     DeepSeek-Flash · High` |
| Ctrl+C hints to press it again to quit | ✅ | `Press Ctrl-C again to exit                                                  DeepSeek-Flash · High` |
| Ctrl+C again quits and turns the kitty keyboard protocol off | ✅ | `exit 0` |

## terminal-title: Terminal (tab) title: the agent's name, spinning during a turn, the session title, /rename synced to the agent's own records, cleared on exit

| Check | Result | Evidence |
|---|---|---|
| At startup the title is ✳ Codex | ✅ | `"✳ Codex"` |
| During a turn the prefix alternates between ◐ and ◑ | ✅ | `["◐ Codex","◑ Codex"]` |
| When the agent reports no title, the title stays the agent's name | ✅ | `[]` |
| /rename shows Session renamed to: … | ✅ | `line 11, col 5: ⟦fg=#999999⟧  ⎿  ⟦/⟧Session renamed to: 验收改名 40951` |
| After /rename the title is ✳ 验收改名 40951 | ✅ | `"✳ 验收改名 40951"` |
| codex's own session list has the new name | ✅ | `01a2683c-bf8a-7be0-8074-783fbf582d51  2026-12-12T03:12:31.000Z  验收改名 40951` |
| The input box top rule ends with the name: rule + name + ─, in the rule's color | ✅ | `line 13, col 84: ⟦fg=#888888⟧─────────────────────────────────────────────────────────────────────────────────── 验收改名 40951 ─⟦/⟧ → {"fg":"#888888"}` |
| After resuming the session the name is still on the top rule | ✅ | `line 8, col 0: ⟦fg=#888888⟧─────────────────────────────────────────────────────────────────────────────────── 验收改名 40951 ─⟦/⟧` |
| The title is cleared on exit | ✅ | `""` |

## local-commands: Commands ccish handles itself: /copy, /tasks, /diff, /add-dir; on exit, a hint on how to resume

| Check | Result | Evidence |
|---|---|---|
| /copy copies the last reply and states its characters and lines | ✅ | `line 12, col 5: ⟦fg=#999999⟧  ⎿  ⟦/⟧Copied to clipboard (13 characters, 2 lines)` |
| Local command results use the default color | ✅ | `line 12, col 5: ⟦fg=#999999⟧  ⎿  ⟦/⟧Copied to clipboard (13 characters, 2 lines) → {}` |
| /copy also writes a file | ✅ | `Also written to /tmp/ccish-…` |
| /tasks panel title Background is bold accent.interactive | ✅ | `line 16, col 2:   ⟦fg=#b1b9f9 b⟧Background⟦/⟧ → {"fg":"#b1b9f9","bold":true}` |
| Without background tasks it says No tasks currently running | ✅ | `shown` |
| Esc closes /tasks and leaves no /tasks in the transcript | ✅ | `closed` |
| /diff shows a full-width rounded box with ✕ at the top right | ✅ | `line 15, col 0: ╭────────────────────────────────────────────────────────────────────────────────────────────────⟦fg=#999999⟧✕⟦/⟧─╮` |
| /diff lists the changed files and line counts | ✅ | `line 20, col 2: │ ⟦rev⟧❯ src/app.ts⟦/⟧                                                                                  ⟦fg=#38a660⟧+1⟦/⟧ │` |
| The selected file is inverse | ✅ | `line 20, col 2: │ ⟦rev⟧❯ src/app.ts⟦/⟧                                                                                  ⟦fg=#38a660⟧+1⟦/⟧ │ → {"inverse":true}` |
| Enter opens the file's diff | ✅ | `file diff shown` |
| Esc goes back, Esc again closes /diff | ✅ | `closed` |
| /add-dir <path> asks for confirmation first | ✅ | `confirm shown` |
| After confirming, the directory joins the workspace, the path in bold | ✅ | `line 16, col 11: ⟦fg=#999999⟧  ⎿  ⟦/⟧Added ⟦b⟧~/.ccish/e2e-home/extra-dir⟦/⟧ as a working directory for this session → {"bold":true}` |
| /add-dir without a path shows an input box | ✅ | `line 25, col 4:   ⟦fg=#b1b9f9⟧│⟦/⟧ ⟦dim⟧../other-project⟦/⟧                                                                             ⟦fg=#b1b9f9⟧│⟦/⟧` |
| A path that does not exist is reported | ✅ | `Path … was not found.` |
| The exit code is 0 | ✅ | `exit 0` |
| On exit a dim hint tells how to resume the session | ✅ | `line 27, col 0: ⟦dim⟧Resume this session with:⟦/⟧ → {"dim":true}` |
| The resume command is ccish codex --resume <session> | ✅ | `line 28, col 0: ⟦dim⟧ccish codex --resume 01a2683d-3eff-7792-a375-24e163095e30⟦/⟧` |

## print: --print mode

| Check | Result | Evidence |
|---|---|---|
| Print mode outputs the agent's reply | ✅ | `line 12, col 29: Reply with just two letters: OK` |
| Print mode does not start the interactive interface | ✅ | `no input box` |

