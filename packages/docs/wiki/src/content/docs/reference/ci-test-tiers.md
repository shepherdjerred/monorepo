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

## Time limits

The root `vitest.config.ts` sets the default limits. A limit in a test, in a
step's `args`, or in a package's own Vitest config wins.

| Where            | Each test | Each hook |
| ---------------- | --------- | --------- |
| CI (`CI` is set) | 15 s      | 30 s      |
| Everywhere else  | 5 s       | 10 s      |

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

`check-test-standardization` fails if a workspace has a `*.property.test.ts`
file that no `extended` Vitest step in its `ci-tests.json` selects; without the
step the property runs 100 times only.
`packages/media/src/domain/transfer-health.property.test.ts` is an example.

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

| Command                                                                      | Scope                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run verify:extended -- --filter='...[origin/main...HEAD]'`              | Extended steps of the workspaces a branch changed and their dependents (bounded)                                                                                                                            |
| `bunx turbo run test:extended --filter='...[origin/main...HEAD]' --continue` | Same affected selection directly through Turbo                                                                                                                                                              |
| `bun run verify:extended -- --filter=<package>`                              | One workspace under `verify:extended`'s serial concurrency and 2-worker Vitest cap                                                                                                                          |
| `bun run verify:extended`                                                    | Every extended step, uncached; what the nightly runs                                                                                                                                                        |
| `bun run verify:coverage [-- --filter=<package>]`                            | Runs `test:ci` uncached with `CI_COLLECT_COVERAGE=1`, writing unit-scope coverage artifacts to `.ci-reports/coverage/raw/`, then checks the [coverage baseline](#coverage-baseline); local and nightly only |
| `bun scripts/verify-browser-coverage.ts [--filter=<package>]`                | Runs all `test:browser` suites uncached with `CI_COLLECT_COVERAGE=1` and `CI_BROWSER_TEST_JUNIT_DIR`; local and nightly only                                                                                |
| `bun run e2e:affected`                                                       | The browser suites (Playwright projects and Vitest browser-mode `test:browser` targets) a branch affects since its merge base with `origin/main`                                                            |
| `bun <rel>/scripts/ci/run-ci-test.ts --tier extended [--group <g>]`          | The `test:extended[:<group>]` package script; fails when the tier has no steps                                                                                                                              |

`test:extended` is `cache: false` in the root `turbo.json`: the run exists to
execute suites against servers Turbo cannot hash.

## Browser and Paper smoke lanes

Woodpecker runs browser and Paper smoke checks in their own workflows.

| Lane                                                   | Pull request                            | Main push | Nightly | Local command                                                                                               |
| ------------------------------------------------------ | --------------------------------------- | --------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `playwright-e2e` (browser E2E and Vitest browser mode) | Only when `ci/ci-playwright/**` changes | Yes       | Yes     | `bun run e2e:affected`                                                                                      |
| `paper-smoke-nightly` (Paper smoke)                    | No                                      | No        | Yes     | `bun run --cwd packages/the-storm test:smoke`                                                               |
| `paper-e2e-nightly` (Paper gameplay, report-only)      | No                                      | No        | Yes     | `bun run --cwd packages/the-storm test:e2e`                                                                 |
| `paper-full-nightly` (every Storm module, report-only) | No                                      | No        | Yes     | `bun run --cwd packages/the-storm test:full`                                                                |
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

| Field               | Value                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schedule            | `ci-extended-verify-nightly`                                                                                                                                                                                                                                                                                                                                                                        |
| Workflow            | `runCiExtendedVerifyWorkflow`                                                                                                                                                                                                                                                                                                                                                                       |
| Cron                | `0 2 * * *` `America/Los_Angeles`                                                                                                                                                                                                                                                                                                                                                                   |
| Overlap             | `SKIP`; seven-hour execution timeout; the Workflow stops waiting five hours after submission and fails the night as `starved`                                                                                                                                                                                                                                                                       |
| Pipeline            | Manual Woodpecker pipeline on the newest verified main: `verify-extended` (with extended coverage), `paper-smoke-nightly`, the report-only `paper-e2e-nightly` and `paper-full-nightly`, `verify-coverage-nightly` (unit coverage), `verify-browser-coverage-nightly` (browser coverage), `scout-design-audit-nightly`, and the three browser workflows, `pr` pool at the lowest admission priority |
| Flags (default off) | `ci-extended-verify-dispatch-enabled` (Temporal), `woodpecker-extended-verify-enabled` (extension)                                                                                                                                                                                                                                                                                                  |
| On red              | The Workflow fails; `temporal-failure-watch` raises the alert; one `nightly-extended-red` Tracker issue per red streak, commented each further red night and closed on the first green one                                                                                                                                                                                                          |

The pipeline is green only when every workflow in it passes, except that a failed test or time limit in the two report-only Paper workflows leaves it green. Those two are a trial: their results are in Test Engine. The three browser workflows (`playwright-e2e`, `playwright-apps-e2e` and `playwright-media-e2e`) run every suite, where main runs only those a push affects; a suite with a cacheable task replays its last pass when nothing it reads has changed. A red night's issue names each failed task or, when there is none, the failing step and its last output. `NIGHTLY_RED_OWNER` in `packages/temporal/src/shared/ci-extended-verify.ts` sets who the issue is assigned to. The run is not a main verdict. Coverage collection never runs on pull requests or `main` pushes; `verify-coverage-nightly` and `verify-browser-coverage-nightly` run with read-only Turbo remote cache (`remote:r`) so coverage runs do not overwrite shared cache entries. See the
[workflow inventory](/reference/temporal-workflows/) and
[schedule mechanics](/reference/temporal-schedules/).

## Coverage baseline

`.coverage-baseline.json` at the repository root accounts for every workspace
with tests. Why it is a ratchet is in
[Coverage may not fall](/explanation/architecture-enforcement/#coverage-may-not-fall).

| Key          | Holds                                                                                                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspaces` | Each workspace's `lines` and `functions` percentages at one decimal, rounded down, and an optional `reason`. A Go workspace has no `functions`, and its `lines` count statements |
| `exemptions` | Workspaces whose tests measure no file of their own, each with a reason                                                                                                          |
| `unmeasured` | Kinds of test that no figure covers in any workspace (`cargo`, `command`, `gradle`, `python`, `swift`), each with a reason                                                       |

The figure merges the reports of all of a workspace's `ci` tier steps: LCOV from
Vitest, a Go profile, and Cobertura from .NET. It counts only the workspace's own
files, not those of nested workspaces or outside its directory, and only files
that a test loads. Extended and browser coverage are not part of it.

| Check                                            | Runs                    | Fails when                                                                                                                                                                                                             |
| ------------------------------------------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run verify:coverage`                        | Nightly, and locally    | A figure is more than 0.5 points below its baseline; a step's report is missing or records no line; the reports of an exempt workspace do measure it. With `--filter`, only the workspaces that ran are checked        |
| `bun run check-coverage-baseline` (runs no test) | Every PR and pre-commit | A workspace with tests is in neither `workspaces` nor `exemptions`, or in both; a listed workspace is gone; a kind of test has no reason; a figure is lower than at the merge base without a new `reason` in its entry |

A drop shows on the nightly, not on the PR that caused it. The nightly's Tracker
issue lists it as `<package>#coverage-ratchet`.

To add a workspace or raise its figures, run:

```bash
bun run verify:coverage -- --filter=<package>
bun scripts/tools/coverage-ratchet.ts --update --filter=<package>
```

To accept a drop, for example after deleting well-tested code, write why in the
entry's `reason`, then run the command the nightly printed. It carries the
figures, so nothing has to run again:

```bash
bun scripts/tools/coverage-ratchet.ts --update --filter=<package> --lines=<n> --functions=<n>
```

Without a `reason` it refuses. A drop within the 0.5 points keeps the old figure,
and the next update that lowers nothing removes the `reason`.

The figures are Linux figures. `@shepherdjerred/toolkit` has tests that only run
on macOS, so a Mac measures it about 0.8 points higher; raise it from the figures
in the nightly's log, with the same command.

## Test results, coverage, and eval ingestion

Every CI test lane (`verify`, `playwright-e2e`, `playwright-apps-e2e`, `playwright-media-e2e`, `alert-dashboard-sqlite`, `verify-extended`, `verify-coverage-nightly`, `verify-browser-coverage-nightly`, `scout-design-audit-nightly`, and the three nightly Paper workflows) emits per-testcase JUnit XML reports — including `pytest`, Go `pms-runner`, and Python `unittest` suites — to `s3://test-engine` and `POST /api/ingest/run`. Nightly pipelines record three isolated coverage scopes (`unit`, `browser`, and `extended`) without adding PR or `main` overhead.

Weekly scheduled evaluations (`scout-lane-priors` via Temporal) and opt-in manual evaluation harnesses (`mc-harness`, `scout-explore-capability`, `streambot-voice-corpus`, `the-storm-bots-ppo` via `--upload` or `TEST_ENGINE_INGEST_URL`) report scorecards to `POST /api/ingest/eval`. Local test runs can be uploaded opt-in with `bun scripts/ci/test-engine/upload.ts --workflow <name> --class <class>` (tagged `trigger="local"`). `packages/test-engine` ingests all runs, coverage scopes, and evals into PostgreSQL for the Test Engine ops console.
