---
title: CI test tier reference
description: The rule that places a test step in the ci or extended tier, each workspace's classification, the commands that run each tier, and the nightly schedule.
sidebar:
  order: 9
---

Every step in a workspace's `ci-tests.json` belongs to one tier. The schema is
`scripts/ci-tests.schema.json`; `scripts/ci/run-ci-test.ts --tier` selects the
steps. [How CI selects work](/explanation/ci-pipeline-shape/#two-test-tiers)
explains why the tiers exist.

## The rule

| Tier       | Applies to                                                                                                                                                                                                                                                                                                                                          | Runs                                                                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci`       | Every step without a `tier` field. The default.                                                                                                                                                                                                                                                                                                     | Woodpecker `verify` on every merge train, main push, and standalone PR verification (`CI_FULL_PR_VERIFY=1` or when Merge-Train-First is off), through `test:ci` |
| `extended` | A step that starts or requires a process other than the test runner — a database server (`initdb`, `pg_ctl`, the shared dev PostgreSQL), the Temporal time-skipping test server, a browser, a game server, a container service, ffmpeg/ffprobe/node-av — or whose uncached CI p50 exceeds three minutes; also each [property step](#property-tests) | Nightly on main, through `test:extended`; never on a PR                                                                                                         |
| `shared`   | A `command` prerequisite both tiers need (a generated-file stub, a codegen run). Only `runner: "command"` may use it.                                                                                                                                                                                                                               | In whichever tier is requested                                                                                                                                  |

Spawning a CLI that reads files and exits (`helm template`, `tofu validate`) or
an in-process `Bun.serve` does not make a step `extended`. `excludedSuites`
entries run in neither tier.

Vitest workspaces split by file name: the `ci` step adds
`--exclude "**/*.integration.test.ts"` and the `extended` step selects the
positional substring `.integration.test.ts`. The standardization check accepts
a test file when any step in either tier selects it.

## Type tests

A `*.test-d.ts` file holds compile-time assertions (`expectTypeOf`,
`// @ts-expect-error`) and belongs to neither tier: nothing runs it, and the
`typecheck` task checks it. `check-test-standardization` fails on one that no
tsconfig used by a workspace `typecheck` script includes.

## Root-scripts coverage run

`script-coverage` runs the `test:coverage` script of `scripts/` and of the other
workspaces with migrated scripts, each at 90% or more. In `scripts/` it runs
every test the Vitest config selects there (`scripts/`, `ci/scripts/` and the
`ops-model` tests the config names), except those in
`scripts/checks/script-coverage/uncovered-tests.txt`. A new test is covered with
no list to edit.

The file holds one `<path>: <reason>` per line in code-unit order. Most entries
load sources that would take the run below 90%.

| Change to the list                       | Result                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------- |
| Remove a line                            | Allowed; the test then runs under the gate                                  |
| Move a listed test file                  | Allowed; the entry takes the new path                                       |
| Add a line                               | `compliance-check` fails unless the reason names a Tracker issue (`AI-<n>`) |
| Unsorted, repeated, unknown or no reason | `script-coverage` and `compliance-check` fail                               |

The list does not change a test's tier.

## Workspaces with extended steps

| Workspace                              | `ci` steps                                              | `extended` steps                  | Runtime the extended steps start                          |
| -------------------------------------- | ------------------------------------------------------- | --------------------------------- | --------------------------------------------------------- |
| `@shepherdjerred/media`                | Vitest `src`, no integration files                      | `property`; `integration`         | Private PostgreSQL per file; ffmpeg                       |
| `@shepherdjerred/temporal`             | `ha-schema` (shared); Bun Vitest, no integration files  | `integration`; `workflows` (Node) | Delivery PostgreSQL; media fixtures; Temporal test server |
| `@scout-for-lol/backend`               | Vitest groups `free-1`, `free-2`, `db`, no integration  | `integration` (group `db`)        | Shared dev PostgreSQL (`createTestDatabase`)              |
| `@scout-for-lol/temporal`              | Vitest `src`, no `src/workflows`                        | `workflows` (Node)                | Temporal test server                                      |
| `@shepherdjerred/delivery`             | `generate` (shared); Vitest `src`, no integration files | `integration`                     | `delivery-pg-*` PostgreSQL per process                    |
| `@shepherdjerred/discord-video-stream` | Vitest, no integration files                            | `integration`                     | ffmpeg, node-av, a real player                            |

"Integration files" are `**/*.integration.test.ts`; each `integration` step
selects exactly those under the workspace's Vitest root.
`bunx turbo run test:extended --filter=<workspace>` runs one workspace's
extended steps. Every other workspace has only `ci` steps. The Storm's Paper,
load and native client suites are `excludedSuites`, outside both tiers.

## Property tests

A property test is a `*.property.test.ts` file that uses
[fast-check](https://fast-check.dev/), declared as `"fast-check": "catalog:"`.
The same file runs in both tiers with a different run count.

| Tier       | Runs per property | Selected by                        |
| ---------- | ----------------- | ---------------------------------- |
| `ci`       | 100               | The workspace's normal Vitest step |
| `extended` | 10,000            | A Vitest step of its own, below    |

The root `vitest.config.ts` sets the count inside each property file, so call
`fc.assert` without `numRuns`, and import the library as
`import * as fc from "fast-check"`. `FC_NUM_RUNS=<n>` overrides both counts,
for a `test` script or a root test task; a workspace task that replaces `env` in
its `turbo.json` does not pass it through.

A workspace's first property test also needs a `test:extended` script (see
[Commands](#commands)) and this step in its `ci-tests.json`:

```json
{
  "runner": "vitest",
  "name": "property",
  "tier": "extended",
  "args": ["--dir", "src", ".property.test.ts", "--testTimeout", "60000"]
}
```

Nothing checks that the step exists; without it the property runs 100 times
only. `packages/media/src/domain/transfer-health.property.test.ts` is an
example.

## Store contract runners

A store with an in-memory twin and a PostgreSQL implementation runs one
contract, `describe<Store>Contract(label, make)` in `<store>.contract.ts`, in
both tiers. The harness and the full convention are in the
[`@shepherdjerred/test-postgres` README](https://github.com/shepherdjerred/monorepo/blob/main/packages/test-postgres/README.md).

| File                                            | Tier       | `make`                                                 |
| ----------------------------------------------- | ---------- | ------------------------------------------------------ |
| `<store>.memory.contract.test.ts`               | `ci`       | `memoryStoreHarness(build)`                            |
| `<store>.postgres.contract.integration.test.ts` | `extended` | `postgresStoreHarness({ packageRoot, prefix, build })` |
| `<store>.contract-proof.test.ts`                | `ci`       | Wrong twins the contract must reject                   |

A workspace whose `extended` step names files instead of selecting
`.integration.test.ts` lists the PostgreSQL runner in that step's `args`.
Each case title starts with one tag: `[order]`, `[unique]`, `[txn]`, `[case]`,
`[time]` or `[page]`. `@shepherdjerred/experiments` (`ExperimentStore`) is the
first store with a contract.

## Commands

| Command                                                                      | Scope                                                                                                                                              |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run verify:extended -- --filter='...[origin/main...HEAD]'`              | Extended steps of the workspaces a branch changed and their dependents (bounded)                                                                   |
| `bunx turbo run test:extended --filter='...[origin/main...HEAD]' --continue` | Same affected selection directly through Turbo                                                                                                     |
| `bun run verify:extended -- --filter=<package>`                              | One workspace under `verify:extended`'s serial concurrency and 2-worker Vitest cap                                                                 |
| `bun run verify:extended`                                                    | Every extended step, uncached; what the nightly runs                                                                                               |
| `bun run verify:coverage [-- --filter=<package>]`                            | Runs `test:ci` uncached with `CI_COLLECT_COVERAGE=1`, writing unit-scope coverage artifacts to `.ci-reports/coverage/raw/`; local and nightly only |
| `bun scripts/verify-browser-coverage.ts [--filter=<package>]`                | Runs all `test:browser` suites uncached with `CI_COLLECT_COVERAGE=1` and `CI_BROWSER_TEST_JUNIT_DIR`; local and nightly only                       |
| `bun run e2e:affected`                                                       | The browser suites (Playwright projects and Vitest browser-mode `test:browser` targets) a branch affects since its merge base with `origin/main`   |
| `bun <rel>/scripts/ci/run-ci-test.ts --tier extended [--group <g>]`          | The `test:extended[:<group>]` package script; fails when the tier has no steps                                                                     |

`test:extended` is `cache: false` in the root `turbo.json`: the run exists to
execute suites against servers Turbo cannot hash.

## Extended-tier receipt

No pull request needs a receipt. A passing `bun run verify:extended` prints a
commit trailer naming the
`test:extended` Turbo tasks that ran, each with a fingerprint of the content it
depends on:

```text
Extended-Verified: tasks=<task id>@<fingerprint>,<task id>@<fingerprint> result=passed
```

No trailer is printed when the run fails, selects no extended task, or the
working tree changes during the run.

A fingerprint is computed from git objects, so it is the same on every machine
and after a rebase. It covers:

| Input               | What counts                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workspaces          | Every tracked file of the task's workspace and of each workspace it depends on, transitively, through `package.json` or the Turbo task graph                                                     |
| Lockfile            | The packages those workspaces and the root resolve in `bun.lock`. An edit that changes only other workspaces' packages does not count, except for `//#test:extended`, which reads the whole file |
| Task graph          | The command and resolved definition of each Turbo task the task depends on, and the files outside those workspaces that these tasks declare as inputs                                            |
| Global Turbo files  | `globalDependencies` and `.gitattributes`                                                                                                                                                        |
| `turbo.json`        | Everything outside `tasks`; a task's own entry counts through the task graph                                                                                                                     |
| Root `package.json` | Every field except `scripts`, `workspaces`, `catalog`, `catalogs`, `overrides` and the dependency lists, which count through the rows above                                                      |
| Shared runner       | The root files `test:ci` declares as inputs (`scripts/ci/run-ci-test.ts` and its helpers, `vitest.config.ts`)                                                                                    |
| Never               | Environment-variable values                                                                                                                                                                      |

`check-extended-verification` (`scripts/checks/extended-verification/`, root
Turbo task, part of `bun run verify`) reads it on pull requests.

| Rule             | Behaviour                                                                                                                                                                                                                                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Required tasks   | The `verify:extended` selection for `--filter='...[<merge base>...HEAD]'` (`.mise.toml` narrowing included), read from `turbo run test:extended --dry=json`. A root task with explicit `inputs` and no `dependsOn` (`//#test:extended`) counts only when the change touches one of its inputs or a global Turbo input |
| Covered          | Every required task appears in some `Extended-Verified` line in `<merge base>..HEAD` with the fingerprint it has at `HEAD`. A rebase or a later commit that changes none of a task's inputs keeps the receipt; a change to any of them voids it for that task. Several receipts can each cover part of the set        |
| Unreadable       | A truncated or edited line, or one in the earlier `tree=... steps=...` format, is reported and covers nothing                                                                                                                                                                                                         |
| Waiver           | `Extended-Waived: <reason>` in any branch commit passes; the check prints the reason and the uncovered tasks for the reviewer                                                                                                                                                                                         |
| Where it applies | `CI_PIPELINE_EVENT` `pull_request` or `pull_request_metadata`, and local runs. Main pushes and other events skip it (the nightly covers main), as do pull requests opened by `renovate[bot]` or `long-summer-intern[bot]` (`CI_COMMIT_AUTHOR`)                                                                        |
| Base             | `CI_CHANGED_BASE` (the pull request's merge base in Woodpecker), else `origin/main`; an unresolvable base fails                                                                                                                                                                                                       |
| Enforcement      | Reports without failing. `bun run check-extended-verification -- --enforce` fails on a missing receipt                                                                                                                                                                                                                |

The receipt records that a run was claimed for that content; it does not prove the
run happened. It guards against omission, not forgery.

## Browser and Paper smoke lanes

Woodpecker runs browser and Paper smoke checks in their own workflows.

| Lane                                                   | Pull request                            | Main push | Nightly | Local command                                                                                               |
| ------------------------------------------------------ | --------------------------------------- | --------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `playwright-e2e` (browser E2E and Vitest browser mode) | Only when `ci/ci-playwright/**` changes | Yes       | Yes     | `bun run e2e:affected`                                                                                      |
| `paper-smoke-nightly` (Paper smoke)                    | No                                      | No        | Yes     | `bun run --cwd packages/the-storm test:smoke`                                                               |
| `scout-design-audit-nightly` (Scout design audit)      | No                                      | No        | Yes     | `bun run --cwd packages/scout-for-lol/packages/design-audit test:e2e:ci`                                    |
| `scout-design-audit-<surface>` (golden routes)         | When the PR touches that Scout surface  | No        | No      | `bun run --cwd packages/scout-for-lol/packages/design-audit test:e2e:ci` with `SCOUT_DESIGN_AUDIT_SURFACES` |
| `verify-coverage-nightly` (unit coverage)              | No                                      | No        | Yes     | `bun run verify:coverage`                                                                                   |
| `verify-browser-coverage-nightly` (browser coverage)   | No                                      | No        | Yes     | `bun scripts/verify-browser-coverage.ts`                                                                    |

The browser lane's pull-request exception is the `ci-playwright` image
promotion: every promotion rewrites `ci/ci-playwright/DIGEST` and `STATE.json`,
so the candidate digest runs the browser suites before the promotion
auto-merges. A change to `bun.lock` or a root `package.json` does not select it.
The lane stays on main because `sites` ships the `sjer-red-dist` and
`wiki-dist` bundles it publishes.

Vitest browser-mode suites (`*.browser.test.*`, a package's `test:browser`
script) need Chromium, so they are targets of this lane rather than
`test:extended` steps: the nightly `verify-extended` workflow runs in the
`ci-base` image, which has no browsers. The unit `test` task excludes those
files.

`bun run e2e:affected` is `scripts/e2e-affected.ts`. It wraps
`ci/scripts/selection/run-playwright.ts`, the selector and runner the main lane
executes, with `CI=true` and `CI_CHANGED_BASE` set to
`git merge-base HEAD origin/main`.

| Option         | Effect                                                                                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none           | Builds and runs the Playwright projects the committed diff reaches; writes `playwright-selection-report.json` and `.ci-reports/`                                                             |
| `--base <ref>` | Compares against `<ref>` instead of `origin/main`                                                                                                                                            |
| `--all`        | Runs every project                                                                                                                                                                           |
| `--linux`      | Runs the same selection in the pinned `ci-playwright` image (digest from `ci/ci-playwright/DIGEST`, run as `linux/amd64`, emulated on Apple silicon) with Docker, on a clean clone of `HEAD` |

It refuses to run when `git status --porcelain` is not empty (except `--all`
without `--linux`), because selection reads committed changes while Turbo tests
the working tree, and it fails when the merge base cannot be found. Visual
snapshots are per platform: `packages/sjer.red` keeps `*-darwin.png` and
`*-linux.png` baselines, CI checks the Linux ones, and a non-Linux run prints a
warning naming `--linux` when a selected project owns such snapshots. A host
run needs browsers from `bunx playwright install`; `--linux` needs a reachable
Docker daemon and fails otherwise. Root
[`AGENTS.md`](https://github.com/shepherdjerred/monorepo/blob/main/AGENTS.md#development-and-verification)
says when a local run is justified.

## Nightly schedule

| Field               | Value                                                                                                                                                                                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schedule            | `ci-extended-verify-nightly`                                                                                                                                                                                                                                                                                                          |
| Workflow            | `runCiExtendedVerifyWorkflow`                                                                                                                                                                                                                                                                                                         |
| Cron                | `0 2 * * *` `America/Los_Angeles`                                                                                                                                                                                                                                                                                                     |
| Overlap             | `SKIP`; seven-hour execution timeout; the Workflow stops waiting five hours after submission and fails the night as `starved`                                                                                                                                                                                                         |
| Pipeline            | Manual Woodpecker pipeline on the newest verified main: `verify-extended` (with extended coverage), `paper-smoke-nightly`, `verify-coverage-nightly` (unit coverage), `verify-browser-coverage-nightly` (browser coverage), `scout-design-audit-nightly`, and the three browser workflows, `pr` pool at the lowest admission priority |
| Flags (default off) | `ci-extended-verify-dispatch-enabled` (Temporal), `woodpecker-extended-verify-enabled` (extension)                                                                                                                                                                                                                                    |
| On red              | The Workflow fails; `temporal-failure-watch` raises the alert; one `nightly-extended-red` Tracker issue per red streak, commented each further red night and closed on the first green one                                                                                                                                            |

The pipeline is green only when every workflow in it passes. The three browser workflows (`playwright-e2e`, `playwright-apps-e2e` and `playwright-media-e2e`) run every suite, where main runs only those a push affects; a suite with a cacheable task replays its last pass when nothing it reads has changed. A red night's issue names each failed task or, when there is none, the failing step and its last output. `NIGHTLY_RED_OWNER` in `packages/temporal/src/shared/ci-extended-verify.ts` sets who the issue is assigned to. The run is not a main verdict. Coverage collection never runs on pull requests or `main` pushes; `verify-coverage-nightly` and `verify-browser-coverage-nightly` run with read-only Turbo remote cache (`remote:r`) so coverage runs do not overwrite shared cache entries. See the
[workflow inventory](/reference/temporal-workflows/) and
[schedule mechanics](/reference/temporal-schedules/).

## Test results, coverage, and eval ingestion

Every CI test lane (`verify`, `playwright-e2e`, `playwright-apps-e2e`, `playwright-media-e2e`, `alert-dashboard-sqlite`, `verify-extended`, `verify-coverage-nightly`, `verify-browser-coverage-nightly`, and `paper-smoke-nightly`) emits per-testcase JUnit XML reports — including `pytest`, Go `pms-runner`, and Python `unittest` suites — to `s3://test-engine` and `POST /api/ingest/run`. Nightly pipelines record three isolated coverage scopes (`unit`, `browser`, and `extended`) without adding PR or `main` overhead.

Unit coverage is gated as a ratchet, not as a fixed percentage. `.coverage-baseline.json` at the repository root lists each gated workspace's lines and functions percentages at one decimal, rounded down; today it lists `scout-for-lol` and `@scout-for-lol/backend`. After `test:ci` finishes, `bun run verify:coverage` merges the LCOV reports of all of a workspace's `ci` tier steps (shards and groups) and measures them over the workspace's own files only, so files of nested workspaces (for `scout-for-lol`, everything under `packages/`) and files outside the workspace directory do not count. The run fails when a merged figure is more than 0.5 points below its baseline, or when one of the workspace's step reports is missing. No single step is checked against a threshold, because a step sees only part of the suite. A full run requires every listed workspace; a `--filter` run checks the listed workspaces it ran. To raise a baseline, run `bun run verify:coverage -- --filter=<package>` and then `bun scripts/tools/coverage-ratchet.ts --update --filter=<package>`. The script refuses to lower a number unless that workspace's entry carries a `reason`, which the next update that lowers nothing removes.

Weekly scheduled evaluations (`scout-lane-priors` via Temporal) and opt-in manual evaluation harnesses (`mc-harness`, `scout-explore-capability`, `streambot-voice-corpus`, `the-storm-bots-ppo` via `--upload` or `TEST_ENGINE_INGEST_URL`) report scorecards to `POST /api/ingest/eval`. Local test runs can be uploaded opt-in with `bun scripts/ci/test-engine/upload.ts --workflow <name> --class <class>` (tagged `trigger="local"`). `packages/test-engine` ingests all runs, coverage scopes, and evals into PostgreSQL for the Test Engine ops console.
