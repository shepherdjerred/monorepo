---
name: pr-workflow-automation
description: Deliver, check, and monitor PRs, and repair review or CI blockers. Use when asked to create, update, or merge a PR, to watch or monitor a PR, or for a one-shot PR health check of its merge conflicts, CI, and review status.
---

# PR workflow automation

In `shepherdjerred/monorepo`, load `monorepo-delivery` and follow it for
branches, commits, submission, verification, conflicts, and review fixes. Use
`toolkit git-spice`; every PR, even a single one, is a git-spice stack. Command
details, credentials, and exit codes live in `packages/toolkit/README.md`.

Create or merge a PR only within the user's authorization; checking or
monitoring one authorizes neither. Preserve unrelated changes, stage explicit
paths, and base `Why`, `What`, `Demo`, and `Verification` on the complete
branch diff.

| Request                         | Do                                                                 |
| ------------------------------- | ------------------------------------------------------------------ |
| One-shot health check           | `toolkit pr health [PR] --json`                                    |
| Watch or monitor                | `toolkit ci wait [PR] --json`                                      |
| Get green, or green then merged | Delegate to the `ci-driver` subagent and relay its report          |
| Merge an already-green PR       | `toolkit pr land [PR] --json`                                      |
| Merge now, without waiting      | `toolkit git-spice branch merge --method squash --ready-timeout 0` |

Omit the PR number to infer the current branch. Use `toolkit ci explain [PR]`
for failure evidence, `toolkit pr review list [PR] --json` for reviews, and
`toolkit ci load` for capacity. Woodpecker's exact-head pipeline is
authoritative when GitHub summaries lag.

## Waiting

Run one wait and hold it as `~/AGENTS.md` describes for your harness. Respect
the wait boundary the user asked for.

- Long queues are normal, and a timeout is not a CI failure.
- Start a new wait after the head changes. Being behind main alone does not
  require a rebase.
- Exit 5 means the PR is ready while main is red. Do not try to fix main unless
  told to. Watch main itself with `toolkit ci wait --main [--head SHA] --json`.
- Fix actual failures within scope, run focused checks, resolve provider
  findings with an audited reason, then publish. Repeated failure means
  investigating the constraint, not blind retries.
- Report human intervention only when merge rules or requested changes need it;
  do not invent an approval requirement.

Report pending work separately from failures, the actual merge result, and any
CI or deployment layer you did not verify.

## Demo section

Match the evidence to the change so a reader skimming sees what changed and
that it works:

- **UI, site, doc, report:** before and after side by side whenever a prior
  state exists: screenshots, a short recording for flows, or an HTML preview.
- **CLI or TUI:** an asciinema `.cast` or before/after output.
- **Backend, data, infra:** a before/after payload or plan diff,
  `duckdb -markdown` table, `uplot` chart, or `mermaid`/`mmdc` diagram.
- Test counts stay in `Verification`. Only purely mechanical chores write
  `None — <reason>`.
- Public PR assets (`toolkit pr asset` → `public.sjer.red`) are world-readable:
  upload only synthetic/non-sensitive data; keep live personal-data demos on
  tailnet-only `toolkit artifacts`.

## PR fleet

Only when explicitly asked to operate every open PR, run the foreground
`bun run pr:fleet --model <provider>/<model-id>` controller. It may repair and
publish branches but may not merge, close, or approve PRs. See
`packages/pr-fleet-controller/README.md`.

## Other repositories

Follow their delivery guidance. Inspect with `gh pr view` and `gh pr checks`,
and wait in the foreground on their own CI provider.
