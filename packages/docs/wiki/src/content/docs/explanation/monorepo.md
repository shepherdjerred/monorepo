---
title: About the monorepo
description: Why everything lives in one Bun workspace, what that buys, and what it costs.
sidebar:
  order: 1
---

Everything is one repository: a Discord bot, a Kubernetes homelab, a League of
Legends analysis pipeline, an Obsidian plugin, dotfiles, and about twenty other
things. One `bun.lock`, one root workspace, one CI pipeline.

That is a deliberate choice, and an unusual one for a personal project.

## Why one repo

The packages are not independent. Scout's report renderer feeds a Discord bot.
The homelab deploys the Temporal worker, which opens PRs against the repo that
defines it, which CI then builds into the image the worker runs as. Splitting
these apart would mean version-coordinating a cycle.

A single workspace makes that cycle a non-issue. Internal dependencies are
`workspace:*` — live symlinks, so there is no publish step, no version bump, and
no copy staleness between a change and its consumer.

## The isolated linker

The root `bunfig.toml` sets Bun's **isolated linker**. Every package resolves
its own dependencies and peers strictly, rather than reaching into a hoisted
top-level `node_modules`.

This costs a little disk and buys a category of bug never happening: a package
importing something it did not declare, working locally because a sibling
happened to install it, and failing in a container that installs a different
set. Phantom dependencies and hoisting split-brain are not possible.

One root `bun install` covers every package. There is no per-package install and
no setup script.

## Turbo, and why local and CI verification differ

`bunx turbo run <task> --filter=<pkg>` is the normal loop. Turbo caches by task
inputs, so an unchanged package is near-instant.

A task's hash also covers every task it depends on, so `^build` carries each
upstream package into its dependents' lint, typecheck and test hashes. Build
and generate hashes therefore leave out what no dependent reads: tests,
READMEs, agent guidance, CI test manifests and lint configuration, plus data
that only a few packages read, such as the version catalog's `catalog.json`
and the flag-usage index. A package that does read such a file lists it in its
own task inputs. `bun run check-unhashed-reads` follows every task's imports,
and the files it opens by path, and fails when a task can reach a file that
neither it nor any task it depends on hashes, so a narrower hash cannot hide a
real change. `bun run verify` runs it after the Turbo run against that run's
summary, so it costs no second pass over the repository.

Turbo does not read `Cargo.toml`, so a crate that a package uses through a Cargo
`path` dependency outside its own directory is not in any hash by default. The
same check resolves every such dependency, follows the ones behind it, and fails
when a cached task that runs Cargo leaves out the crate's `Cargo.toml` or
sources. List them in the task's `inputs`, as `packages/charts/turbo.json` does
for `errors-rust` and `otel-rust`.

A correct hash is not enough when CI never looks at it. An affected run selects
the changed workspaces and everything that depends on them, so a task that
hashes a file of a workspace it does not depend on is not selected when only
that file changes. Neither is a task that hashes a file outside every workspace,
such as the root `vitest.config.ts`: Turbo gives that file to the root package,
and only `turbo.json` and the `globalDependencies` select everything. The pull
request passes, and the failure appears on a later run.
`bun run check-undeclared-readers`, which `bun run verify` also runs, fails on
such an input. There are three ways to fix it:

- **Stop hashing the file.** Move the rule to a root check, such as
  `compliance-check`: every affected run includes the root tasks.
- **Declare the dependency.** Any `workspace:*` entry counts, `devDependencies`
  included, and so does an indirect one. This fits when the reader really uses
  the other package. A file outside every workspace has no such package.
- **List the reader** in `UNDECLARED_READERS`
  (`scripts/ci/undeclared-readers.ts`) when a dependency would create a cycle or
  build too much. A matching change then selects the reader too, so keep the
  input narrow.

The reads that existed when the check was added are in
`scripts/checks/turbo/known-undeclared-reads.json`, by reader and by input as
`turbo.json` declares it, each with a reason. That list only shrinks: an entry
that no longer applies fails, and so does one the change base did not have.

Local and CI verification deliberately have different scopes:

- The **pre-commit hook** in [`lefthook.yml`](https://github.com/shepherdjerred/monorepo/blob/main/lefthook.yml)
  checks staged files, then
  [`staged-package-quality.ts`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/staged-package-quality.ts)
  runs `typecheck` and `lint` for owning workspaces at `--concurrency=1`.
  It does not run tests, dependents, or the whole-repo graph.
- **Woodpecker CI** runs the `ci` test tier of the root `bun run verify` graph
  on every PR. That is the real gate.
- The **`extended` tier** — steps a workspace's `ci-tests.json` marks
  `tier: "extended"` because they start a database, the Temporal test server
  or a media tool — runs locally before a PR is marked ready and nightly on
  main, never on pull requests. The
  [test tier reference](/reference/ci-test-tiers/) lists the rule and what each
  workspace puts there.

Running the full graph locally is for reproducing a CI failure or changing the
verification machinery, not for everyday work. There is no pre-push hook.

## CI is Woodpecker, not GitHub Actions

There is no committed pipeline file. Woodpecker asks a [configuration
extension](/explanation/ci-pipeline-shape/) for the graph on every build,
passing the changed files; the extension selects the steps that commit needs
and returns them as workflows.

So the graph is generated rather than authored, and the step model in
`packages/woodpecker-config-extension/src/pipeline/` is the source it is
generated from. No step exists that is not defined there.

This matters mostly because it breaks a common assumption: GitHub Actions is
not the source of truth for CI here. The exact Woodpecker pipeline for a commit
is.

CI itself runs on the homelab — a dedicated `liskov` worker under
[Kueue admission](/explanation/homelab/ci-admission/). The homelab is
therefore in the path of merging, which is a real coupling and an accepted one.

## One command boundary for the stack

The repository spans more control planes than its package graph suggests:
GitHub, Woodpecker, Tracker, Analytics, Grafana, Temporal, ArgoCD, Cloudflare,
and
Tailscale all participate in ordinary work. `toolkit` is the stable entrypoint
across that stack.

It does not replace those platforms' native CLIs. For platform operations it
delegates directly, adding only the monorepo's repository, organization,
workspace, project, or homelab context. Native help, arguments, streams, and
failure behavior remain intact. This keeps vendor capabilities current without
growing a second API client inside the repo.

Toolkit owns only the workflows that combine multiple sources or encode local
policy. PR health, for example, joins GitHub review metadata with a fresh local
merge-tree and the exact-head Woodpecker pipeline. Deployment tracing follows a
commit farther still, through image publication, GitOps state, and the running
pod digest. The distinction keeps one memorable command boundary without
hiding which system is authoritative.

## What the strictness is for

The engineering rules in `AGENTS.md` — no type assertions, no silent fallbacks,
no suppressed errors, no `|| true` in automation — read as severe for a personal
repo. They exist because most of this code runs unattended.

A scheduled workflow that swallows an error does not page anyone; it just
quietly stops doing its job, and you find out months later. Failing loudly is
the only feedback channel an unattended system has.

## Related

- [Why the CI pipeline has so many steps](/explanation/ci-pipeline-shape/) — what each lane covers
- [About the homelab](/explanation/homelab/overview/) — where most of it runs
- [Why Temporal](/explanation/temporal/overview/) — where the automation lives
- [How this wiki works](/explanation/how-this-wiki-works/)
