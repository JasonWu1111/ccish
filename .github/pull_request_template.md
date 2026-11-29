## What this changes

<!-- One or two sentences: what changes and why. Link the issue it fixes, if there is one. -->

## Behavior before

<!--
What ccish did before this change, as a user would see it: the input, and what was shown or what happened.
For interface changes, add a screenshot or GIF of the scenario.
If nothing a user can see or rely on changes (a refactor, tests, documentation), write "No behavior change" and say why.
-->

## Behavior after

<!--
What ccish does now, for the same input.
For interface changes, a screenshot or GIF of the same scenario.
-->

## How it was checked

- [ ] `pnpm typecheck && pnpm lint && pnpm test`
- [ ] Interface changes: measured in Claude Code first; `docs/style-spec.md` and `src/ui/style-tokens.json` updated
- [ ] Protocol changes: a fixture reproduces the problem, and it is scrubbed
- [ ] Acceptance scenarios run against a real agent (which ones, which agent version):
- [ ] Documentation updated (`README.md` and `README.zh-CN.md` together)
