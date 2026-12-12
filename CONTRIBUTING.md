# Contributing to ccish

Thanks for helping. This guide covers setting up, the rules the code follows, how to test a change, and what a pull request needs. The detailed conventions live in [CLAUDE.md](CLAUDE.md), the interface specification in [docs/style-spec.md](docs/style-spec.md).

## Setting up

- Node.js 22 or newer.
- pnpm, through corepack: `corepack enable` (the version is pinned in `package.json`).
- For end-to-end checks: [Antigravity CLI](https://antigravity.google) (`agy`) or [Codex CLI](https://github.com/openai/codex) (`codex`) installed and signed in. Unit and replay tests do not need them.
- For measuring Claude Code's interface: Claude Code (`claude`) installed and signed in.

```sh
git clone https://github.com/JasonWu1111/ccish.git
cd ccish
pnpm install
pnpm dev agy          # run ccish from source against agy
```

## Everyday commands

```
pnpm dev <command> [args]    run from source, e.g. pnpm dev agy or pnpm dev probe agy
pnpm test                    replay, rendering and random tests
pnpm typecheck
pnpm lint                    Biome; `pnpm format` rewrites formatting
pnpm build                   build into dist/
pnpm accept:agy [scenario ...]               end-to-end acceptance against the real agy (uses quota)
pnpm accept:codex [scenario ...] [--clean-home]   the same against the real codex
pnpm monkey [--seeds 1-8 --steps 150]        random simulation against a fake agent (no quota)
pnpm capture:claude [scenario ...]           measure the real Claude Code (uses quota)
pnpm analyze:claude                          turn those recordings into frame files
```

## How the code is organized

```
agent process ⇄ driver (protocol) → AgentEvent (normalized events) → transcript reducer → UI (Ink)
UI actions (send / interrupt / approve / switch mode …) → session controller → driver
```

| Directory | What lives there |
|---|---|
| `src/core/` | Normalized events, session state, capabilities, pure reducers |
| `src/drivers/acp/` | The Agent Client Protocol driver |
| `src/agents/<id>/` | One profile per agent: the only place for agent-specific knowledge |
| `src/ui/` | Ink components; all colors, glyphs and timings come from `src/ui/style-tokens.json` |
| `src/cli/` | Arguments, commands, the session controller, process lifecycle |
| `scripts/` | Recording fixtures, measuring Claude Code, end-to-end acceptance, demo recording |
| `fixtures/<agent>/` | Recorded protocol sessions used by replay tests |

A few rules are not negotiable, and reviews check them:

- `core/` and `ui/` never import `agents/` and never test an agent id. Differences between agents are capabilities or profile hooks.
- Nothing is approved for the user: every permission request can be declined, and only `--dangerously-skip-permissions` maps to an agent's approve-everything flag.
- ccish never parses an agent's own screen output, and never reads or stores its credentials.
- Unknown events and fields are ignored and logged, never a crash.
- No rendered line is wider than the width it is given.

[CLAUDE.md](CLAUDE.md) lists the rest, with the reasons.

## Changing the interface

ccish copies Claude Code's interface from measurements, not from memory. For anything that changes what is drawn:

1. If the element is not in [docs/style-spec.md](docs/style-spec.md) yet, add a scenario to `scripts/capture-claude/scenarios.ts`, measure it with `pnpm capture:claude <scenario>` and `pnpm analyze:claude`, and write the result into the specification and `src/ui/style-tokens.json`.
2. Implement it, taking every value from the tokens.
3. Add rendering tests that assert the structure (glyph positions, columns, colors by role), not character-for-character output.
4. Run the related acceptance scenarios, e.g. `pnpm accept:agy startup local-commands`, and `pnpm monkey`.

## Fixing protocol behavior

1. Add a fixture that reproduces the problem: `npx tsx scripts/record-acp.ts agy <scenario>` records into `fixtures/agy/` and scrubs the recording; for Codex, `npx tsx scripts/record-codex.ts <scenario> --clean-home` records into `fixtures/codex/` with a Codex home that leaves out your hooks, MCP servers and instructions.
2. Fix it in the agent's profile hooks when it is that agent's deviation; change the generic driver only when it does not follow the ACP specification. Codex's protocol has a driver of its own, `src/drivers/codex/`.
3. Before committing a fixture, read it: user paths, tokens, account names, email addresses and private code must not be in it. Record in an empty test directory.

To add a new agent, follow [Adding an agent](CLAUDE.md#adding-an-agent).

## Tests

| Kind | Command | Agent quota |
|---|---|---|
| Replay, rendering and unit tests | `pnpm test` | No |
| Random tests with more seeds | `CCISH_FUZZ_SEEDS=200 pnpm test` | No |
| Random simulation in a pseudo-terminal | `pnpm monkey` | No |
| End-to-end acceptance | `pnpm accept:agy [scenario ...]`, `pnpm accept:codex [scenario ...]` | Yes |

When fixing an interface problem, first make a random test or an acceptance scenario reproduce it. Acceptance and the simulation keep their history and logs in a separate `CCISH_HOME`, away from your own `~/.ccish`.

## Commits

- Conventional commit prefixes, as in the history: `feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`, with a scope where it helps (`fix(handoff): …`).
- Before committing: `pnpm typecheck && pnpm lint && pnpm test`.
- Code, comments and documentation are in English. Comments and docs state how things work, not how they used to; history belongs in commit messages and pull requests.
- `README.zh-CN.md` is the Chinese translation of `README.md`: a change to one needs the same change in the other.

## Pull requests

Every pull request describes **the behavior before and after the change**, under its own headings (the [pull request template](.github/pull_request_template.md) has them):

- **Before**: what ccish did before this change, as a user would see it: the input, what was shown or what happened.
- **After**: what it does now, for the same input.
- For interface changes, add a screenshot or GIF of the same scenario before and after (`scripts/demo/record.ts` records GIFs).
- When nothing a user can see or rely on changes (a refactor, tests, documentation), write "No behavior change" in both and say why.

Also say how you checked the change: the commands you ran, and which acceptance scenarios against which agent version. Keep a pull request to one change; separate refactors from behavior changes.

## Releasing

A release is one commit on `main`, `chore: release <version>`, that sets the new version in `package.json` and adds its notes to [CHANGELOG.md](CHANGELOG.md) under `## <version>`. Pushing it is the release: the [release workflow](.github/workflows/release.yml) sees a version npm does not have yet, checks and builds it, publishes it to npm, tags it `v<version>` and creates the GitHub release from the changelog section.

- A version with a hyphen, such as `0.2.0-beta.1`, is published under the `next` dist-tag and marked as a prerelease; others go to `latest`.
- `pnpm test` fails when `CHANGELOG.md` has no section for the version in `package.json`, so a release commit without notes fails CI and the workflow stops before publishing.
- npm accepts the package only from this workflow, through [trusted publishing](https://docs.npmjs.com/trusted-publishers): no npm token is stored in the repository. Renaming the workflow file or the repository requires updating the trusted publisher on npmjs.com.
- When a step after publishing fails, run the workflow again from the Actions tab (Run workflow, on `main`): it skips what is done and finishes the tag and the release.

## Reporting a bug

Please include:

- The output of `ccish agents` (ccish, agent and their versions) and `ccish --version`.
- Your terminal and operating system.
- What you did, what you expected, and what happened; a screenshot helps for anything on screen.
- The log of the session: the newest `~/.ccish/logs/<agent>-<date>-<time>.log`. Read it before attaching; remove anything private.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
